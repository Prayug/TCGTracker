import { soldQuantity } from './apply';
import { costEquals, costFromLegacy, costToLegacy, mergeLegacyCost } from './costBasis';
import type { LegacyCostFields } from './costBasis';
import type { VaultGame, VaultGameSource, VaultLot, VaultLotInput, VaultLotPatch } from './types';
import { VAULT_LIMITS, isVaultGame, isVaultId } from './validate';

/**
 * The shape older clients keep in local storage and send to the replace-all
 * sync endpoint. Only `id` and `card.id` are certain to be present.
 */
export interface LegacyVaultEntry {
  id: string;
  card: Record<string, unknown>;
  purchasePrice: number;
  costKnown?: boolean;
  purchaseDate: string;
  quantity: number;
  condition: string;
  notes?: string;
  game?: VaultGame;
  [key: string]: unknown;
}

export type LegacyDecodeResult =
  | {
      ok: true;
      lot: VaultLotInput;
      gameSource: VaultGameSource;
      /** The cost fields as received, for `mergeLegacyCost`. */
      costFields: LegacyCostFields;
    }
  | { ok: false; reason: string };

const MODELLED_KEYS = new Set([
  'id',
  'card',
  'purchasePrice',
  'costKnown',
  'purchaseDate',
  'quantity',
  'condition',
  'notes',
  'game',
  'variant',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonSize(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** One Piece ids look like OP05-119, ST10-005, EB01-012, P-001 or `OP-05::OP05-119::Name`. */
const ONE_PIECE_ID = /^(OP|ST|EB|PRB|P)\d*-\d+/i;

/**
 * Decide the game of a record that does not state one. Evidence from the card
 * itself wins; with none, the record is Pokémon, which is how every client
 * that wrote game-less records read them.
 */
export function inferVaultGame(
  cardId: string,
  card: Record<string, unknown> | null
): { game: VaultGame; gameSource: VaultGameSource } {
  if (card) {
    if (isVaultGame(card.game)) return { game: card.game, gameSource: 'inferred' };
    if ('cardColor' in card || 'cardCost' in card || 'attribute' in card) {
      return { game: 'onepiece', gameSource: 'inferred' };
    }
    if ('tcgplayer' in card || 'types' in card || 'hp' in card || 'supertype' in card) {
      return { game: 'pokemon', gameSource: 'inferred' };
    }
  }
  if (cardId.includes('::') || ONE_PIECE_ID.test(cardId)) {
    return { game: 'onepiece', gameSource: 'inferred' };
  }
  return { game: 'pokemon', gameSource: 'legacy_default' };
}

function wholeNumber(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : null;
}

/**
 * Turn one legacy entry into a lot. Never guesses a field that changes what
 * the collector owns: an entry without an id, a card id or a usable quantity
 * is reported as undecodable so the caller can keep the raw record.
 */
export function decodeLegacyVaultEntry(raw: unknown): LegacyDecodeResult {
  if (!isRecord(raw)) return { ok: false, reason: 'The entry is not an object.' };

  const lotId = typeof raw.id === 'number' ? String(raw.id) : raw.id;
  if (!isVaultId(lotId)) return { ok: false, reason: 'The entry has no usable id.' };

  if (!isRecord(raw.card)) return { ok: false, reason: 'The entry has no card.' };
  const card = raw.card;
  const cardId = typeof card.id === 'number' ? String(card.id) : card.id;
  if (!isVaultId(cardId)) return { ok: false, reason: 'The card has no usable id.' };
  if (jsonSize(card) > VAULT_LIMITS.blobChars) {
    return { ok: false, reason: 'The card snapshot is too large to store.' };
  }

  const quantity = wholeNumber(raw.quantity);
  if (quantity == null || quantity < 1 || quantity > VAULT_LIMITS.quantity) {
    return { ok: false, reason: 'The quantity is not a whole number of 1 or more.' };
  }

  let game: VaultGame;
  let gameSource: VaultGameSource;
  if (raw.game === undefined || raw.game === null) {
    ({ game, gameSource } = inferVaultGame(cardId, card));
  } else if (isVaultGame(raw.game)) {
    game = raw.game;
    gameSource = 'explicit';
  } else {
    return { ok: false, reason: 'The entry names a game this vault does not hold.' };
  }

  if (raw.notes != null && typeof raw.notes !== 'string') {
    return { ok: false, reason: 'The notes are not text.' };
  }
  if (typeof raw.notes === 'string' && raw.notes.length > VAULT_LIMITS.notesLength) {
    return { ok: false, reason: 'The notes are too long to store.' };
  }

  const condition =
    typeof raw.condition === 'string' && raw.condition.trim() !== '' ? raw.condition : 'raw';
  if (condition.length > VAULT_LIMITS.conditionLength) {
    return { ok: false, reason: 'The condition is too long to store.' };
  }

  const extra: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!MODELLED_KEYS.has(key) && raw[key] !== undefined) extra[key] = raw[key];
  }
  if (jsonSize(extra) > VAULT_LIMITS.blobChars) {
    return { ok: false, reason: 'The attached data is too large to store.' };
  }

  const cardName =
    typeof card.name === 'string' && card.name.trim() !== ''
      ? card.name.slice(0, VAULT_LIMITS.cardNameLength)
      : cardId;
  const acquiredAt =
    typeof raw.purchaseDate === 'string' &&
    raw.purchaseDate.length <= VAULT_LIMITS.dateLength &&
    Number.isFinite(Date.parse(raw.purchaseDate))
      ? raw.purchaseDate
      : null;
  const variant =
    typeof raw.variant === 'string' &&
    raw.variant.trim() !== '' &&
    raw.variant.length <= VAULT_LIMITS.variantLength
      ? raw.variant
      : null;
  const costFields: LegacyCostFields = {
    purchasePrice: raw.purchasePrice,
    costKnown: raw.costKnown,
  };

  return {
    ok: true,
    gameSource,
    costFields,
    lot: {
      lotId,
      game,
      cardId,
      cardName,
      variant,
      condition,
      quantity,
      cost: costFromLegacy(costFields),
      acquisition: null,
      acquiredAt,
      notes: typeof raw.notes === 'string' && raw.notes !== '' ? raw.notes : null,
      grade: null,
      card,
      extra: Object.keys(extra).length > 0 ? extra : null,
      links: [],
    },
  };
}

/** The entry an older client expects for a lot. Decodes back to the same cost state. */
export function lotToLegacyVaultEntry(lot: VaultLot): LegacyVaultEntry {
  const entry: LegacyVaultEntry = {
    ...(lot.extra ?? {}),
    id: lot.lotId,
    card: lot.card ?? { id: lot.cardId, name: lot.cardName },
    ...costToLegacy(lot.cost),
    purchaseDate: lot.acquiredAt ?? lot.createdAt,
    quantity: lot.quantity,
    condition: lot.condition,
    game: lot.game,
  };
  if (lot.notes !== null) entry.notes = lot.notes;
  if (lot.variant !== null) entry.variant = lot.variant;
  return entry;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export type LegacyMergeResult =
  | { action: 'update'; patch: VaultLotPatch; notices: string[] }
  | { action: 'unchanged'; notices: string[] }
  | { action: 'skip'; reason: 'deleted' | 'game_mismatch' };

/**
 * What a legacy snapshot entry may change on a lot the server already holds.
 *
 * A legacy client knows nothing about versions, sales, links or tombstones,
 * so its entry is treated as an edit of the fields it can see and nothing
 * else: it never revives a deleted lot, never moves a lot to another game,
 * never rewrites the remaining quantity of a lot that has sales, and never
 * removes attached data it does not carry.
 */
export function mergeLegacyEntry(
  current: VaultLot,
  incoming: VaultLotInput,
  costFields: LegacyCostFields
): LegacyMergeResult {
  if (current.deletedAt !== null) return { action: 'skip', reason: 'deleted' };
  if (current.game !== incoming.game) return { action: 'skip', reason: 'game_mismatch' };

  const patch: VaultLotPatch = {};
  const notices: string[] = [];

  if (incoming.cardId !== current.cardId) patch.cardId = incoming.cardId;
  if (incoming.cardName !== current.cardName) patch.cardName = incoming.cardName;
  if (incoming.condition !== current.condition) patch.condition = incoming.condition;
  if ((incoming.notes ?? null) !== current.notes) patch.notes = incoming.notes ?? null;
  if (incoming.variant != null && incoming.variant !== current.variant) {
    patch.variant = incoming.variant;
  }
  if (incoming.acquiredAt != null && incoming.acquiredAt !== current.acquiredAt) {
    // The legacy entry falls back to the record's creation time; that echo is not an edit.
    if (!(current.acquiredAt === null && incoming.acquiredAt === current.createdAt)) {
      patch.acquiredAt = incoming.acquiredAt;
    }
  }
  // A lot stored without a snapshot is sent out with a stub; that stub coming back is not an edit.
  const currentCard = current.card ?? { id: current.cardId, name: current.cardName };
  if (incoming.card != null && !sameJson(incoming.card, currentCard)) patch.card = incoming.card;
  // Attached data (a grading result, say) is only ever added by a legacy client. A snapshot
  // without it comes from a device that saved the holding earlier, not from a removal.
  if (incoming.extra != null) {
    const extra = { ...(current.extra ?? {}), ...incoming.extra };
    if (!sameJson(extra, current.extra)) patch.extra = extra;
  }

  const cost = mergeLegacyCost(current.cost, costFields);
  if (!costEquals(cost, current.cost)) patch.cost = cost;

  if (incoming.quantity !== current.quantity) {
    if (soldQuantity(current) > 0) {
      notices.push('quantity_kept_lot_has_sales');
    } else {
      patch.quantity = incoming.quantity;
    }
  }

  return Object.keys(patch).length > 0
    ? { action: 'update', patch, notices }
    : { action: 'unchanged', notices };
}
