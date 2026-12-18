import type { AlbumLayout, Binder, BinderCard, BinderSlot, PocketKind } from './types';

/** `3x4` is the twelve-pocket page: three across, four down. */
export const ALBUM_LAYOUTS: Record<AlbumLayout, { rows: number; cols: number; perPage: number }> = {
  '2x2': { rows: 2, cols: 2, perPage: 4 },
  '3x3': { rows: 3, cols: 3, perPage: 9 },
  '3x4': { rows: 4, cols: 3, perPage: 12 },
};

export const LAYOUT_LABELS: Record<AlbumLayout, string> = {
  '2x2': '4-pocket',
  '3x3': '9-pocket',
  '3x4': '12-pocket',
};

export interface Pocket {
  /** 0-based position across the whole binder. */
  index: number;
  slot: BinderSlot | null;
  card: Partial<BinderCard> | null;
}

export function layoutOf(binder: Pick<Binder, 'slotsPerPage'> & { layout?: AlbumLayout }) {
  if (binder.layout && ALBUM_LAYOUTS[binder.layout]) return binder.layout;
  if (binder.slotsPerPage === 4) return '2x2';
  if (binder.slotsPerPage === 12) return '3x4';
  return '3x3';
}

export function dimsOf(binder: Pick<Binder, 'slotsPerPage'> & { layout?: AlbumLayout }) {
  return ALBUM_LAYOUTS[layoutOf(binder)];
}

export function parseSnapshot(slot: BinderSlot | null | undefined): Partial<BinderCard> | null {
  if (!slot?.cardSnapshot) return slot?.cardId ? { cardId: slot.cardId } : null;
  try {
    const parsed = JSON.parse(slot.cardSnapshot) as Partial<BinderCard>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return { cardId: slot.cardId };
  }
}

/** Global pocket index of a slot. Old plans put every slot on page 1 with positions past the page size. */
export function slotIndex(slot: BinderSlot, perPage: number): number {
  return (
    slot.index ?? (Math.max(1, slot.pageNumber) - 1) * perPage + Math.max(0, slot.slotPosition)
  );
}

/** Most pages an album can have (the server enforces the same limit). */
export const MAX_ALBUM_PAGES = 200;

/** The fewest pages an album can have without dropping a card: up to its last pocket in use. */
export function minimumPages(
  binder: Pick<Binder, 'slots' | 'slotsPerPage'> & { layout?: AlbumLayout }
): number {
  const { perPage } = dimsOf(binder);
  const last = binder.slots.reduce((m, s) => Math.max(m, slotIndex(s, perPage)), -1);
  return Math.max(1, Math.ceil((last + 1) / perPage));
}

export function pocketKind(slot: BinderSlot | null | undefined): PocketKind | 'empty' {
  if (!slot) return 'empty';
  return slot.kind ?? 'planned';
}

/** Lay a binder's slots out as pages of its layout (2x2, 3x3 or 3x4). */
export function layoutPages(
  binder: Pick<Binder, 'pages' | 'slotsPerPage' | 'slots'> & { layout?: AlbumLayout }
): Pocket[][] {
  const perPage = dimsOf(binder).perPage;
  const byIndex = new Map<number, BinderSlot>();
  let maxIndex = -1;
  for (const s of binder.slots) {
    const idx = slotIndex(s, perPage);
    byIndex.set(idx, s);
    maxIndex = Math.max(maxIndex, idx);
  }
  const pageCount = Math.max(1, binder.pages, Math.ceil((maxIndex + 1) / perPage));
  const pages: Pocket[][] = [];
  for (let p = 0; p < pageCount; p++) {
    const page: Pocket[] = [];
    for (let i = 0; i < perPage; i++) {
      const index = p * perPage + i;
      const slot = byIndex.get(index) ?? null;
      page.push({ index, slot, card: parseSnapshot(slot) });
    }
    pages.push(page);
  }
  return pages;
}

/** "Page 2, pocket 5" for a global index. */
export function pocketPlace(index: number, perPage: number) {
  return { page: Math.floor(index / perPage) + 1, pocket: (index % perPage) + 1 };
}

/** Screen-reader and tooltip text for a pocket: where it is and what is in it. */
export function pocketLabel(p: Pocket, perPage: number): string {
  const { page, pocket } = pocketPlace(p.index, perPage);
  const where = `Page ${page}, pocket ${pocket}`;
  const name = p.card?.cardName ?? p.card?.cardId ?? 'card';
  const kind = pocketKind(p.slot);
  const lock = p.slot?.locked ? ', locked' : '';
  if (kind === 'empty') return `${where}: empty`;
  if (kind === 'vacant') return `${where}: open since ${name} was sold${lock}`;
  if (kind === 'owned')
    return `${where}: ${name}, ${p.slot?.mirror ? 'mirror of a copy placed elsewhere' : 'your copy'}${lock}`;
  return `${where}: ${name}, planned${lock}`;
}

