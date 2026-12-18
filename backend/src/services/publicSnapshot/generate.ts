/**
 * Builds a last-known-good public snapshot from a database.
 *
 * What goes in is decided here, by construction, not by filtering afterwards:
 * the generator only ever reads the catalog tables and the canonical price
 * series, and it only writes catalog facts and cohort-level statistics.
 *
 * Never included: accounts, holdings, lots, watchlists, alerts, binders,
 * trades, grading photos or results, saved or account-specific listings, and
 * any credential. Also not included: per-card prices. The repository's
 * data-source notes credit the price providers but record no permission to
 * republish their per-product figures as a standalone file, so those stay in
 * each browser's own cache of responses it already received (see
 * src/services/lastKnownGood). The manifest lists that exclusion.
 */
import fs from 'fs';
import path from 'path';
import type { Database } from 'sqlite3';
import { allDbRows, getDbRow } from '../../utils/dbAsync';
import {
  SNAPSHOT_FILE_PATTERN,
  SNAPSHOT_FORMAT,
  SNAPSHOT_MANIFEST_NAME,
  SNAPSHOT_VERSION,
  manifestHash,
  scopeFileName,
  sha256Hex,
  type SnapshotCoverage,
  type SnapshotManifest,
  type SnapshotRedistribution,
  type SnapshotScopeEntry,
} from './format';

export const DEFAULT_SNAPSHOT_TTL_MS = 72 * 60 * 60 * 1000;

/** Tables the generator may read. Anything a person owns is absent on purpose. */
export const SNAPSHOT_SOURCE_TABLES = [
  'catalog_cards',
  'card_mappings',
  'onepiece_catalog',
  'canonical_price_history',
  'onepiece_price_history',
  'sync_runs',
] as const;

export const SNAPSHOT_EXCLUSIONS: SnapshotManifest['excluded'] = [
  {
    scope: 'prices.per-card',
    reason:
      'No recorded permission to republish per-product prices; kept only in the local cache of each browser.',
  },
  {
    scope: 'accounts',
    reason: 'Holdings, lots, watchlists, alerts, binders, trades and photos are never published.',
  },
  {
    scope: 'listings',
    reason: 'Marketplace listings are account- and time-specific and are never published.',
  },
];

interface BuiltScope {
  payload: unknown;
  rows: number;
  sourceTime: string | null;
  coverage: SnapshotCoverage;
  redistribution: SnapshotRedistribution;
  description: string;
}

export interface GenerateOptions {
  db: Database;
  outDir: string;
  /** Generation time in epoch milliseconds. */
  now: number;
  ttlMs?: number;
}

export interface GenerateResult {
  manifest: SnapshotManifest;
  manifestPath: string;
  totalBytes: number;
  /** Scopes that could not be built because their source table does not exist. */
  missingSources: string[];
}

/** 'YYYY-MM-DD HH:MM:SS' (SQLite, UTC) or an ISO string, as ISO-8601. Null when unreadable. */
const toIsoTime = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? `${value}T00:00:00Z`
      : value;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** Release dates arrive as 2026/03/27 or 2025-04-18; anything else is unknown. */
const toIsoDate = (value: string | null | undefined): string | null => {
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(value ?? '');
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
};

const text = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

const latest = (times: Array<string | null>): string | null =>
  times.reduce<string | null>((best, t) => (t && (!best || t > best) ? t : best), null);

const toCents = (dollars: number): number => Math.round(dollars * 100);

