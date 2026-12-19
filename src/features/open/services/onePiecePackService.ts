import { OnePieceCard, OnePieceSet } from '../../../types/onepiece';
import { onePieceApi } from '../../../services/onepieceApi';
import {
  getSetConfig,
  normalizeCode,
  DON_SET_IDS,
  OnePieceSetOddsConfig,
  ALL_SET_CONFIGS,
  buildOddsRows,
  BOXES_PER_CASE,
  RarityPoolMeta,
} from '../data/setConfigs';
import {
  BoxSession,
  BulkOpenSession,
  OpenedPack,
  PullCard,
  RarityPools,
  SavedPull,
  OddsRow,
} from '../types';
import {
  toPullCard,
  isPackableRarity,
  isExcludedFromPacks,
  normalizeNumber,
  isReprintInsert,
} from './rarityClassifier';
import { openBox, openBoxes, openPack, packMarketValue, seededRng } from './packOdds';

const PULLS_KEY = 'op_sim_pulls_v1';

/**
 * Drop SP price outliers caused by bad TCGPlayer matches (e.g. $4800 on a
 * phantom SP). Keeps the card but clamps price to a sane SP band.
 */
function sanitizeSpPoolPrices(pools: RarityPools): void {
  const ABSOLUTE_SP_CAP = 800;
  const priced = pools.SP.map((c) => c.marketPrice ?? 0)
    .filter((p) => p > 0)
    .sort((a, b) => a - b);
  const median = priced.length > 0 ? priced[Math.floor(priced.length / 2)] : 100;
  const cap =
    priced.length >= 3 ? Math.min(Math.max(median * 8, 250), ABSOLUTE_SP_CAP) : ABSOLUTE_SP_CAP;
  for (const card of pools.SP) {
    if ((card.marketPrice ?? 0) > cap) {
      card.marketPrice = Math.min(median, ABSOLUTE_SP_CAP);
    }
  }
}

/** How long one catalog request may keep a rip waiting. */
export const SET_REQUEST_TIMEOUT_MS = 12_000;
/** A set's cards are reused for this long instead of being fetched per rip. */
export const SET_POOL_TTL_MS = 15 * 60 * 1000;
const MAX_BULK_BOXES = 48;
const REMEMBERED_OPENINGS = 12;

export type OpeningKind = 'pack' | 'box' | 'bulk';

/**
 * One opening, decided before anything is fetched. The seed fixes every card,
 * so asking again after a failure gives the same packs, not a new roll.
 */
export interface SetOpening {
  seed: string;
  kind: OpeningKind;
  code: string;
  boxCount: number;
  createdAt: string;
}

export type OpeningResult =
  | { kind: 'pack'; pack: OpenedPack }
  | { kind: 'box'; session: BoxSession }
  | { kind: 'bulk'; session: BulkOpenSession };

export type SetSimErrorKind = 'timeout' | 'network' | 'empty' | 'cancelled' | 'unknown_set';

export class SetSimError extends Error {
  constructor(
    readonly kind: SetSimErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'SetSimError';
  }

  /** Whether asking again can help. */
  get retryable(): boolean {
    return this.kind === 'timeout' || this.kind === 'network';
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SetSimDeps {
  api: {
    getSets(): Promise<OnePieceSet[]>;
    getSetCards(setId: string): Promise<OnePieceCard[]>;
  };
  now: () => number;
  randomSeed: () => string;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  poolTtlMs?: number;
}

/** Wait for the work, but never past the timeout or a cancel. */
function bounded<T>(work: Promise<T>, what: string, options: RequestOptions = {}): Promise<T> {
  const { signal, timeoutMs = SET_REQUEST_TIMEOUT_MS } = options;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new SetSimError('cancelled', 'Cancelled.'));
      return;
    }
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new SetSimError('cancelled', 'Cancelled.'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new SetSimError(
          'timeout',
          `${what} did not load within ${Math.round(timeoutMs / 1000)} seconds.`
        )
      );
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(
          error instanceof SetSimError
            ? error
            : new SetSimError('network', `${what} could not be loaded.`)
        );
      }
    );
  });
}

function emptyPools(): RarityPools {
  return {
    C: [],
    UC: [],
    R: [],
    L: [],
    SR: [],
    SEC: [],
    AA: [],
    LAA: [],
    SP: [],
    TR: [],
    MANGA: [],
    SAA: [],
    DON: [],
  };
}

interface Cached<T> {
  value: T;
  loadedAt: number;
}

export class OnePiecePackService {
  private poolsCache = new Map<string, Cached<RarityPools>>();
  private poolLoads = new Map<string, Promise<RarityPools>>();
  private donCache: Cached<PullCard[]> | null = null;
  private donLoad: Promise<PullCard[]> | null = null;
  private setsCache: OnePieceSet[] = [];
  private setsLoad: Promise<OnePieceSet[]> | null = null;
  private resolved = new Map<string, OpeningResult>();

