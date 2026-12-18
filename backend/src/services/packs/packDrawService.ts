import { findPack, ODDS_SCALE, PACK_DEFINITIONS, PackGame, PackMode } from './packConfig';
import { drawPull, PackOdds, PackPoolEntry, PullKind } from './packDraw';
import { LoadedPool, PackPoolService, PoolState } from './packPool';

/** How long a finished draw can be replayed by a retry instead of rolled again. */
export const DRAW_REPLAY_TTL_MS = 30 * 60 * 1000;
const DRAW_REPLAY_LIMIT = 5000;
/** A draw waits this long for a pool that is still being built before answering. */
export const DRAW_POOL_WAIT_MS = 6000;
/**
 * Longest a draw waits for card art the pool does not store. The lookup goes
 * through the set catalog, which can be waiting on a provider; the pull is
 * already decided by then, so it answers without art instead of holding the rip.
 */
export const IMAGE_LOOKUP_TIMEOUT_MS = 800;
export const MAX_EXCLUDED_IDENTITIES = 2000;

export interface PoolSummary {
  status: 'ready' | 'warming' | 'failed';
  version: string | null;
  builtAt: string | null;
  pricesFrom: string | null;
  pricesTo: string | null;
  cards: number | null;
  refreshing: boolean;
  progress: { done: number; total: number } | null;
  message: string | null;
}

export interface CatalogBracket {
  index: number;
  minCents: number;
  maxCents: number;
  /** Configured chance as a percentage. */
  configuredPercent: number;
  /** Null while the pool is not ready: availability is unknown, not zero. */
  candidates: number | null;
  available: boolean | null;
  effectivePercent: number | null;
  expectedValueCents: number | null;
}

export interface CatalogMode {
  brackets: CatalogBracket[];
  available: boolean | null;
  expectedValueCents: number | null;
  beatCostPercent: number | null;
  net: { p10Cents: number; p50Cents: number; p90Cents: number } | null;
  /** The cheapest and dearest card the pool can deliver; null while unknown. */
  lowestCents: number | null;
  highestCents: number | null;
}

export interface CatalogPack {
  id: string;
  name: string;
  tier: string;
  priceCents: number;
  cardsPerPack: number;
  description: string;
  modes: Record<PackMode, CatalogMode>;
}

export interface PackCatalog {
  game: PackGame;
  pool: PoolSummary;
  /** Whether a bracket can also resolve to a graded slab in this game. */
  slabs: boolean;
  packs: CatalogPack[];
}

export interface DrawnCard {
  id: string;
  name: string;
  number: string;
  rarity: string | null;
  set: { id: string; name: string };
  images?: { small?: string; large?: string };
  /** Raw market price in dollars, for the shared card components. */
  marketPrice: number;
  psa10Price?: number;
  eraBand: string;
}

export interface DrawResponse {
  drawId: string;
  game: PackGame;
  packId: string;
  mode: PackMode;
  poolVersion: string;
  pricesTo: string | null;
  bracket: {
    index: number;
    minCents: number;
    maxCents: number;
    configuredPercent: number;
    effectivePercent: number;
  };
  pull: {
    kind: PullKind;
    identity: string;
    valueCents: number;
    rawPriceCents: number;
    grader: 'PSA' | null;
    grade: '10' | null;
    card: DrawnCard;
  };
  /** True when the session had already pulled every card in this bracket. */
  repeatedBracket: boolean;
  /** True when this answer is the stored result of an earlier attempt. */
  replayed: boolean;
}

export type DrawResult =
  | { status: 'ok'; body: DrawResponse }
  | { status: 'warming'; pool: PoolSummary; retryAfterMs: number }
  | {
      status: 'unavailable';
      code: 'unknown_pack' | 'pool_failed' | 'pack_empty';
      message: string;
    };

export interface DrawRequest {
  drawId: string;
  game: PackGame;
  packId: string;
  mode: PackMode;
  excluded: string[];
}

export interface PackDrawDeps {
  now: () => Date;
  /** Fill in card images the pool does not store. */
  resolveImages?: (entry: PackPoolEntry) => Promise<{ small?: string; large?: string } | undefined>;
}

function percent(weight: number): number {
  return (weight * 100) / ODDS_SCALE;
}

/** The work's value, or undefined once it has failed or taken longer than `ms`. */
function settleWithin<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      }
    );
  });
}

function summarize(state: PoolState): PoolSummary {
  if (state.status === 'ready') {
    return {
      status: 'ready',
      version: state.pool.version,
      builtAt: state.pool.builtAt,
      pricesFrom: state.pool.pricesFrom,
      pricesTo: state.pool.pricesTo,
      cards: state.pool.entries.length,
      refreshing: state.refreshing,
      progress: null,
      message: null,
    };
  }
  return {
    status: state.status,
    version: null,
    builtAt: null,
    pricesFrom: null,
    pricesTo: null,
    cards: null,
    refreshing: state.status === 'warming',
    progress: state.status === 'warming' ? state.progress : null,
    message: state.status === 'failed' ? state.message : null,
  };
}

function catalogMode(
  rows: Array<{ minCents: number; maxCents: number; weight: number }>,
  odds: PackOdds | null
): CatalogMode {
  return {
    brackets: rows.map((row, index) => {
      const bracket = odds?.brackets[index];
      return {
        index,
        minCents: row.minCents,
        maxCents: row.maxCents,
        configuredPercent: percent(row.weight),
        candidates: bracket ? bracket.candidates : null,
        available: bracket ? bracket.available : null,
        effectivePercent: bracket ? bracket.effectiveChance * 100 : null,
        expectedValueCents:
          bracket?.expectedValueCents != null ? Math.round(bracket.expectedValueCents) : null,
      };
    }),
    available: odds ? odds.available : null,
    expectedValueCents:
      odds?.expectedValueCents != null ? Math.round(odds.expectedValueCents) : null,
    beatCostPercent: odds?.beatCostChance != null ? odds.beatCostChance * 100 : null,
    net: odds?.net ?? null,
    lowestCents: odds?.lowestCents ?? null,
    highestCents: odds?.highestCents ?? null,
  };
}

