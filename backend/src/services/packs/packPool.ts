import { createHash } from 'crypto';
import type { Database } from 'sqlite3';
import { packEraBandFromSet } from '../../utils/packEraBand';
import { packCardIdentity, preferPackPoolCard } from '../../utils/packPoolDedupe';
import { allDbRows, getDbRow, runDb } from '../../utils/dbAsync';
import { PackDefinition, PackGame, PackMode } from './packConfig';
import {
  buildPoolIndex,
  computePackOdds,
  PackOdds,
  PackPoolEntry,
  PackPoolIndex,
} from './packDraw';

/**
 * The compact, versioned card pool behind the play-money packs.
 *
 * A pool is built from the catalog in short chunked queries (so one build never
 * blocks the single database connection for other requests), kept in memory,
 * and persisted so a restart does not rebuild it. Opening a pack only ever
 * reads the in-memory pool; it never queries price history.
 */

/** Bump when the entry shape or the eligibility rules change. */
export const POOL_FORMAT = 1;
/** A pool older than this is rebuilt in the background while it keeps serving. */
export const POOL_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const BUILD_RETRY_COOLDOWN_MS = 30 * 1000;
const CHUNK_ROWS = 1000;
const MAX_PRICE_CENTS = 100_000 * 100;
const PRICE_SOURCES = ['tcgcsv', 'tcgdex', 'catalog_fallback'];

/** TCGplayer product categories that are stored like sets but are not sets. */
const EXCLUDED_SET_NAMES = [
  'World Championship Decks',
  'Miscellaneous Cards & Products',
  'Prize Pack Series Cards',
  'Deck Exclusives',
  'League & Championship Cards',
  'Jumbo Cards',
  'Blister Exclusives',
  'Burger King Promos',
  'Countdown Calendar Promos',
  'Professor Program Promos',
  'Best of Promos',
  'Pikachu World Collection Promos',
  'ME01: Mega Evolution',
  'ME: Mega Evolution Promo',
  'MEE: Mega Evolution Energies',
  'SVE: Scarlet & Violet Energies',
];
const EXCLUDED_SET_NAME_PREFIXES = ['mcdonald'];
const EXCLUDED_SET_IDS = [
  'worldchampionshipdecks',
  'miscellaneouscardsproducts',
  'prizepackseriescards',
  'deckexclusives',
  'leaguechampionshipcards',
  'jumbocards',
  'blisterexclusives',
];

const excludedNames = new Set(EXCLUDED_SET_NAMES.map((name) => name.toLowerCase()));
const excludedIds = new Set(EXCLUDED_SET_IDS);

/** Promos and product pseudo-sets never appear in a pack. */
export function isPackEligibleSet(setId: string, setName: string): boolean {
  const id = setId.toLowerCase();
  const name = setName.toLowerCase();
  if (id.includes('promo') || name.includes('promo')) return false;
  if (excludedIds.has(id) || excludedNames.has(name)) return false;
  return !EXCLUDED_SET_NAME_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export function dollarsToCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(value * 100);
}

export interface LoadedPool {
  game: PackGame;
  version: string;
  builtAt: string;
  /** Oldest and newest price date among the pool's cards. */
  pricesFrom: string | null;
  pricesTo: string | null;
  entries: PackPoolEntry[];
  index: PackPoolIndex;
}

export type PoolState =
  | { status: 'ready'; pool: LoadedPool; refreshing: boolean }
  | { status: 'warming'; progress: { done: number; total: number } | null }
  | { status: 'failed'; message: string };

type EntryTuple = [
  cardId: string,
  name: string,
  setId: string,
  setName: string,
  number: string,
  rarity: string | null,
  imageSmall: string | null,
  imageLarge: string | null,
  priceCents: number,
  psa10Cents: number | null,
  band: string,
  priceDate: string | null,
];

