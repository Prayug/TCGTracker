import { describe, expect, it } from 'vitest';
import type { AlbumLayout, BinderSlot } from '../types';
import {
  ALBUM_LAYOUTS,
  EMPTY_HISTORY,
  inversePlacements,
  layoutPages,
  moveMany,
  movePocket,
  moveWithin,
  plannedCost,
  recordStep,
  redoStep,
  undoStep,
  type Placed,
} from '../binderLayout';

function slot(id: number, index: number, extra: Partial<BinderSlot> = {}): BinderSlot {
  return {
    id,
    binderId: 1,
    pageNumber: 1,
    slotPosition: 0,
    index,
    cardId: `c${id}`,
    cardSnapshot: null,
    marketPriceCents: null,
    notes: null,
    createdAt: '',
    ...extra,
  };
}

const placed = (...rows: [number, number, boolean?][]): Placed[] =>
  rows.map(([id, index, locked]) => ({ id, index, locked: Boolean(locked) }));

describe('layout maths at every size', () => {
  it.each(
    Object.entries(ALBUM_LAYOUTS) as [
      AlbumLayout,
      { rows: number; cols: number; perPage: number },
    ][]
  )('%s cuts pages of rows x cols and keeps every slot', (layout, dims) => {
    const slots = [
      slot(1, 0),
      slot(2, dims.perPage - 1),
      slot(3, dims.perPage),
      slot(4, 3 * dims.perPage + 1),
    ];
    const pages = layoutPages({ pages: 1, slotsPerPage: dims.perPage, layout, slots });
    expect(pages).toHaveLength(4);
    expect(pages.every((p) => p.length === dims.perPage)).toBe(true);
    expect(pages[0][dims.perPage - 1].slot?.id).toBe(2);
    expect(pages[1][0].slot?.id).toBe(3);
    expect(pages[3][1].slot?.id).toBe(4);
    expect(pages.flat().filter((p) => p.slot)).toHaveLength(4);
  });

  it('reads a binder without a layout field from its page size', () => {
    const pages = layoutPages({ pages: 1, slotsPerPage: 12, slots: [slot(1, 11)] });
    expect(pages[0]).toHaveLength(12);
  });

  it('moves focus inside 2x2, 3x3 and 3x4 grids', () => {
    expect(moveWithin(1, 'ArrowDown', 2, 2)).toBe(3);
    expect(moveWithin(3, 'ArrowDown', 2, 2)).toBe(3);
    expect(moveWithin(8, 'ArrowDown', 3, 4)).toBe(11);
    expect(moveWithin(0, 'End', 3, 4)).toBe(11);
    expect(moveWithin(4, 'ArrowUp')).toBe(1);
  });
});

describe('placement', () => {
  it('swaps two cards, or moves into an empty pocket', () => {
    const a = placed([1, 0], [2, 4]);
    expect(movePocket(a, 0, 4, 'swap')).toEqual({
      ok: true,
      placements: [
        { slotId: 1, index: 4 },
        { slotId: 2, index: 0 },
      ],
    });
    expect(movePocket(a, 0, 7, 'swap')).toEqual({
      ok: true,
      placements: [{ slotId: 1, index: 7 }],
    });
  });

  it('inserts and shifts the run up to the first gap, stepping over locked pockets', () => {
    // 1@0 2@1 3@2(locked) 4@3 _@4 ; insert card 5 (at 6) into pocket 1.
    const a = placed([1, 0], [2, 1], [3, 2, true], [4, 3], [5, 6]);
    const r = movePocket(a, 6, 1, 'insert');
    expect(r).toEqual({
      ok: true,
      placements: [
        { slotId: 2, index: 3 },
        { slotId: 4, index: 4 },
        { slotId: 5, index: 1 },
      ],
    });
  });

  it('refuses to move a locked card or drop onto a locked pocket', () => {
    const a = placed([1, 0, true], [2, 1]);
    expect(movePocket(a, 0, 3, 'swap')).toMatchObject({ ok: false });
    expect(movePocket(a, 1, 0, 'insert')).toMatchObject({ ok: false });
    expect(movePocket(a, 5, 0, 'swap')).toMatchObject({
      ok: false,
      reason: 'That pocket is empty.',
    });
  });

  it('moves a multi-selection as a block in reading order', () => {
    const a = placed([1, 0], [2, 1], [3, 5], [4, 8]);
    const r = moveMany(a, [4, 3], 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const final = new Map(a.map((p) => [p.id, p.index]));
    for (const pl of r.placements) final.set(pl.slotId, pl.index);
    expect(final.get(3)).toBe(1);
    expect(final.get(4)).toBe(2);
    expect(final.get(1)).toBe(0);
    expect(new Set(final.values()).size).toBe(4);
  });
});

describe('undo and redo', () => {
  it('undoes and redoes a move and a lock in order', () => {
    const before = placed([1, 0], [2, 4]);
    const move = movePocket(before, 0, 4, 'swap');
    if (!move.ok) throw new Error('move failed');
    let h = recordStep(EMPTY_HISTORY, {
      kind: 'arrange',
      label: 'Swap',
      forward: move.placements,
      backward: inversePlacements(before, move.placements),
    });
    h = recordStep(h, { kind: 'lock', label: 'Lock', slotIds: [1], locked: true });

    const u1 = undoStep(h)!;
    expect(u1.send).toMatchObject({ kind: 'lock', locked: false });
    const u2 = undoStep(u1.next)!;
    expect(u2.send).toMatchObject({
      kind: 'arrange',
      forward: [
        { slotId: 1, index: 0 },
        { slotId: 2, index: 4 },
      ],
    });
    expect(undoStep(u2.next)).toBeNull();
    const r1 = redoStep(u2.next)!;
    expect(r1.send).toMatchObject({ kind: 'arrange', forward: move.placements });
    // A new change clears the redo stack.
    const branched = recordStep(r1.next, {
      kind: 'lock',
      label: 'Lock',
      slotIds: [2],
      locked: true,
    });
    expect(branched.future).toEqual([]);
  });
});

describe('planned cost', () => {
  it('counts planned prints only; owned copies and vacancies are not purchases', () => {
    const cost = plannedCost({
      slots: [
        slot(1, 0, { marketPriceCents: 500 }),
        slot(2, 1, { marketPriceCents: 900, kind: 'owned' }),
        slot(3, 2, { marketPriceCents: 300, kind: 'vacant' }),
        slot(4, 3, { marketPriceCents: null }),
      ],
    });
    expect(cost).toEqual({ cents: 500, priced: 1 });
  });
});