/** Move focus within a page grid with arrow keys; returns the new position on the grid. */
export function moveWithin(pos: number, key: string, cols = 3, rows = 3): number {
  const row = Math.floor(pos / cols);
  const col = pos % cols;
  switch (key) {
    case 'ArrowLeft':
      return col > 0 ? pos - 1 : pos;
    case 'ArrowRight':
      return col < cols - 1 ? pos + 1 : pos;
    case 'ArrowUp':
      return row > 0 ? pos - cols : pos;
    case 'ArrowDown':
      return row < rows - 1 ? pos + cols : pos;
    case 'Home':
      return 0;
    case 'End':
      return cols * rows - 1;
    default:
      return pos;
  }
}

// ---------------------------------------------------------------------------
// Placement maths. Every move, swap and insert becomes a list of new
// positions (`Placement`), which is what the server stores and what undo
// restores.
// ---------------------------------------------------------------------------

export interface Placed {
  id: number;
  index: number;
  locked: boolean;
}

export interface Placement {
  slotId: number;
  index: number;
}

export function arrangementOf(
  binder: Pick<Binder, 'slots' | 'slotsPerPage'> & { layout?: AlbumLayout }
): Placed[] {
  const perPage = dimsOf(binder).perPage;
  return binder.slots.map((s) => ({
    id: s.id,
    index: slotIndex(s, perPage),
    locked: Boolean(s.locked),
  }));
}

function diff(before: Placed[], after: Map<number, number>): Placement[] {
  return before
    .filter((p) => after.has(p.id) && after.get(p.id) !== p.index)
    .map((p) => ({ slotId: p.id, index: after.get(p.id)! }));
}

/** The placements that put things back the way they were. */
export function inversePlacements(before: Placed[], placements: Placement[]): Placement[] {
  const was = new Map(before.map((p) => [p.id, p.index]));
  return placements.map((pl) => ({ slotId: pl.slotId, index: was.get(pl.slotId) ?? pl.index }));
}

export type MoveResult = { ok: true; placements: Placement[] } | { ok: false; reason: string };

/**
 * Move the card at `from` to `to`.
 * - `swap`: whatever sits at `to` takes the card's old pocket.
 * - `insert`: cards from `to` onwards step forward one pocket until the first
 *   gap, stepping over locked pockets, which never move.
 */
export function movePocket(
  arrangement: Placed[],
  from: number,
  to: number,
  mode: 'swap' | 'insert'
): MoveResult {
  const at = new Map(arrangement.map((p) => [p.index, p]));
  const moving = at.get(from);
  if (!moving) return { ok: false, reason: 'That pocket is empty.' };
  if (moving.locked) return { ok: false, reason: 'That pocket is locked. Unlock it to move it.' };
  if (to < 0) return { ok: false, reason: 'There is no pocket there.' };
  if (from === to) return { ok: true, placements: [] };
  const target = at.get(to);
  if (target?.locked) return { ok: false, reason: 'The pocket you chose is locked.' };
  const next = new Map(arrangement.map((p) => [p.id, p.index]));
  if (mode === 'swap' || !target) {
    next.set(moving.id, to);
    if (target) next.set(target.id, from);
    return { ok: true, placements: diff(arrangement, next) };
  }
  // Insert: the moving card leaves a gap at `from`; push the run starting at `to`.
  at.delete(from);
  next.set(moving.id, to);
  let carry: Placed | undefined = target;
  let cursor = to;
  while (carry) {
    let dest = cursor + 1;
    while (at.get(dest)?.locked) dest++;
    const occupant = at.get(dest);
    next.set(carry.id, dest);
    carry = occupant && !occupant.locked ? occupant : undefined;
    cursor = dest;
  }
  return { ok: true, placements: diff(arrangement, next) };
}

/** Move several cards so they start at `to`, in their current order, inserting before what is there. */
export function moveMany(arrangement: Placed[], ids: number[], to: number): MoveResult {
  let current = arrangement.map((p) => ({ ...p }));
  const order = current
    .filter((p) => ids.includes(p.id))
    .sort((a, b) => a.index - b.index)
    .map((p) => p.id);
  if (order.length === 0) return { ok: false, reason: 'Nothing is selected.' };
  let dest = to;
  for (const id of order) {
    const p = current.find((x) => x.id === id)!;
    while (current.some((x) => x.index === dest && x.locked && x.id !== id)) dest++;
    const r = movePocket(current, p.index, dest, 'insert');
    if (!r.ok) return r;
    const moved = new Map(r.placements.map((pl) => [pl.slotId, pl.index]));
    current = current.map((x) => ({ ...x, index: moved.get(x.id) ?? x.index }));
    dest += 1;
  }
  const final = new Map(current.map((p) => [p.id, p.index]));
  return { ok: true, placements: diff(arrangement, final) };
}

