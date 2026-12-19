/**
 * The last deal feed this device received, kept so the page has something to
 * browse (with its age) when TCGTracker cannot be reached or the device is
 * offline. It is never shown as current.
 */
import type { DealGame, DealsResult } from './types';

const PREFIX = 'tcg.deals.last.v1';
const MAX_DEALS = 150;
const MAX_REVIEW = 50;
export const DEVICE_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60_000;

export interface DeviceSnapshot {
  result: DealsResult;
  receivedAt: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStore(): Store | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

const keyFor = (game: DealGame, cardId?: string) => `${PREFIX}:${game}:${cardId || '*'}`;

export function saveDeviceSnapshot(
  game: DealGame,
  cardId: string | undefined,
  result: DealsResult,
  receivedAt: number,
  store: Store | null = defaultStore()
): void {
  if (!store) return;
  // Only a feed with something in it is worth restoring.
  if (result.deals.length === 0 && result.review.length === 0) return;
  const trimmed: DealsResult = {
    ...result,
    deals: result.deals.slice(0, MAX_DEALS),
    review: result.review.slice(0, MAX_REVIEW),
  };
  try {
    store.setItem(keyFor(game, cardId), JSON.stringify({ receivedAt, result: trimmed }));
  } catch {
    // Storage full or blocked: the page works without the saved copy.
  }
}

export function loadDeviceSnapshot(
  game: DealGame,
  cardId: string | undefined,
  now: number,
  store: Store | null = defaultStore()
): DeviceSnapshot | null {
  if (!store) return null;
  try {
    const raw = store.getItem(keyFor(game, cardId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DeviceSnapshot>;
    const receivedAt = Number(parsed.receivedAt);
    const result = parsed.result;
    if (
      !Number.isFinite(receivedAt) ||
      !result ||
      !Array.isArray(result.deals) ||
      !Array.isArray(result.review) ||
      !result.meta
    ) {
      return null;
    }
    if (now - receivedAt > DEVICE_SNAPSHOT_MAX_AGE_MS || receivedAt > now + 60_000) {
      store.removeItem(keyFor(game, cardId));
      return null;
    }
    return { result, receivedAt };
  } catch {
    return null;
  }
}
