/**
 * Bounded, cached portfolio history.
 *
 * The maths is in ./engine (pure, tested on fixtures). This module loads the
 * dated marks it needs from the local price store and caches each answer for
 * a short time, keyed by who asked, the collection version and the window, so
 * opening the vault twice does not recompute a year of daily values.
 */
import { createHash } from 'crypto';
import { pricing } from '@tcgtracker/shared';
import type { VaultGame } from '@tcgtracker/shared';
import { getDb } from '../../db/database';
import { orderFinishes } from '../../pricing/observationStore';
import {
  addDays,
  computePortfolioHistory,
  defaultMarkKey,
  type HistoryLot,
  type MarkPoint,
  type PortfolioHistory,
} from './engine';

export * from './engine';

export const HISTORY_LIMITS = {
  minDays: 7,
  maxDays: 365,
  defaultDays: 90,
  maxLots: 2000,
  /** Distinct dated series loaded for one answer; prints past this stay unmarked and are counted. */
  maxSeries: 1000,
  cacheEntries: 200,
  cacheTtlMs: 10 * 60_000,
} as const;

export interface MarkRequest {
  key: string;
  game: VaultGame;
  cardId: string;
  variant: string | null;
}

export type MarkLoader = (
  requests: readonly MarkRequest[],
  from: string,
  to: string
) => Promise<Map<string, MarkPoint[]>>;

export interface PortfolioHistoryResponse {
  game: VaultGame;
  days: number;
  generatedAt: string;
  cached: boolean;
  /** Prints left unmarked because the answer reached its series limit. */
  seriesLimited: number;
  history: PortfolioHistory;
}

export class HistoryRequestError extends Error {}

const all = <T>(sql: string, params: unknown[]): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows ?? []) as T[])));
  });

const finishKeyOf = (variantKey: string | null | undefined): string => {
  const parsed = pricing.parseVariantKey(variantKey || 'normal');
  return `${parsed.edition}|${parsed.finish}`;
};

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Daily marks from the local store: the materialised canonical series for a
 * Pokémon finish (the card's default finish when the lot names none) and the
 * One Piece daily market price for a catalog printing. Observed days only.
 */
export const loadStoredMarks: MarkLoader = async (requests, from, to) => {
  const out = new Map<string, MarkPoint[]>();
  const pokemon = requests.filter((r) => r.game === 'pokemon');
  const onepiece = requests.filter((r) => r.game === 'onepiece');

  for (const batch of chunks([...new Set(pokemon.map((r) => r.cardId))], 300)) {
    const rows = await all<{
      cardId: string;
      variantKey: string | null;
      date: string;
      price: number;
    }>(
      `SELECT cm.cardId, cm.variantKey, c.date, c.price
         FROM card_mappings cm
         JOIN canonical_price_history c ON c.uniqueIdentifier = cm.uniqueIdentifier
        WHERE cm.cardId IN (${batch.map(() => '?').join(',')})
          AND c.date >= ? AND c.date <= ? AND c.price > 0
        ORDER BY cm.cardId, c.date, cm.uniqueIdentifier`,
      [...batch, from, to]
    );
    const byCard = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = byCard.get(row.cardId) ?? [];
      list.push(row);
      byCard.set(row.cardId, list);
    }
    for (const request of pokemon) {
      const cardRows = byCard.get(request.cardId);
      if (!cardRows || out.has(request.key)) continue;
      const wanted = finishKeyOf(
        request.variant ??
          orderFinishes([...new Set(cardRows.map((r) => r.variantKey || 'normal'))])[0]?.variantKey
      );
      const points: MarkPoint[] = [];
      for (const row of cardRows) {
        if (finishKeyOf(row.variantKey) !== wanted) continue;
        if (points.length > 0 && points[points.length - 1].day === row.date) continue;
        points.push({ day: row.date, cents: Math.round(row.price * 100) });
      }
      if (points.length > 0) out.set(request.key, points);
    }
  }

  for (const batch of chunks([...new Set(onepiece.map((r) => r.cardId))], 300)) {
    const rows = await all<{ catalogId: string; date: string; marketPrice: number }>(
      `SELECT catalogId, date, MAX(marketPrice) AS marketPrice
         FROM onepiece_price_history
        WHERE catalogId IN (${batch.map(() => '?').join(',')})
          AND date >= ? AND date <= ? AND marketPrice > 0
        GROUP BY catalogId, date
        ORDER BY catalogId, date`,
      [...batch, from, to]
    );
    for (const row of rows) {
      const key = `onepiece|${row.catalogId}`;
      const list = out.get(key) ?? [];
      list.push({ day: row.date, cents: Math.round(row.marketPrice * 100) });
      out.set(key, list);
    }
  }
  return out;
};