export class PackDrawService {
  private replay = new Map<string, { at: number; body: DrawResponse }>();

  constructor(
    private readonly pools: PackPoolService,
    private readonly deps: PackDrawDeps
  ) {}

  /** Pack definitions with the odds the current pool really produces. */
  async catalog(game: PackGame): Promise<PackCatalog> {
    const state = await this.pools.getState(game);
    const pool = state.status === 'ready' ? state.pool : null;
    return {
      game,
      pool: summarize(state),
      slabs: game === 'pokemon',
      packs: PACK_DEFINITIONS.map((pack) => ({
        id: pack.id,
        name: pack.name,
        tier: pack.tier,
        priceCents: pack.priceCents,
        cardsPerPack: pack.cardsPerPack,
        description: pack.description,
        modes: {
          normal: catalogMode(
            pack.brackets.normal,
            pool ? this.pools.odds(pool, pack, 'normal') : null
          ),
          boosted: catalogMode(
            pack.brackets.boosted,
            pool ? this.pools.odds(pool, pack, 'boosted') : null
          ),
        },
      })),
    };
  }

  /**
   * Resolve one draw. The draw id is the seed: asking again with the same id
   * returns the same pull, whether it is replayed from memory or rolled again
   * against the same pool version.
   */
  async draw(request: DrawRequest): Promise<DrawResult> {
    const pack = findPack(request.packId);
    if (!pack) {
      return { status: 'unavailable', code: 'unknown_pack', message: 'Unknown pack' };
    }

    const key = [request.game, request.packId, request.mode, request.drawId].join('|');
    const now = this.deps.now().getTime();
    const stored = this.replay.get(key);
    if (stored && now - stored.at <= DRAW_REPLAY_TTL_MS) {
      return { status: 'ok', body: { ...stored.body, replayed: true } };
    }

    const state = await this.pools.whenReady(request.game, DRAW_POOL_WAIT_MS);
    if (state.status === 'warming') {
      return { status: 'warming', pool: summarize(state), retryAfterMs: 1500 };
    }
    if (state.status === 'failed') {
      return { status: 'unavailable', code: 'pool_failed', message: state.message };
    }

    const pool = state.pool;
    const outcome = drawPull(pool.index, pack, request.mode, key, new Set(request.excluded));
    if (!outcome.ok) {
      return {
        status: 'unavailable',
        code: 'pack_empty',
        message: 'No card in the pool falls in any of this pack’s price brackets right now.',
      };
    }

    const odds = this.pools.odds(pool, pack, request.mode);
    const body: DrawResponse = {
      drawId: request.drawId,
      game: request.game,
      packId: pack.id,
      mode: request.mode,
      poolVersion: pool.version,
      pricesTo: pool.pricesTo,
      bracket: {
        index: outcome.bracketIndex,
        minCents: outcome.bracket.minCents,
        maxCents: outcome.bracket.maxCents,
        configuredPercent: percent(outcome.bracket.weight),
        effectivePercent: odds.brackets[outcome.bracketIndex].effectiveChance * 100,
      },
      pull: {
        kind: outcome.candidate.kind,
        identity: outcome.candidate.entry.identity,
        valueCents: outcome.candidate.valueCents,
        rawPriceCents: outcome.candidate.entry.priceCents,
        grader: outcome.candidate.kind === 'slab' ? 'PSA' : null,
        grade: outcome.candidate.kind === 'slab' ? '10' : null,
        card: await this.toCard(pool, outcome.candidate.entry),
      },
      repeatedBracket: outcome.repeatedBracket,
      replayed: false,
    };

    this.remember(key, now, body);
    return { status: 'ok', body };
  }

  private async toCard(pool: LoadedPool, entry: PackPoolEntry): Promise<DrawnCard> {
    let images: { small?: string; large?: string } | undefined;
    if (entry.imageSmall || entry.imageLarge) {
      images = {
        small: entry.imageSmall ?? entry.imageLarge ?? undefined,
        large: entry.imageLarge ?? entry.imageSmall ?? undefined,
      };
    } else if (this.deps.resolveImages) {
      // A missing or slow image never fails or holds a draw; the card just
      // shows without art.
      images = await settleWithin(this.deps.resolveImages(entry), IMAGE_LOOKUP_TIMEOUT_MS);
    }
    return {
      id: entry.cardId,
      name: entry.name,
      number: entry.number,
      rarity: entry.rarity,
      set: { id: entry.setId, name: entry.setName },
      ...(images ? { images } : {}),
      marketPrice: entry.priceCents / 100,
      ...(pool.game === 'pokemon' && entry.psa10Cents != null
        ? { psa10Price: entry.psa10Cents / 100 }
        : {}),
      eraBand: entry.band,
    };
  }

  private remember(key: string, at: number, body: DrawResponse): void {
    this.replay.set(key, { at, body });
    if (this.replay.size <= DRAW_REPLAY_LIMIT) return;
    for (const [oldKey, value] of this.replay) {
      if (this.replay.size <= DRAW_REPLAY_LIMIT && at - value.at <= DRAW_REPLAY_TTL_MS) break;
      this.replay.delete(oldKey);
    }
  }
}