function toTuple(entry: PackPoolEntry): EntryTuple {
  return [
    entry.cardId,
    entry.name,
    entry.setId,
    entry.setName,
    entry.number,
    entry.rarity,
    entry.imageSmall,
    entry.imageLarge,
    entry.priceCents,
    entry.psa10Cents,
    entry.band,
    entry.priceDate,
  ];
}

function fromTuple(tuple: EntryTuple): PackPoolEntry {
  const [
    cardId,
    name,
    setId,
    setName,
    number,
    rarity,
    imageSmall,
    imageLarge,
    priceCents,
    psa10Cents,
    band,
    priceDate,
  ] = tuple;
  return {
    identity: packCardIdentity({ id: cardId, name, number, set: { id: setId, name: setName } }),
    cardId,
    name,
    setId,
    setName,
    number,
    rarity,
    imageSmall,
    imageLarge,
    priceCents,
    psa10Cents,
    band,
    priceDate,
  };
}

/** Collapse the same physical card stored under several ids into one entry. */
export function dedupePoolEntries(entries: PackPoolEntry[]): PackPoolEntry[] {
  const byIdentity = new Map<string, PackPoolEntry>();
  const shape = (entry: PackPoolEntry) => ({
    id: entry.cardId,
    marketPrice: entry.priceCents,
    psa10Price: entry.psa10Cents ?? undefined,
    images: {
      small: entry.imageSmall ?? undefined,
      large: entry.imageLarge ?? undefined,
    },
  });
  for (const entry of entries) {
    const existing = byIdentity.get(entry.identity);
    if (!existing) {
      byIdentity.set(entry.identity, entry);
      continue;
    }
    const winner = preferPackPoolCard(shape(existing), shape(entry)).id === existing.cardId;
    const kept = winner ? existing : entry;
    const other = winner ? entry : existing;
    byIdentity.set(entry.identity, {
      ...kept,
      psa10Cents: kept.psa10Cents ?? other.psa10Cents,
    });
  }
  return [...byIdentity.values()].sort((a, b) =>
    a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0
  );
}

function assemblePool(game: PackGame, entries: PackPoolEntry[], builtAt: string): LoadedPool {
  const tuples = entries.map(toTuple);
  const dates = entries.map((entry) => entry.priceDate).filter((d): d is string => Boolean(d));
  dates.sort();
  const pricesFrom = dates[0] ?? null;
  const pricesTo = dates[dates.length - 1] ?? null;
  const digest = createHash('sha256').update(JSON.stringify(tuples)).digest('hex').slice(0, 10);
  return {
    game,
    version: `p${POOL_FORMAT}-${game}-${pricesTo ?? 'undated'}-${digest}`,
    builtAt,
    pricesFrom,
    pricesTo,
    entries,
    index: buildPoolIndex(entries, game === 'pokemon'),
  };
}

interface MappingRow {
  id: number;
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  cardNumber: string;
  rarity: string | null;
  variantKey: string | null;
  imageSmall: string | null;
  imageLarge: string | null;
  latestDate: string | null;
  latestPrice: number | null;
}

const sourceList = PRICE_SOURCES.map((source) => `'${source}'`).join(',');

/**
 * Latest price per mapping row through two primary-key seeks: the newest date
 * for the row, then the best market price on that date. A grouped scan of the
 * whole price history is what made the old pool request take minutes.
 */
const POKEMON_CHUNK_SQL = `
  SELECT m.id, m.cardId, m.cardName, m.setId, m.setName, m.cardNumber, m.rarity,
         m.variantKey, m.imageSmall, m.imageLarge, m.latestDate,
         (SELECT MAX(ph.marketPrice) FROM price_history ph
           WHERE ph.uniqueIdentifier = m.uniqueIdentifier
             AND ph.date = m.latestDate
             AND ph.source IN (${sourceList})) AS latestPrice
  FROM (
    SELECT cm.id, cm.cardId, cm.cardName, cm.setId, cm.setName, cm.cardNumber, cm.rarity,
           cm.variantKey, cm.imageSmall, cm.imageLarge, cm.uniqueIdentifier,
           (SELECT p.date FROM price_history p
             WHERE p.uniqueIdentifier = cm.uniqueIdentifier
               AND p.source IN (${sourceList})
             ORDER BY p.date DESC LIMIT 1) AS latestDate
    FROM card_mappings cm
    WHERE cm.id > ?
    ORDER BY cm.id
    LIMIT ?
  ) m`;