  constructor(private readonly deps: SetSimDeps) {}

  private get poolTtlMs(): number {
    return this.deps.poolTtlMs ?? SET_POOL_TTL_MS;
  }

  private isFresh(entry: Cached<unknown> | null | undefined): boolean {
    return !!entry && this.deps.now() - entry.loadedAt < this.poolTtlMs;
  }

  async getSets(options: RequestOptions = {}): Promise<OnePieceSet[]> {
    if (this.setsCache.length > 0) return this.setsCache;
    // One request at a time: a retry joins the request already in flight.
    if (!this.setsLoad) {
      const load = this.deps.api.getSets();
      this.setsLoad = load;
      const settle = () => {
        if (this.setsLoad === load) this.setsLoad = null;
      };
      load.then((sets) => {
        this.setsCache = sets;
        settle();
      }, settle);
    }
    return bounded(this.setsLoad, 'The One Piece set list', options);
  }

  /**
   * Sets surfaced in the UI: main boosters OP-01…OP-16 always, plus extra
   * sets (EB/PRB) when present in the catalog.
   */
  async getOpenableSets(options: RequestOptions = {}): Promise<OnePieceSetOddsConfig[]> {
    const live = await this.getSets(options);
    const liveCodes = new Set(live.map((s) => normalizeCode(s.id)));
    const available = ALL_SET_CONFIGS.filter((cfg) =>
      cfg.catalogIds.some((id) => liveCodes.has(normalizeCode(id)))
    );
    const ordered = [...available].sort((a, b) => {
      const rank = (c: string) => (c.startsWith('OP-') ? Number(c.slice(3)) : 99);
      return rank(a.code) - rank(b.code);
    });
    return ordered;
  }

  async getSetConfigForCode(code: string): Promise<OnePieceSetOddsConfig | null> {
    const available = await this.getOpenableSets();
    return available.find((c) => normalizeCode(c.code) === normalizeCode(code)) ?? null;
  }

  private async fetchSetCards(code: string): Promise<OnePieceCard[]> {
    const cfg = getSetConfig(code);
    if (!cfg) return [];
    let failure: unknown = null;
    for (const catalogId of cfg.catalogIds) {
      try {
        const cards = await this.deps.api.getSetCards(catalogId);
        if (cards.length > 0) return cards;
      } catch (error) {
        failure = error;
      }
    }
    // A failed request is not an empty set: say so, so the rip can be retried.
    if (failure) throw failure;
    return [];
  }

  private async fetchDonCards(): Promise<OnePieceCard[]> {
    for (const id of DON_SET_IDS) {
      try {
        const cards = await this.deps.api.getSetCards(id);
        if (cards.length > 0) return cards;
      } catch {
        /* DON!! cards are optional: a box still opens without one */
      }
    }
    return [];
  }

  /**
   * Rarity pools for a set. Loaded once and reused until they are stale, so a
   * rip does not fetch the set again; a load already in flight is shared.
   */
  async getPools(code: string, options: RequestOptions = {}): Promise<RarityPools> {
    const cached = this.poolsCache.get(code);
    if (cached && this.isFresh(cached)) return cached.value;
    let load = this.poolLoads.get(code);
    if (!load) {
      const started = this.buildPools(code);
      load = started;
      this.poolLoads.set(code, started);
      const settle = () => {
        if (this.poolLoads.get(code) === started) this.poolLoads.delete(code);
      };
      started.then((pools) => {
        this.poolsCache.set(code, { value: pools, loadedAt: this.deps.now() });
        settle();
      }, settle);
    }
    try {
      return await bounded(load, `The ${code} card list`, options);
    } catch (error) {
      // Stale cards beat no cards when the refresh fails.
      if (cached && (error as SetSimError).kind !== 'cancelled') return cached.value;
      throw error;
    }
  }

