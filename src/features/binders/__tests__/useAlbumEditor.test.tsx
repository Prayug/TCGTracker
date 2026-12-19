import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Binder, BinderSlot } from '../types';

const arrange = vi.fn();
const lockPockets = vi.fn();
const getBinder = vi.fn();

vi.mock('../services/binderService', async () => {
  const actual = await vi.importActual<typeof import('../services/binderService')>(
    '../services/binderService'
  );
  return {
    ...actual,
    binderService: {
      arrange: (...a: unknown[]) => arrange(...a),
      lockPockets: (...a: unknown[]) => lockPockets(...a),
      clearPockets: vi.fn(),
      getBinder: (...a: unknown[]) => getBinder(...a),
    },
  };
});

const { useAlbumEditor } = await import('../albums/useAlbumEditor');
const { AlbumApiError } = await import('../services/binderService');

function slot(id: number, index: number): BinderSlot {
  return {
    id,
    binderId: 1,
    pageNumber: 1,
    slotPosition: index,
    index,
    kind: 'planned',
    cardId: `c${id}`,
    cardSnapshot: null,
    marketPriceCents: null,
    notes: null,
    createdAt: '',
  };
}

function album(version: number, slots: BinderSlot[]): Binder {
  return {
    id: 1,
    userId: 1,
    name: 'Album',
    game: 'pokemon',
    pages: 1,
    slotsPerPage: 9,
    layout: '3x3',
    version,
    themeDescription: null,
    budgetCents: null,
    constraintsJson: null,
    totalCostCents: null,
    createdAt: '',
    updatedAt: '',
    slots,
  };
}

/** What the server does with an arrange: apply placements and bump the version. */
function serverArrange(base: Binder) {
  return async (_id: number, version: number, placements: { slotId: number; index: number }[]) => {
    const at = new Map(placements.map((p) => [p.slotId, p.index]));
    return album(
      version + 1,
      base.slots.map((s) => ({ ...s, index: at.get(s.id) ?? s.index }))
    );
  };
}

describe('useAlbumEditor', () => {
  beforeEach(() => {
    arrange.mockReset();
    lockPockets.mockReset();
    getBinder.mockReset();
  });

  it('saves a move, then undoes and redoes it with the inverse placements', async () => {
    const start = album(3, [slot(1, 0), slot(2, 4)]);
    arrange.mockImplementation(serverArrange(start));
    const { result } = renderHook(() => useAlbumEditor(start));

    await act(async () => {
      await result.current.move(1, 4, 'swap');
    });
    expect(arrange).toHaveBeenLastCalledWith(1, 3, [
      { slotId: 1, index: 4 },
      { slotId: 2, index: 0 },
    ]);
    expect(result.current.save.status).toBe('saved');
    expect(result.current.binder.version).toBe(4);
    expect(result.current.canUndo).toBe(true);

    await act(async () => {
      await result.current.undo();
    });
    expect(arrange).toHaveBeenLastCalledWith(1, 4, [
      { slotId: 1, index: 0 },
      { slotId: 2, index: 4 },
    ]);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(true);

    await act(async () => {
      await result.current.redo();
    });
    expect(arrange).toHaveBeenLastCalledWith(1, 5, [
      { slotId: 1, index: 4 },
      { slotId: 2, index: 0 },
    ]);
  });

  it('recovers from a stale tab: shows the latest album, clears undo and can apply the change again', async () => {
    const start = album(3, [slot(1, 0), slot(2, 4)]);
    // Another tab moved card 2 to pocket 7 and saved version 4.
    const latest = album(4, [slot(1, 0), slot(2, 7)]);
    arrange.mockRejectedValueOnce(
      new AlbumApiError(409, 'stale_version', 'changed', { binder: latest })
    );
    const { result } = renderHook(() => useAlbumEditor(start));

    let err: string | null = null;
    await act(async () => {
      err = await result.current.move(1, 2, 'swap');
    });
    expect(err).toMatch(/changed elsewhere/);
    expect(result.current.binder.version).toBe(4);
    expect(result.current.binder.slots[1].index).toBe(7);
    expect(result.current.canUndo).toBe(false);
    const save = result.current.save;
    expect(save.status).toBe('conflict');

    // Retrying recomputes the same intent on the latest version.
    arrange.mockImplementation(serverArrange(latest));
    await act(async () => {
      if (save.status === 'conflict') save.retry?.();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(arrange).toHaveBeenLastCalledWith(1, 4, [{ slotId: 1, index: 2 }]);
    expect(result.current.binder.version).toBe(5);
  });

  it('refuses to move a locked card without calling the server', async () => {
    const start = album(1, [{ ...slot(1, 0), locked: true }]);
    const { result } = renderHook(() => useAlbumEditor(start));
    let err: string | null = null;
    await act(async () => {
      err = await result.current.move(1, 3, 'swap');
    });
    expect(err).toMatch(/locked/);
    expect(arrange).not.toHaveBeenCalled();
  });
});