export interface PackPoolDeps {
  db: () => Database;
  now: () => Date;
  /** Yield between chunks so queued requests reach the database connection. */
  pause?: () => Promise<void>;
  /** Mapping rows read per query while building; small on purpose. */
  chunkRows?: number;
  onError?: (message: string, error: unknown) => void;
}

interface GameSlot {
  loaded: LoadedPool | null;
  loadedFromStore: boolean;
  building: Promise<LoadedPool> | null;
  progress: { done: number; total: number } | null;
  lastFailure: { at: number; message: string } | null;
  odds: Map<string, PackOdds>;
}

export class PackPoolService {
  private slots = new Map<PackGame, GameSlot>();

  constructor(private readonly deps: PackPoolDeps) {}

  private slot(game: PackGame): GameSlot {
    let slot = this.slots.get(game);
    if (!slot) {
      slot = {
        loaded: null,
        loadedFromStore: false,
        building: null,
        progress: null,
        lastFailure: null,
        odds: new Map(),
      };
      this.slots.set(game, slot);
    }
    return slot;
  }

  /**
   * The pool as it stands. Starts a load or a background rebuild when one is
   * due, but never waits for a build: callers get `warming` instead.
   */
  async getState(game: PackGame): Promise<PoolState> {
    const slot = this.slot(game);
    if (!slot.loaded && !slot.loadedFromStore) {
      slot.loadedFromStore = true;
      const stored = await this.readStored(game);
      if (stored && !slot.loaded) this.adopt(slot, stored);
    }

    const now = this.deps.now().getTime();
    const stale = slot.loaded ? now - Date.parse(slot.loaded.builtAt) > POOL_MAX_AGE_MS : true;
    const coolingDown =
      slot.lastFailure != null && now - slot.lastFailure.at < BUILD_RETRY_COOLDOWN_MS;
    if (stale && !slot.building && !coolingDown) {
      this.startBuild(game, slot);
    }

    if (slot.loaded) return { status: 'ready', pool: slot.loaded, refreshing: !!slot.building };
    if (slot.building) return { status: 'warming', progress: slot.progress };
    return { status: 'failed', message: slot.lastFailure?.message ?? 'The card pool is not built' };
  }

  /** Wait a bounded time for a pool; returns the state reached, ready or not. */
  async whenReady(game: PackGame, timeoutMs: number): Promise<PoolState> {
    const state = await this.getState(game);
    const building = this.slot(game).building;
    if (state.status !== 'warming' || !building || timeoutMs <= 0) return state;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([building.then(() => undefined).catch(() => undefined), timeout]);
    if (timer) clearTimeout(timer);
    return this.getState(game);
  }

  /** Build now and wait for it. Used at warm-up and by tests. */
  async rebuild(game: PackGame): Promise<LoadedPool> {
    const slot = this.slot(game);
    slot.loadedFromStore = true;
    return slot.building ?? this.startBuild(game, slot);
  }

  /** Exact odds for one pack and mode against the current pool, cached per version. */
  odds(pool: LoadedPool, pack: PackDefinition, mode: PackMode): PackOdds {
    const slot = this.slot(pool.game);
    const key = `${pool.version}|${pack.id}|${mode}`;
    let odds = slot.odds.get(key);
    if (!odds) {
      odds = computePackOdds(pool.index, pack, mode);
      slot.odds.set(key, odds);
    }
    return odds;
  }