export interface HistoryServiceOptions {
  loadMarks?: MarkLoader;
  now?: () => Date;
  ttlMs?: number;
  maxEntries?: number;
}

export class PortfolioHistoryService {
  private readonly loadMarks: MarkLoader;
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly cache = new Map<string, { at: number; value: PortfolioHistoryResponse }>();
  private readonly pending = new Map<string, Promise<PortfolioHistoryResponse>>();

  constructor(options: HistoryServiceOptions = {}) {
    this.loadMarks = options.loadMarks ?? loadStoredMarks;
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.ttlMs ?? HISTORY_LIMITS.cacheTtlMs;
    this.maxEntries = options.maxEntries ?? HISTORY_LIMITS.cacheEntries;
  }

  static clampDays(value: unknown): number {
    const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
    if (!Number.isFinite(n)) return HISTORY_LIMITS.defaultDays;
    return Math.min(HISTORY_LIMITS.maxDays, Math.max(HISTORY_LIMITS.minDays, Math.trunc(n)));
  }

  /** A stable scope for lots a device sent: the same lots give the same key. */
  static deviceScope(lots: readonly HistoryLot[]): string {
    return `device:${createHash('sha256').update(JSON.stringify(lots)).digest('hex').slice(0, 32)}`;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  async compute(
    scope: string,
    game: VaultGame,
    lots: readonly HistoryLot[],
    days: number
  ): Promise<PortfolioHistoryResponse> {
    if (lots.length > HISTORY_LIMITS.maxLots) {
      throw new HistoryRequestError(
        `History covers at most ${HISTORY_LIMITS.maxLots} lots at a time; this collection has ${lots.length}.`
      );
    }
    const span = PortfolioHistoryService.clampDays(days);
    const nowDate = this.now();
    const to = nowDate.toISOString().slice(0, 10);
    const from = addDays(to, -(span - 1));
    const key = `${scope}|${game}|${from}|${to}`;
    const hit = this.cache.get(key);
    if (hit && nowDate.getTime() - hit.at < this.ttlMs) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return { ...hit.value, cached: true };
    }
    const running = this.pending.get(key);
    if (running) return running;

    const work = (async () => {
      const gameLots = lots.filter((lot) => lot.game === game);
      const requests = new Map<string, MarkRequest>();
      for (const lot of gameLots) {
        const markKey = defaultMarkKey(lot);
        if (markKey && !requests.has(markKey)) {
          requests.set(markKey, { key: markKey, game, cardId: lot.cardId, variant: lot.variant });
        }
      }
      const wanted = [...requests.values()];
      const loaded = wanted.slice(0, HISTORY_LIMITS.maxSeries);
      // Marks from before the window let its first days use a recent observation.
      const marks = await this.loadMarks(loaded, addDays(from, -7), to);
      const history = computePortfolioHistory(gameLots, marks, { from, to });
      const value: PortfolioHistoryResponse = {
        game,
        days: span,
        generatedAt: nowDate.toISOString(),
        cached: false,
        seriesLimited: wanted.length - loaded.length,
        history,
      };
      this.cache.set(key, { at: nowDate.getTime(), value });
      while (this.cache.size > this.maxEntries) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
      return value;
    })();
    this.pending.set(key, work);
    try {
      return await work;
    } finally {
      this.pending.delete(key);
    }
  }
}
