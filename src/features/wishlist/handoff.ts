import type { WantOrigin, WantOriginKind } from '../../services/cardWishlistService';

/** The most prints one link may propose; a longer list is cut here, and the panel says so. */
export const HANDOFF_MAX_PRINTS = 200;

/** The query parameters a hand-off link carries; cleared once the collector answers. */
export const HANDOFF_PARAMS = ['from', 'set', 'game', 'scope', 'print'] as const;

export interface HandoffPrint {
  cardId: string;
  /** Exact price key; null when the link named the card only (a One Piece catalog id is already one printing). */
  finish: string | null;
}

export interface Handoff {
  game: 'pokemon' | 'onepiece';
  /** Where the prints came from; the label is the set id until the panel knows the set's name. */
  origin: WantOrigin;
  /** The sender's own description of the selection ("Main set, every rarity"). */
  scope: string | null;
  prints: HandoffPrint[];
  /** Prints beyond HANDOFF_MAX_PRINTS that were left out. */
  dropped: number;
}

const FROM_KIND: Record<string, WantOriginKind> = {
  sets: 'set',
  set: 'set',
  binder: 'binder',
  binders: 'binder',
  search: 'search',
  scan: 'scan',
  deals: 'deal',
  deal: 'deal',
  show: 'show',
  market: 'market',
};

// One Piece catalog ids carry the card name (`OP01::OP01-001::Roronoa Zoro`), so only
// control characters, the separator and markup are refused.
// eslint-disable-next-line no-control-regex
const ID = /^[^\u0000-\u001f|<>]{1,200}$/;
const FINISH = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Reads a hand-off such as the set checklist's
 * `/wishlist?from=sets&set=sv1&game=pokemon&scope=...&print=sv1-1|holofoil`.
 * Each `print` is `cardId|priceKey` (or a bare card id). Duplicates are folded,
 * malformed entries are ignored, and null means there is nothing to propose.
 */
export function parseHandoff(search: URLSearchParams): Handoff | null {
  const raw = search.getAll('print');
  if (raw.length === 0) return null;
  const game = search.get('game') === 'onepiece' ? 'onepiece' : 'pokemon';
  const seen = new Set<string>();
  const prints: HandoffPrint[] = [];
  for (const entry of raw) {
    const cut = entry.lastIndexOf('|');
    const cardId = (cut >= 0 ? entry.slice(0, cut) : entry).trim();
    const finishRaw = cut >= 0 ? entry.slice(cut + 1).trim() : '';
    if (!ID.test(cardId)) continue;
    if (finishRaw && !FINISH.test(finishRaw)) continue;
    const finish = finishRaw || null;
    const key = `${cardId}|${(finish ?? '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    prints.push({ cardId, finish });
  }
  if (prints.length === 0) return null;
  // Own keys only: `from=constructor` must not read Object.prototype and leave a
  // want with no kind (the server refuses such a want, failing every later sync).
  const from = (search.get('from') ?? '').toLowerCase();
  const kind = Object.prototype.hasOwnProperty.call(FROM_KIND, from) ? FROM_KIND[from] : 'import';
  const setId = search.get('set')?.trim() || undefined;
  const scope = search.get('scope')?.trim() || undefined;
  return {
    game,
    origin: { kind, ...(setId ? { id: setId.slice(0, 120), label: setId.slice(0, 120) } : {}) },
    scope: scope ? scope.slice(0, 120) : null,
    prints: prints.slice(0, HANDOFF_MAX_PRINTS),
    dropped: Math.max(0, prints.length - HANDOFF_MAX_PRINTS),
  };
}

/** The same search with the hand-off parameters removed (filters and view stay). */
export function withoutHandoff(search: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(search);
  for (const k of HANDOFF_PARAMS) next.delete(k);
  return next;
}

/**
 * A link that proposes exact prints to the wishlist (the set checklist builds
 * the same shape). Opening it shows the prints and adds nothing until the
 * collector confirms. `from` names the sending surface ('sets', 'binder',
 * 'deals', 'show', 'search', 'market').
 */
export function wantPrintsPath(input: {
  from: string;
  game: 'pokemon' | 'onepiece';
  prints: Array<{ cardId: string; finish?: string | null }>;
  setId?: string;
  scope?: string;
}): string {
  const params = new URLSearchParams();
  params.set('from', input.from);
  if (input.setId) params.set('set', input.setId);
  params.set('game', input.game);
  if (input.scope) params.set('scope', input.scope);
  for (const p of input.prints) {
    params.append('print', p.finish ? `${p.cardId}|${p.finish}` : p.cardId);
  }
  return `/wishlist?${params.toString()}`;
}