  private adopt(slot: GameSlot, pool: LoadedPool): void {
    if (slot.loaded?.version !== pool.version) slot.odds.clear();
    slot.loaded = pool;
  }

  private startBuild(game: PackGame, slot: GameSlot): Promise<LoadedPool> {
    slot.progress = null;
    const run = (async () => {
      const entries =
        game === 'pokemon' ? await this.buildPokemonEntries(slot) : await this.buildOnePiece();
      const pool = assemblePool(game, entries, this.deps.now().toISOString());
      this.adopt(slot, pool);
      slot.lastFailure = null;
      await this.writeStored(pool);
      return pool;
    })();
    slot.building = run;
    const settle = () => {
      slot.building = null;
      slot.progress = null;
    };
    // One handler for both outcomes, so the slot is consistent the moment the
    // build promise settles for anyone awaiting it.
    run.then(settle, (error) => {
      const message = error instanceof Error ? error.message : String(error);
      slot.lastFailure = { at: this.deps.now().getTime(), message };
      settle();
      this.deps.onError?.(`Pack pool build failed for ${game}`, error);
    });
    return run;
  }

  private async buildPokemonEntries(slot: GameSlot): Promise<PackPoolEntry[]> {
    const db = this.deps.db();
    const total =
      (await getDbRow<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM card_mappings'))?.n ?? 0;
    slot.progress = { done: 0, total };

    const priced: Array<PackPoolEntry & { variantKey: string }> = [];
    let cursor = 0;
    for (;;) {
      const rows = await allDbRows<MappingRow>(db, POKEMON_CHUNK_SQL, [
        cursor,
        this.deps.chunkRows ?? CHUNK_ROWS,
      ]);
      if (rows.length === 0) break;
      cursor = rows[rows.length - 1].id;
      slot.progress = { done: slot.progress.done + rows.length, total };

      for (const row of rows) {
        const name = (row.cardName ?? '').trim();
        const setId = (row.setId ?? '').trim();
        const setName = (row.setName ?? '').trim();
        const number = (row.cardNumber ?? '').trim();
        if (!name || !setId || !number) continue;
        if (!isPackEligibleSet(setId, setName)) continue;
        const priceCents = dollarsToCents(row.latestPrice);
        if (priceCents == null || priceCents <= 0 || priceCents >= MAX_PRICE_CENTS) continue;
        const set = { id: setId, name: setName };
        priced.push({
          identity: packCardIdentity({ id: row.cardId, name, number, set }),
          cardId: row.cardId,
          name,
          setId,
          setName,
          number,
          rarity: row.rarity,
          imageSmall: row.imageSmall,
          imageLarge: row.imageLarge,
          priceCents,
          psa10Cents: null,
          band: packEraBandFromSet(set),
          priceDate: row.latestDate,
          variantKey: row.variantKey || 'normal',
        });
      }
      await this.deps.pause?.();
    }

    // One row per card id: the highest-priced variant stands for the card.
    const byCardId = new Map<string, PackPoolEntry & { variantKey: string }>();
    for (const entry of priced) {
      const existing = byCardId.get(entry.cardId);
      if (!existing || entry.priceCents > existing.priceCents) byCardId.set(entry.cardId, entry);
    }

    // Verified PSA 10 prices, preferring the variant the pool entry stands for.
    const graded = await allDbRows<{ cardId: string; variantKey: string | null; price: number }>(
      db,
      `SELECT cardId, variantKey, price FROM graded_prices
        WHERE grader = 'psa' AND grade = '10' AND verified = 1
          AND price IS NOT NULL AND price > 0`
    );
    const slabMatch = new Map<string, { cents: number; sameVariant: boolean }>();
    for (const row of graded) {
      const entry = byCardId.get(row.cardId);
      const cents = dollarsToCents(row.price);
      if (!entry || cents == null || cents <= 0 || cents >= MAX_PRICE_CENTS) continue;
      const sameVariant = (row.variantKey || 'normal') === entry.variantKey;
      const current = slabMatch.get(row.cardId);
      if (
        !current ||
        (sameVariant && !current.sameVariant) ||
        (sameVariant === current.sameVariant && cents > current.cents)
      ) {
        slabMatch.set(row.cardId, { cents, sameVariant });
      }
    }

    const entries: PackPoolEntry[] = [];
    for (const entry of byCardId.values()) {
      entries.push({
        identity: entry.identity,
        cardId: entry.cardId,
        name: entry.name,
        setId: entry.setId,
        setName: entry.setName,
        number: entry.number,
        rarity: entry.rarity,
        imageSmall: entry.imageSmall,
        imageLarge: entry.imageLarge,
        priceCents: entry.priceCents,
        psa10Cents: slabMatch.get(entry.cardId)?.cents ?? null,
        band: entry.band,
        priceDate: entry.priceDate,
      });
    }
    return dedupePoolEntries(entries);
  }

  private async buildOnePiece(): Promise<PackPoolEntry[]> {
    const rows = await allDbRows<{
      catalogId: string;
      cardSetId: string;
      cardName: string;
      setId: string;
      setName: string;
      rarity: string | null;
      imageUrl: string | null;
      marketPrice: number | null;
      syncedAt: string | null;
    }>(
      this.deps.db(),
      `SELECT catalogId, cardSetId, cardName, setId, setName, rarity, imageUrl, marketPrice,
              syncedAt
         FROM onepiece_catalog
        WHERE marketPrice IS NOT NULL AND marketPrice > 0`
    );
    const entries: PackPoolEntry[] = [];
    for (const row of rows) {
      const priceCents = dollarsToCents(row.marketPrice);
      if (priceCents == null || priceCents <= 0 || priceCents >= MAX_PRICE_CENTS) continue;
      const name = (row.cardName ?? '').trim();
      if (!name) continue;
      const set = { id: row.setId, name: row.setName };
      entries.push({
        identity: packCardIdentity({ id: row.catalogId, name, number: row.cardSetId, set }),
        cardId: row.catalogId,
        name,
        setId: row.setId,
        setName: row.setName,
        number: row.cardSetId,
        rarity: row.rarity,
        imageSmall: row.imageUrl,
        imageLarge: row.imageUrl,
        priceCents,
        psa10Cents: null,
        band: 'onepiece',
        priceDate: row.syncedAt ? row.syncedAt.slice(0, 10) : null,
      });
    }
    return dedupePoolEntries(entries);
  }

  private async readStored(game: PackGame): Promise<LoadedPool | null> {
    try {
      const row = await getDbRow<{ builtAt: string; format: number; payload: string }>(
        this.deps.db(),
        'SELECT builtAt, format, payload FROM pack_pools WHERE game = ?',
        [game]
      );
      if (!row || row.format !== POOL_FORMAT) return null;
      const tuples = JSON.parse(row.payload) as EntryTuple[];
      return assemblePool(game, tuples.map(fromTuple), row.builtAt);
    } catch (error) {
      // A server started before the pack migration has no table yet; the pool
      // then lives in memory only.
      this.deps.onError?.(`Stored pack pool unavailable for ${game}`, error);
      return null;
    }
  }

  private async writeStored(pool: LoadedPool): Promise<void> {
    try {
      await runDb(
        this.deps.db(),
        `INSERT INTO pack_pools (game, version, format, builtAt, cardCount, payload)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(game) DO UPDATE SET
           version = excluded.version,
           format = excluded.format,
           builtAt = excluded.builtAt,
           cardCount = excluded.cardCount,
           payload = excluded.payload`,
        [
          pool.game,
          pool.version,
          POOL_FORMAT,
          pool.builtAt,
          pool.entries.length,
          JSON.stringify(pool.entries.map(toTuple)),
        ]
      );
    } catch (error) {
      this.deps.onError?.(`Could not store the pack pool for ${pool.game}`, error);
    }
  }
}