  /** Build rarity pools for a set from the catalog. */
  private async buildPools(code: string): Promise<RarityPools> {
    const cards = await this.fetchSetCards(code);
    const pools = emptyPools();
    const seen = new Set<string>();
    const pulls: PullCard[] = [];

    for (const card of cards) {
      if (!isPackableRarity(card.rarity)) continue;
      if (isExcludedFromPacks(card.name)) continue;
      const pull = toPullCard({
        id: card.id,
        name: card.name,
        number: card.number,
        rarity: card.rarity,
        imageUrl: card.images?.small || card.images?.large,
        marketPrice: card.marketPrice,
      });
      const key = `${pull.rarity}::${normalizeNumber(pull.number)}::${normalizeNumber(pull.name)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pulls.push(pull);
    }

    // Numbers that already have a real Red Super / manga / SAA entry in this set.
    const ultraChaseNumbers = new Set(
      pulls
        .filter((p) => p.rarity === 'SAA' || p.rarity === 'MANGA')
        .map((p) => normalizeNumber(p.number))
    );

    for (const pull of pulls) {
      // Catalog junk: native "Sabo (120) (SP)" that steals Red SAA / manga price & art.
      // Real reprint SPs (OP07-118 etc.) keep their SP slot.
      if (
        pull.rarity === 'SP' &&
        !isReprintInsert(pull.number, code) &&
        ultraChaseNumbers.has(normalizeNumber(pull.number))
      ) {
        continue;
      }
      if (pools[pull.rarity]) pools[pull.rarity].push(pull);
    }

    // Cap absurd SP outliers (bad price matches) so one $4800 listing can't dominate EV.
    sanitizeSpPoolPrices(pools);
    return pools;
  }

  async getDonPool(options: RequestOptions = {}): Promise<PullCard[]> {
    if (this.donCache && this.isFresh(this.donCache)) return this.donCache.value;
    if (!this.donLoad) {
      const load = this.fetchDonCards().then((cards) =>
        cards.map((c) =>
          toPullCard({
            id: c.id,
            name: c.name,
            number: c.number,
            rarity: c.rarity,
            imageUrl: c.images?.small || c.images?.large,
            marketPrice: c.marketPrice,
          })
        )
      );
      this.donLoad = load;
      const settle = () => {
        if (this.donLoad === load) this.donLoad = null;
      };
      load.then((pool) => {
        this.donCache = { value: pool, loadedAt: this.deps.now() };
        settle();
      }, settle);
    }
    return bounded(this.donLoad, 'The DON!! card list', options);
  }

  /** Drop cached pools so classifier / price fixes apply without a full reload. */
  invalidatePools(code?: string): void {
    if (code) this.poolsCache.delete(code);
    else this.poolsCache.clear();
  }

  /** Decide an opening. Nothing is fetched and nothing is rolled yet. */
  createOpening(kind: OpeningKind, code: string, boxCount = 1): SetOpening {
    const boxes = kind === 'bulk' ? Math.max(1, Math.min(MAX_BULK_BOXES, Math.floor(boxCount))) : 1;
    return {
      seed: this.deps.randomSeed(),
      kind,
      code,
      boxCount: boxes,
      createdAt: new Date(this.deps.now()).toISOString(),
    };
  }

  /**
   * Turn an opening into its packs. The same opening always resolves to the
   * same packs: a finished one is remembered, and an unfinished one re-rolls
   * from its own seed.
   */
  async resolveOpening(opening: SetOpening, options: RequestOptions = {}): Promise<OpeningResult> {
    const done = this.resolved.get(opening.seed);
    if (done) return done;

    const cfg = getSetConfig(opening.code);
    if (!cfg)
      throw new SetSimError('unknown_set', `${opening.code} is not a set this simulator knows.`);

    const pools = await this.getPools(opening.code, options);
    if (pools.C.length + pools.UC.length + pools.R.length === 0) {
      throw new SetSimError(
        'empty',
        `The catalog has no cards for ${opening.code} yet, so there is nothing to open.`
      );
    }
    const donPool =
      opening.kind !== 'pack' && cfg.hasDon ? await this.getDonPool(options).catch(() => []) : [];
    if (options.signal?.aborted) throw new SetSimError('cancelled', 'Cancelled.');

    const rng = seededRng(`${opening.kind}|${opening.code}|${opening.boxCount}|${opening.seed}`);
    const openedAt = opening.createdAt;
    let result: OpeningResult;
    if (opening.kind === 'pack') {
      result = { kind: 'pack', pack: openPack(cfg, pools, rng, openedAt, 'pack') };
    } else if (opening.kind === 'box') {
      const packs = openBox(cfg, pools, rng, openedAt, donPool);
      result = { kind: 'box', session: this.toBoxSession(cfg.code, cfg.name, packs, openedAt) };
    } else {
      const boxPacks = openBoxes(cfg, pools, rng, openedAt, opening.boxCount, donPool);
      const boxes = boxPacks.map((packs, i) =>
        this.toBoxSession(cfg.code, cfg.name, packs, openedAt, i)
      );
      result = {
        kind: 'bulk',
        session: {
          id: `${cfg.code}-${openedAt}-bulk${opening.boxCount}`,
          code: cfg.code,
          setName: cfg.name,
          boxes,
          boxCount: opening.boxCount,
          packCount: boxes.reduce((s, b) => s + b.packs.length, 0),
          openedAt,
          hits: boxes
            .flatMap((b) => b.hits)
            .sort((a, b) => rarityRank(a.rarity) - rarityRank(b.rarity)),
          totalValue: boxes.reduce((sum, b) => sum + b.totalValue, 0),
          isCase: opening.boxCount === BOXES_PER_CASE,
        },
      };
    }

    this.resolved.set(opening.seed, result);
    if (this.resolved.size > REMEMBERED_OPENINGS) {
      const oldest = this.resolved.keys().next().value;
      if (oldest !== undefined) this.resolved.delete(oldest);
    }
    return result;
  }

  private toBoxSession(
    code: string,
    setName: string,
    packs: OpenedPack[],
    openedAt: string,
    boxIndex = 0
  ): BoxSession {
    const hits = packs
      .flatMap((p) => p.hits ?? p.cards.filter((c) => c.isChase))
      .sort((a, b) => rarityRank(a.rarity) - rarityRank(b.rarity));
    const totalValue = packs.reduce((sum, p) => sum + packMarketValue(p), 0);
    return {
      id: `${code}-${openedAt}-box${boxIndex}`,
      code,
      setName,
      packs,
      openedAt,
      hits,
      totalValue,
    };
  }

  /** The disclosed rates for a set. Fails rather than showing rates for cards it could not load. */
  async getOdds(
    code: string,
    options: RequestOptions = {}
  ): Promise<{ rows: OddsRow[]; meta: RarityPoolMeta; chase: PullCard[] }> {
    const cfg = getSetConfig(code);
    if (!cfg) return { rows: [], meta: { count: 0 }, chase: [] };
    const pools = await this.getPools(code, options);
    const meta: RarityPoolMeta = {
      count:
        pools.AA.length + pools.SP.length + pools.TR.length + pools.MANGA.length + pools.SEC.length,
    };
    return { rows: buildOddsRows(cfg, meta), meta, chase: topChasePulls(pools) };
  }

  // ---- Simulated collection (this browser only; never the vault) ----

  getSavedPulls(): SavedPull[] {
    try {
      const raw = this.deps.storage?.getItem(PULLS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as SavedPull[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** Returns false when the browser refused the write (private mode, full storage). */
  savePulls(pulls: PullCard[], code: string, setName: string, openedAt?: string): boolean {
    if (!this.deps.storage) return false;
    try {
      const existing = this.getSavedPulls();
      const savedAt = openedAt ?? new Date(this.deps.now()).toISOString();
      const entries: SavedPull[] = pulls.map((card) => ({
        card,
        code,
        setName,
        openedAt: savedAt,
      }));
      this.deps.storage.setItem(PULLS_KEY, JSON.stringify([...entries, ...existing]));
      return true;
    } catch {
      return false;
    }
  }

  removePull(pullId: string): void {
    try {
      const existing = this.getSavedPulls();
      this.deps.storage?.setItem(
        PULLS_KEY,
        JSON.stringify(existing.filter((p) => p.card.id !== pullId))
      );
    } catch {
      /* noop */
    }
  }

  clearPulls(): void {
    try {
      this.deps.storage?.removeItem(PULLS_KEY);
    } catch {
      /* noop */
    }
  }
}

/** Chase rarities whose cards headline a set. */
const CHASE_POOLS = ['SAA', 'MANGA', 'TR', 'SP', 'SEC', 'LAA', 'AA'] as const;

/**
 * The set's most valuable chase cards, by catalog market price, one per
 * card id. Cards with no price are left out rather than ranked as $0.
 */
export function topChasePulls(pools: RarityPools, limit = 5): PullCard[] {
  const seen = new Set<string>();
  const priced: PullCard[] = [];
  for (const key of CHASE_POOLS) {
    for (const card of pools[key] ?? []) {
      if (seen.has(card.id) || !(card.marketPrice != null && card.marketPrice > 0)) continue;
      seen.add(card.id);
      priced.push(card);
    }
  }
  return priced
    .sort((a, b) => (b.marketPrice ?? 0) - (a.marketPrice ?? 0) || a.id.localeCompare(b.id))
    .slice(0, limit);
}

export function rarityRank(rarity: string): number {
  const order: Record<string, number> = {
    SAA: 0,
    MANGA: 1,
    TR: 2,
    SP: 3,
    SEC: 4,
    LAA: 5,
    AA: 6,
    SR: 7,
    L: 8,
    R: 9,
    UC: 10,
    C: 11,
    DON: 12,
  };
  return order[rarity] ?? 99;
}

export function sortPullsBestFirst<T extends { rarity: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => rarityRank(a.rarity) - rarityRank(b.rarity));
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function randomSeed(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const onePiecePackService = new OnePiecePackService({
  api: onePieceApi,
  now: () => Date.now(),
  randomSeed,
  storage: browserStorage(),
});

/** The set shown first when nothing has been picked yet. */
export function getDefaultSetCode(): string {
  return 'OP-05';
}