/** Median of integer cents; null for an empty list (unknown, not zero). */
export function medianInt(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

interface CatalogRow {
  id: string;
  name: string;
  setId: string;
  setName: string;
  releaseDate: string | null;
  number: string | null;
  rarity: string | null;
  image: string | null;
  syncedAt: string | null;
}

interface SetSummary {
  id: string;
  name: string;
  releaseDate: string | null;
  cards: number;
}

const summarizeSets = (rows: CatalogRow[]): SetSummary[] => {
  const bySet = new Map<string, SetSummary>();
  for (const row of rows) {
    const existing = bySet.get(row.setId);
    if (existing) {
      existing.cards += 1;
      existing.releaseDate = existing.releaseDate ?? row.releaseDate;
    } else {
      bySet.set(row.setId, {
        id: row.setId,
        name: row.setName,
        releaseDate: row.releaseDate,
        cards: 1,
      });
    }
  }
  // Newest first; sets with no known date last, then by id so the order is stable.
  return [...bySet.values()].sort(
    (a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '') || a.id.localeCompare(b.id)
  );
};

const LOOKUP_COLUMNS = ['id', 'name', 'set', 'number', 'rarity', 'image'] as const;

const buildCatalogScopes = (
  game: 'pokemon' | 'onepiece',
  language: string | null,
  rows: CatalogRow[]
): { sets: BuiltScope; lookup: BuiltScope; summary: SetSummary[]; sourceTime: string | null } => {
  const summary = summarizeSets(rows);
  const sourceTime = latest(rows.map((row) => toIsoTime(row.syncedAt)));
  const coverage: SnapshotCoverage = rows.length === 0 ? 'empty' : 'complete';
  const label = language ? `${game} (${language})` : game;
  const setIndex = new Map(summary.map((set, index) => [set.id, index]));
  const sorted = [...rows].sort(
    (a, b) => a.setId.localeCompare(b.setId) || a.id.localeCompare(b.id)
  );
  return {
    summary,
    sourceTime,
    sets: {
      payload: { game, language, sets: summary },
      rows: summary.length,
      sourceTime,
      coverage,
      redistribution: 'catalog-facts',
      description: `Set list for ${label}: id, name, release date, card count.`,
    },
    lookup: {
      payload: {
        game,
        language,
        columns: LOOKUP_COLUMNS,
        sets: summary.map((set) => ({ id: set.id, name: set.name })),
        rows: sorted.map((row) => [
          row.id,
          row.name,
          setIndex.get(row.setId),
          row.number,
          row.rarity,
          row.image,
        ]),
      },
      rows: sorted.length,
      sourceTime,
      coverage,
      redistribution: 'catalog-facts',
      description: `Card index for ${label}: id, name, set, number, rarity and a link to the publisher's image.`,
    },
  };
};

export const PRICE_BANDS: Array<{ id: string; minCents: number; maxCents: number | null }> = [
  { id: 'under-5', minCents: 0, maxCents: 500 },
  { id: '5-to-25', minCents: 500, maxCents: 2500 },
  { id: '25-to-100', minCents: 2500, maxCents: 10000 },
  { id: '100-plus', minCents: 10000, maxCents: null },
];

interface PricePair {
  cents: number;
  /** Price on the comparison date; null when the print had none. */
  priorCents: number | null;
}

/**
 * A median over a handful of prints is those prints' prices. Below this many,
 * the medians are withheld (the counts still publish), so the claim that no
 * single product's price can be read back out holds for every cohort.
 */
export const MIN_COHORT_FOR_MEDIAN = 5;

interface CohortStats {
  id: string;
  /** Prints with a price on the latest date. */
  priced: number;
  /** Null when the cohort is empty or too small to publish a median. */
  medianCents: number | null;
  /** Prints priced on both dates; the base of the breadth counts. */
  comparable: number;
  advancers: number | null;
  decliners: number | null;
  unchanged: number | null;
  /** Median change in basis points; null when nothing is comparable or too few are. */
  medianChangeBps: number | null;
  /** Why a median is absent although prints were priced; null when nothing is withheld. */
  withheld: 'small-cohort' | null;
}

const cohortStats = (id: string, pairs: PricePair[]): CohortStats => {
  const comparable = pairs.filter(
    (pair): pair is { cents: number; priorCents: number } =>
      pair.priorCents != null && pair.priorCents > 0
  );
  const known = comparable.length > 0;
  const priceMedianOk = pairs.length >= MIN_COHORT_FOR_MEDIAN;
  const changeMedianOk = comparable.length >= MIN_COHORT_FOR_MEDIAN;
  return {
    id,
    priced: pairs.length,
    medianCents: priceMedianOk ? medianInt(pairs.map((pair) => pair.cents)) : null,
    comparable: comparable.length,
    advancers: known ? comparable.filter((p) => p.cents > p.priorCents).length : null,
    decliners: known ? comparable.filter((p) => p.cents < p.priorCents).length : null,
    unchanged: known ? comparable.filter((p) => p.cents === p.priorCents).length : null,
    medianChangeBps: changeMedianOk
      ? medianInt(
          comparable.map((p) => Math.round(((p.cents - p.priorCents) / p.priorCents) * 10000))
        )
      : null,
    withheld:
      (pairs.length > 0 && !priceMedianOk) || (known && !changeMedianOk) ? 'small-cohort' : null,
  };
};

interface MarketGroup {
  game: 'pokemon' | 'onepiece';
  language: string | null;
  /** Why the group has no figures, when it has none. */
  status: 'ok' | 'no_qualifying_rows';
  asOfDate: string | null;
  comparedWithDate: string | null;
  all: CohortStats;
  bands: CohortStats[];
}

const marketGroup = (
  game: 'pokemon' | 'onepiece',
  language: string | null,
  asOfDate: string | null,
  comparedWithDate: string | null,
  pairs: PricePair[]
): MarketGroup => ({
  game,
  language,
  status: pairs.length > 0 ? 'ok' : 'no_qualifying_rows',
  asOfDate,
  comparedWithDate,
  all: cohortStats('all', pairs),
  bands: PRICE_BANDS.map((band) =>
    cohortStats(
      band.id,
      pairs.filter(
        (pair) =>
          pair.cents >= band.minCents && (band.maxCents == null || pair.cents < band.maxCents)
      )
    )
  ),
});

const COMPARE_DAYS = 7;

const daysBefore = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

async function buildMarketCohorts(db: Database, tables: Set<string>): Promise<BuiltScope> {
  const groups: MarketGroup[] = [];
  let asOfBasis: 'last-completed-ingest' | 'latest-stored-date' = 'latest-stored-date';

  if (tables.has('canonical_price_history') && tables.has('card_mappings')) {
    // The canonical series is carried forward on days nothing was ingested,
    // so its newest date can be later than the newest real observation. The
    // honest "as of" is the last day an ingest actually completed.
    const ingested = tables.has('sync_runs')
      ? ((
          await getDbRow<{ d: string | null }>(
            db,
            `SELECT MAX(runDate) AS d FROM sync_runs
              WHERE runType = 'price_update' AND status = 'completed'`
          )
        )?.d ?? null)
      : null;
    const asOf =
      (
        await getDbRow<{ d: string | null }>(
          db,
          `SELECT MAX(date) AS d FROM canonical_price_history WHERE date <= ?`,
          [ingested ?? '9999-12-31']
        )
      )?.d ?? null;
    asOfBasis = ingested ? 'last-completed-ingest' : 'latest-stored-date';
    const prior = asOf
      ? ((
          await getDbRow<{ d: string | null }>(
            db,
            `SELECT MAX(date) AS d FROM canonical_price_history WHERE date <= ?`,
            [daysBefore(asOf, COMPARE_DAYS)]
          )
        )?.d ?? null)
      : null;
    const rows = asOf
      ? await allDbRows<{ language: string; price: number; prior: number | null }>(
          db,
          `SELECT cm.language AS language, c.price AS price, p.price AS prior
             FROM canonical_price_history c
             JOIN card_mappings cm ON cm.uniqueIdentifier = c.uniqueIdentifier
             LEFT JOIN canonical_price_history p
               ON p.uniqueIdentifier = c.uniqueIdentifier AND p.date = ?
            WHERE c.date = ? AND c.price > 0`,
          [prior, asOf]
        )
      : [];
    for (const language of ['en', 'ja']) {
      const pairs = rows
        .filter((row) => row.language === language)
        .map((row) => ({
          cents: toCents(row.price),
          priorCents: row.prior != null && row.prior > 0 ? toCents(row.prior) : null,
        }));
      groups.push(marketGroup('pokemon', language, asOf, prior, pairs));
    }
  }

  if (tables.has('onepiece_price_history')) {
    const asOf =
      (
        await getDbRow<{ d: string | null }>(
          db,
          `SELECT MAX(date) AS d FROM onepiece_price_history`
        )
      )?.d ?? null;
    const prior = asOf
      ? ((
          await getDbRow<{ d: string | null }>(
            db,
            `SELECT MAX(date) AS d FROM onepiece_price_history WHERE date <= ?`,
            [daysBefore(asOf, COMPARE_DAYS)]
          )
        )?.d ?? null)
      : null;
    const rows = asOf
      ? await allDbRows<{ price: number; prior: number | null }>(
          db,
          `SELECT c.marketPrice AS price, p.marketPrice AS prior
             FROM onepiece_price_history c
             LEFT JOIN onepiece_price_history p
               ON p.catalogId = c.catalogId AND p.date = ? AND p.source = c.source
            WHERE c.date = ? AND c.marketPrice > 0`,
          [prior, asOf]
        )
      : [];
    groups.push(
      marketGroup(
        'onepiece',
        null,
        asOf,
        prior,
        rows.map((row) => ({
          cents: toCents(row.price),
          priorCents: row.prior != null && row.prior > 0 ? toCents(row.prior) : null,
        }))
      )
    );
  }

  const priced = groups.reduce((sum, group) => sum + group.all.priced, 0);
  return {
    payload: {
      compareDays: COMPARE_DAYS,
      // How the Pokémon "as of" date was chosen; 'latest-stored-date' may
      // include carried-forward days.
      pokemonAsOfBasis: asOfBasis,
      bands: PRICE_BANDS,
      groups,
    },
    rows: groups.length,
    sourceTime: latest(groups.map((group) => toIsoTime(group.asOfDate))),
    coverage: priced === 0 ? 'empty' : asOfBasis === 'latest-stored-date' ? 'partial' : 'complete',
    redistribution: 'derived-aggregate',
    description:
      'Market breadth by game, language and price band: counts, median price and median 7-day change. No per-card prices; medians of fewer than five prints are withheld.',
  };
}

async function readPokemonCatalog(db: Database, language: string): Promise<CatalogRow[]> {
  const rows = await allDbRows<{
    cardId: string;
    cardName: string;
    setId: string;
    setName: string;
    setReleaseDate: string | null;
    cardNumber: string | null;
    rarity: string | null;
    imageSmall: string | null;
    syncedAt: string | null;
  }>(
    db,
    `SELECT cardId, cardName, setId, setName, setReleaseDate, cardNumber, rarity, imageSmall, syncedAt
       FROM catalog_cards WHERE language = ?`,
    [language]
  );
  return rows.map((row) => ({
    id: row.cardId,
    name: row.cardName,
    setId: row.setId,
    setName: row.setName,
    releaseDate: toIsoDate(row.setReleaseDate),
    number: text(row.cardNumber),
    rarity: text(row.rarity),
    image: text(row.imageSmall),
    syncedAt: row.syncedAt,
  }));
}

async function readOnePieceCatalog(db: Database): Promise<CatalogRow[]> {
  const rows = await allDbRows<{
    catalogId: string;
    cardSetId: string;
    cardName: string;
    setId: string;
    setName: string;
    rarity: string | null;
    imageUrl: string | null;
    syncedAt: string | null;
  }>(
    db,
    `SELECT catalogId, cardSetId, cardName, setId, setName, rarity, imageUrl, syncedAt
       FROM onepiece_catalog`
  );
  return rows.map((row) => ({
    id: row.catalogId,
    name: row.cardName,
    setId: row.setId,
    setName: row.setName,
    // The One Piece catalog carries no release dates: unknown, not a date.
    releaseDate: null,
    number: text(row.cardSetId),
    rarity: text(row.rarity),
    image: text(row.imageUrl),
    syncedAt: row.syncedAt,
  }));
}

const NEWEST_SETS_ON_HOME = 6;

export async function buildSnapshotScopes(
  db: Database
): Promise<{ scopes: Record<string, BuiltScope>; missingSources: string[] }> {
  const present = new Set(
    (
      await allDbRows<{ name: string }>(
        db,
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${SNAPSHOT_SOURCE_TABLES.map(() => '?').join(',')})`,
        [...SNAPSHOT_SOURCE_TABLES]
      )
    ).map((row) => row.name)
  );
  const missingSources = SNAPSHOT_SOURCE_TABLES.filter((table) => !present.has(table));
  const scopes: Record<string, BuiltScope> = {};
  const home: Array<{
    game: string;
    language: string | null;
    cards: number;
    sets: number;
    newestSets: SetSummary[];
    catalogAsOf: string | null;
  }> = [];

  const addCatalog = (
    key: string,
    game: 'pokemon' | 'onepiece',
    language: string | null,
    rows: CatalogRow[]
  ) => {
    const built = buildCatalogScopes(game, language, rows);
    scopes[`sets.${key}`] = built.sets;
    scopes[`lookup.${key}`] = built.lookup;
    home.push({
      game,
      language,
      cards: rows.length,
      sets: built.summary.length,
      newestSets: built.summary.slice(0, NEWEST_SETS_ON_HOME),
      catalogAsOf: built.sourceTime,
    });
  };

  if (present.has('catalog_cards')) {
    addCatalog('pokemon.en', 'pokemon', 'en', await readPokemonCatalog(db, 'en'));
    addCatalog('pokemon.ja', 'pokemon', 'ja', await readPokemonCatalog(db, 'ja'));
  }
  if (present.has('onepiece_catalog')) {
    addCatalog('onepiece', 'onepiece', null, await readOnePieceCatalog(db));
  }

  const market = await buildMarketCohorts(db, present);
  scopes['market.cohorts'] = market;

  const cards = home.reduce((sum, entry) => sum + entry.cards, 0);
  scopes.home = {
    payload: { catalogs: home, marketAsOf: market.sourceTime },
    rows: home.length,
    sourceTime: latest([...home.map((entry) => entry.catalogAsOf), market.sourceTime]),
    coverage: cards === 0 ? 'empty' : missingSources.length > 0 ? 'partial' : 'complete',
    redistribution: 'catalog-facts',
    description: 'Front page facts: catalog sizes, newest sets and how fresh the data is.',
  };

  return { scopes, missingSources };
}

/**
 * Write a snapshot directory. Scope files are written first and the manifest
 * is swapped in last with a rename, so a reader never sees a manifest that
 * points at a file that is not there yet. Files from the generation before
 * are kept so a reader holding the previous manifest still resolves.
 */
export async function generatePublicSnapshot(options: GenerateOptions): Promise<GenerateResult> {
  const { db, outDir, now } = options;
  const ttlMs = options.ttlMs ?? DEFAULT_SNAPSHOT_TTL_MS;
  if (!(ttlMs > 0)) throw new Error('Snapshot lifetime must be positive');

  const { scopes, missingSources } = await buildSnapshotScopes(db);
  fs.mkdirSync(outDir, { recursive: true });

  const manifestPath = path.join(outDir, SNAPSHOT_MANIFEST_NAME);
  let previousFiles: string[] = [];
  try {
    const previous = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SnapshotManifest;
    previousFiles = Object.values(previous.scopes ?? {}).map((entry) => entry.file);
  } catch {
    // No earlier snapshot, or an unreadable one: nothing to keep.
  }

  const entries: Record<string, SnapshotScopeEntry> = {};
  let totalBytes = 0;
  for (const name of Object.keys(scopes).sort()) {
    const scope = scopes[name];
    const body = Buffer.from(JSON.stringify(scope.payload), 'utf8');
    const sha256 = sha256Hex(body);
    const file = scopeFileName(name, sha256);
    fs.writeFileSync(path.join(outDir, file), body);
    totalBytes += body.length;
    entries[name] = {
      file,
      bytes: body.length,
      sha256,
      sourceTime: scope.sourceTime,
      rows: scope.rows,
      coverage: scope.coverage,
      redistribution: scope.redistribution,
      description: scope.description,
    };
  }

  const unsigned: Omit<SnapshotManifest, 'integrity'> = {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    generatedAt: new Date(now).toISOString(),
    sourceTime: latest(Object.values(entries).map((entry) => entry.sourceTime)),
    expiresAt: new Date(now + ttlMs).toISOString(),
    scopes: entries,
    excluded: [
      ...SNAPSHOT_EXCLUSIONS,
      ...missingSources.map((table) => ({
        scope: `source.${table}`,
        reason: 'The source table does not exist in this database.',
      })),
    ],
  };
  const manifest: SnapshotManifest = {
    ...unsigned,
    integrity: { algorithm: 'sha256', manifest: manifestHash(unsigned) },
  };

  const temporary = `${manifestPath}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(temporary, manifestPath);

  const keep = new Set([...Object.values(entries).map((entry) => entry.file), ...previousFiles]);
  for (const file of fs.readdirSync(outDir)) {
    if (SNAPSHOT_FILE_PATTERN.test(file) && !keep.has(file)) fs.unlinkSync(path.join(outDir, file));
  }

  return { manifest, manifestPath, totalBytes, missingSources };
}