// ---------------------------------------------------------------------------
// Undo and redo. A step records what to send to make a change and what to
// send to take it back.
// ---------------------------------------------------------------------------

export type AlbumStep =
  | { kind: 'arrange'; label: string; forward: Placement[]; backward: Placement[] }
  | { kind: 'lock'; label: string; slotIds: number[]; locked: boolean };

export interface AlbumHistory {
  past: AlbumStep[];
  future: AlbumStep[];
}

export const EMPTY_HISTORY: AlbumHistory = { past: [], future: [] };
const HISTORY_LIMIT = 50;

export function recordStep(history: AlbumHistory, step: AlbumStep): AlbumHistory {
  return { past: [...history.past, step].slice(-HISTORY_LIMIT), future: [] };
}

/** The step to send to undo, and the history after it succeeds. */
export function undoStep(history: AlbumHistory): { send: AlbumStep; next: AlbumHistory } | null {
  const step = history.past[history.past.length - 1];
  if (!step) return null;
  const send: AlbumStep =
    step.kind === 'arrange'
      ? { ...step, forward: step.backward, backward: step.forward }
      : { ...step, locked: !step.locked };
  return {
    send,
    next: { past: history.past.slice(0, -1), future: [step, ...history.future] },
  };
}

export function redoStep(history: AlbumHistory): { send: AlbumStep; next: AlbumHistory } | null {
  const step = history.future[0];
  if (!step) return null;
  return { send: step, next: { past: [...history.past, step], future: history.future.slice(1) } };
}

// ---------------------------------------------------------------------------
// Older helpers kept for callers outside the album editor.
// ---------------------------------------------------------------------------

export interface SlotUpdate {
  slotId: number;
  cardId: string;
  cardSnapshot?: string;
  marketPriceCents?: number;
}

/** Swapping two filled pockets as two slot updates that exchange contents. */
export function swapUpdates(a: Pocket, b: Pocket): SlotUpdate[] | null {
  if (!a.slot || !b.slot || a.slot.id === b.slot.id) return null;
  const contents = (s: BinderSlot) => ({
    cardId: s.cardId,
    cardSnapshot: s.cardSnapshot ?? undefined,
    marketPriceCents: s.marketPriceCents ?? undefined,
  });
  return [
    { slotId: a.slot.id, ...contents(b.slot) },
    { slotId: b.slot.id, ...contents(a.slot) },
  ];
}

/** Planned cost: snapshot prices saved with planned prints, not today's market. */
export function plannedCost(binder: Pick<Binder, 'slots'>): { cents: number; priced: number } {
  let cents = 0;
  let priced = 0;
  for (const s of binder.slots) {
    if ((s.kind ?? 'planned') !== 'planned') continue;
    if (s.marketPriceCents != null && s.marketPriceCents > 0) {
      cents += s.marketPriceCents;
      priced += 1;
    }
  }
  return { cents, priced };
}

/** Put a different card into a filled pocket: one slot update. Empty pockets have no slot to update. */
export function replaceUpdate(
  pocket: Pocket,
  card: Pick<
    BinderCard,
    | 'cardId'
    | 'cardName'
    | 'setId'
    | 'setName'
    | 'cardNumber'
    | 'rarity'
    | 'imageSmall'
    | 'imageLarge'
    | 'marketPrice'
  >
): SlotUpdate | null {
  if (!pocket.slot) return null;
  return {
    slotId: pocket.slot.id,
    cardId: card.cardId,
    cardSnapshot: JSON.stringify(card),
    marketPriceCents:
      card.marketPrice != null && card.marketPrice > 0
        ? Math.round(card.marketPrice * 100)
        : undefined,
  };
}

/** The card in a pocket, shaped for the card components. */
export function pocketCard(p: Pocket) {
  return {
    id: p.card?.cardId,
    name: p.card?.cardName ?? 'Card',
    images: { small: p.card?.imageSmall ?? undefined, large: p.card?.imageLarge ?? undefined },
    number: p.card?.cardNumber,
    set: { name: p.card?.setName },
    rarity: p.card?.rarity,
  };
}
