import { Router } from 'express';
import { getDb } from '../../db/database';
import { logger } from '../../utils/logger';
import { allDbRows } from '../../utils/dbAsync';
import { setCodeService } from '../../services/setCodeService';
import {
  finishComesFirst,
  loadRecordMarks,
  mapCatalogRowsToPokemonCards,
  recordOnlyPrice,
  type RecordMark,
} from '../../services/cardDatabase';
import { marketInvalidationSeq } from '../../services/moverSummaryService';
import { DISPLAY_PRICE_SOURCE_SQL } from '../../services/topMoversQuality';
import { extractBestListingPrice, resolveHistoryPointPrice } from '../../utils/resolveListingPrice';
import { createPokemonSearchIndex } from '../../search/pokemonIndex';
import { parseSearchQuery } from '../../search/query';
import { scorePokemonEntry, toPokemonSearchEntry, type SearchHit } from '../../search/rank';
import { mergeLiveJaCatalogRows, settleWithin } from './searchRoutes';

const router = Router();

/* ─────────────────────────────────────────────────────────────────────────────
 * Browse: every filter and sort runs over the whole matching catalog, and only
 * then is a page cut. The old search returned the first 250 name matches and
 * left filtering to the client, so "over $150" or "price, high to low" silently
 * described that first page instead of the catalog.
 * ──────────────────────────────────────────────────────────────────────────── */

export const BROWSE_SORTS = [
  'price-high',
  'price-low',
  'name-asc',
  'name-desc',
  'set-asc',
  'set-desc',
  'date-new',
  'date-old',
  'rarity',
  // Closest match first: for pickers and the command palette, not offered as a page sort.
  'relevance',
] as const;
export type BrowseSort = (typeof BROWSE_SORTS)[number];

export const BROWSE_PRICE_BANDS = ['all', 'under-10', '10-50', '50-150', '150-plus'] as const;
export type BrowsePriceBand = (typeof BROWSE_PRICE_BANDS)[number];

export const BROWSE_QUICK = ['all', 'priced', 'rising', 'falling', 'below-avg'] as const;
export type BrowseQuick = (typeof BROWSE_QUICK)[number];

export const BROWSE_FINISHES = [
  'none',
  'holo',
  'reverse',
  'textured',
  'rainbow',
  'gold',
  'illustration',
] as const;
export type BrowseFinish = (typeof BROWSE_FINISHES)[number];

export interface BrowseFilters {
  set: string;
  rarity: string;
  type: string;
  finish: BrowseFinish | '';
  price: BrowsePriceBand;
  quick: BrowseQuick;
}

export const NO_BROWSE_FILTERS: BrowseFilters = {
  set: '',
  rarity: '',
  type: '',
  finish: '',
  price: 'all',
  quick: 'all',
};

/** One card of the matching universe, reduced to what filters and sorts read. */
export interface BrowseEntry {
  id: string;
  name: string;
  setName: string;
  rarity: string;
  types: string[];
  finish: BrowseFinish;
  /** Set release date as YYYY-MM-DD; null when the catalog has none. */
  releaseDate: string | null;
  /** Latest market price in cents; null when no price is on file. Never 0 for unknown. */
  priceCents: number | null;
  /** Percent change against the same feed 7 and 30 days earlier; null when not measurable. */
  change7dPct: number | null;
  change30dPct: number | null;
  /**
   * The query names exactly this print: its id, its name with its number
   * ("Umbreon 215"), or its set with its number ("sv2a 201"). These lead every sort.
   */
  exactId: boolean;
  /** Search match rank, lower is closer. */
  rank: number;
}

/**
 * Print finish from the catalog rarity and listed variant. Mirrors `finishOf` in
 * src/components/collectible/finish.ts so the Finish filter means the same thing
 * on the tile and in the query; the two share a table-driven test.
 */
export function browseFinish(rarity: string | null, variant: string | null): BrowseFinish {
  const r = (rarity ?? '').toLowerCase();
  const v = (variant ?? '').toLowerCase();
  if (/rainbow|hyper/.test(r)) return 'rainbow';
  if (/gold|\bstar\b|shining|radiant/.test(r)) return 'gold';
  if (/special illustration|illustration rare|alt|\bsp\b|manga|treasure/.test(r))
    return 'illustration';
  if (
    /secret|\bsec\b|ultra|full art|vmax|vstar|\bv\b|\bex\b|\bgx\b|amazing|\bsr\b|double rare/.test(
      r
    )
  )
    return 'textured';
  if (/reverse/.test(v) || /reverse/.test(r)) return 'reverse';
  if (/holo/.test(r) || /(^|\s)holofoil/.test(v)) return 'holo';
  return 'none';
}

const RARITY_TIERS: [RegExp, number][] = [
  [/prism/, 5],
  [/special illustration|hyper|rainbow|secret|gold|shining|\bstar\b|shiny ultra/, 6],
  [/illustration|ultra|vmax|vstar|shiny|radiant|amazing|trainer gallery|legend/, 5],
  [/double rare|\bex\b|\bgx\b|\bv\b|lv\.x|prime|break|\bace\b/, 4],
  [/holo/, 3],
  [/^uncommon$/, 1],
  [/^common$/, 0],
  [/\brare\b/, 2],
];

/** Rarity tier, higher is scarcer. null for labels that are not a rarity ("Promo", blank). */
export function rarityTier(rarity: string): number | null {
  const r = rarity.trim().toLowerCase();
  if (!r) return null;
  for (const [pattern, tier] of RARITY_TIERS) if (pattern.test(r)) return tier;
  return null;
}

/** Quotes under 50 cents move by whole percents on a one-cent tick, so they carry no trend. */
const MIN_MOVEMENT_CENTS = 50;

export function movementPct(
  latestCents: number | null,
  earlierCents: number | null
): number | null {
  if (latestCents == null || earlierCents == null) return null;
  if (latestCents < MIN_MOVEMENT_CENTS || earlierCents < MIN_MOVEMENT_CENTS) return null;
  return Math.round(((latestCents - earlierCents) / earlierCents) * 10000) / 100;
}

export function inBrowsePriceBand(priceCents: number | null, band: BrowsePriceBand): boolean {
  if (band === 'all') return true;
  if (priceCents == null) return false;
  switch (band) {
    case 'under-10':
      return priceCents < 1000;
    case '10-50':
      return priceCents >= 1000 && priceCents < 5000;
    case '50-150':
      return priceCents >= 5000 && priceCents < 15000;
    case '150-plus':
      return priceCents >= 15000;
  }
}

/** Filters that need no price, so they can narrow the universe before any price lookup. */
export function matchesCatalogFacets(entry: BrowseEntry, f: BrowseFilters): boolean {
  if (f.set && entry.setName !== f.set) return false;
  if (f.rarity && entry.rarity !== f.rarity) return false;
  if (f.type && !entry.types.includes(f.type)) return false;
  if (f.finish && entry.finish !== f.finish) return false;
  return true;
}

export function matchesPriceFilters(entry: BrowseEntry, f: BrowseFilters): boolean {
  if (!inBrowsePriceBand(entry.priceCents, f.price)) return false;
  switch (f.quick) {
    case 'all':
      return true;
    case 'priced':
      return entry.priceCents != null;
    case 'rising':
      return entry.change7dPct != null && entry.change7dPct >= 5;
    case 'falling':
      return entry.change7dPct != null && entry.change7dPct <= -5;
    case 'below-avg':
      return entry.change30dPct != null && entry.change30dPct <= -8;
  }
}

/** A page ordered by price, or any price filter, needs a price for every candidate. */
const needsEveryPrice = (f: BrowseFilters, sort: BrowseSort, limit: number): boolean =>
  f.price !== 'all' || f.quick !== 'all' || (limit > 0 && sort.startsWith('price'));

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** A missing value sorts after every known value, whichever way the sort runs. */
function missingLast<T>(a: T | null, b: T | null, known: (x: T, y: T) => number): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
  return known(a, b);
}

const text = (value: string): string | null => (value ? value : null);

function primaryOrder(a: BrowseEntry, b: BrowseEntry, sort: BrowseSort): number {
  switch (sort) {
    case 'price-high':
      return missingLast(a.priceCents, b.priceCents, (x, y) => y - x);
    case 'price-low':
      return missingLast(a.priceCents, b.priceCents, (x, y) => x - y);
    case 'name-asc':
      return missingLast(text(a.name), text(b.name), (x, y) => collator.compare(x, y));
    case 'name-desc':
      return missingLast(text(a.name), text(b.name), (x, y) => collator.compare(y, x));
    case 'set-asc':
      return missingLast(text(a.setName), text(b.setName), (x, y) => collator.compare(x, y));
    case 'set-desc':
      return missingLast(text(a.setName), text(b.setName), (x, y) => collator.compare(y, x));
    case 'date-new':
      return missingLast(a.releaseDate, b.releaseDate, (x, y) => (x < y ? 1 : x > y ? -1 : 0));
    case 'date-old':
      return missingLast(a.releaseDate, b.releaseDate, (x, y) => (x < y ? -1 : x > y ? 1 : 0));
    case 'rarity':
      return missingLast(rarityTier(a.rarity), rarityTier(b.rarity), (x, y) => y - x);
    case 'relevance':
      return 0;
  }
}

/**
 * Total order for a sort: exact id matches first, then the chosen key with unknowns
 * last, then ties broken the same way on every page (closest match, newest set,
 * name, id) so a page boundary never repeats or drops a card. Ties never read the
 * price, which lets a price-free sort page before prices are looked up.
 */
export function compareBrowseEntries(a: BrowseEntry, b: BrowseEntry, sort: BrowseSort): number {
  if (a.exactId !== b.exactId) return a.exactId ? -1 : 1;
  return (
    primaryOrder(a, b, sort) ||
    a.rank - b.rank ||
    missingLast(a.releaseDate, b.releaseDate, (x, y) => (x < y ? 1 : x > y ? -1 : 0)) ||
    collator.compare(a.name, b.name) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export interface BrowseFacetOption {
  value: string;
  count: number;
}

export interface BrowseFacets {
  sets: BrowseFacetOption[];
  rarities: BrowseFacetOption[];
  types: BrowseFacetOption[];
  finishes: BrowseFacetOption[];
}

function tally(values: string[]): BrowseFacetOption[] {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || collator.compare(a.value, b.value));
}

/** Facet counts over the whole search universe, before any facet is applied. */
export function browseFacets(entries: BrowseEntry[]): BrowseFacets {
  return {
    sets: tally(entries.map((e) => e.setName)),
    rarities: tally(entries.map((e) => e.rarity)),
    types: tally(entries.flatMap((e) => e.types)),
    finishes: tally(entries.map((e) => e.finish)),
  };
}

/* ───────────── universe and prices from the local catalog ───────────── */

type BrowseLanguage = 'en' | 'ja';

interface CatalogRow {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  setReleaseDate: string | null;
  cardNumber: string | null;
  rarity: string | null;
  types: string | null;
  artist: string | null;
  imageSmall: string | null;
  imageLarge: string | null;
  tcgplayerProductId: string | null;
  tcgplayerPrices: string | null;
  language: string;
  matchName: string | null;
}

interface UniverseCard {
  row: CatalogRow;
  /** Price from the catalog's own listing snapshot, used when no price history exists. */
  listingCents: number | null;
  entry: BrowseEntry;
}

interface Universe {
  cards: UniverseCard[];
  facets: BrowseFacets;
  /**
   * WHERE clause that selects this universe from catalog_cards, for bulk price
   * lookups; null for a search, whose cards are looked up by id.
   */
  scope: { where: string; params: unknown[] } | null;
}

interface Quote {
  priceCents: number;
  change7dPct: number | null;
  change30dPct: number | null;
  asOf: string;
  source: string;
  latestPrice: number | null;
  latestLowPrice: number | null;
  latestHighPrice: number | null;
  /** Variant key of the mapping these figures were read from. */
  variantKey: string | null;
}

interface QuoteRow {
  cardId: string;
  variantKey: string | null;
  priceDate: string;
  priceSource: string;
  latestPrice: number | null;
  latestLowPrice: number | null;
  latestHighPrice: number | null;
  price7d: number | null;
  price30d: number | null;
}

const toCents = (dollars: number | null | undefined): number | null =>
  dollars != null && Number.isFinite(dollars) && dollars > 0 ? Math.round(dollars * 100) : null;

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function daysBetween(fromDay: string, toDay: string): number {
  return Math.round(
    (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 864e5
  );
}

/** A trend "this week" needs a quote from this week; older quotes report no movement. */
const MOVEMENT_FRESH_DAYS = 7;

function parseTypes(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

/** No query: every card of the language. */
const DEFAULT_RANK = 6;

function toUniverseCard(row: CatalogRow, exactId: boolean, rank = DEFAULT_RANK): UniverseCard {
  let listing: { price: number; variantKey?: string | null } = { price: 0 };
  let listingPrice: number | null = null;
  if (row.tcgplayerPrices) {
    try {
      const prices = JSON.parse(row.tcgplayerPrices);
      // The finish facet keeps reading the listing's leading variant (a shared,
      // table-tested rule). The price is the record's own default-finish figure,
      // the one a result shows when no quote is on file, so sorting and price
      // bands order cards by the number on screen rather than the dearest finish.
      listing = extractBestListingPrice(prices);
      listingPrice = recordOnlyPrice(prices, []).price;
    } catch {
      listing = { price: 0 };
    }
  }
  const release = (row.setReleaseDate ?? '').trim().replace(/\//g, '-');
  return {
    row,
    listingCents: toCents(listingPrice),
    entry: {
      id: row.cardId,
      name: row.cardName ?? '',
      setName: row.setName ?? '',
      rarity: row.rarity ?? '',
      types: parseTypes(row.types),
      finish: browseFinish(row.rarity, listing.variantKey ?? null),
      releaseDate: /^\d{4}-\d{2}-\d{2}/.test(release) ? release.slice(0, 10) : null,
      priceCents: null,
      change7dPct: null,
      change30dPct: null,
      exactId,
      rank,
    },
  };
}

const CATALOG_COLUMNS = `cc.cardId, cc.cardName, cc.setId, cc.setName, cc.setReleaseDate,
  cc.cardNumber, cc.rarity, cc.types, cc.artist, cc.imageSmall, cc.imageLarge,
  cc.tcgplayerProductId, cc.tcgplayerPrices, COALESCE(cc.language, 'en') AS language,
  COALESCE(cc.matchName, cc.cardName) AS matchName`;

/** Every card of one catalog language: the universe of an empty query. */
function languageScope(lang: BrowseLanguage): { where: string; params: unknown[] } {
  return { where: `COALESCE(cc.language, 'en') = ?`, params: [lang === 'ja' ? 'ja' : 'en'] };
}

/** A search hit's rank for `BrowseEntry.rank`: lower is closer, like the old SQL ranks. */
const hitRank = (hit: SearchHit): number => Math.max(0, 2000 - hit.score);

const ID_CHUNK = 400;

async function catalogRowsByIds(ids: string[]): Promise<CatalogRow[]> {
  const rows: CatalogRow[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    rows.push(
      ...(await allDbRows<CatalogRow>(
        getDb(),
        `SELECT ${CATALOG_COLUMNS} FROM catalog_cards cc
         WHERE cc.cardId IN (${chunk.map(() => '?').join(', ')})`,
        chunk
      ))
    );
  }
  return rows;
}

const earlierPriceSql = (fromDays: number, toDays: number): string => `(
  SELECT COALESCE(p.marketPrice, p.price) FROM canonical_price_history p
  WHERE p.uniqueIdentifier = cm.uniqueIdentifier
    AND p.date <= date(c.date, '-${fromDays} day') AND p.date >= date(c.date, '-${toDays} day')
    AND p.source = c.source AND COALESCE(p.marketPrice, p.price, 0) > 0
  ORDER BY p.date DESC LIMIT 1)`;

/**
 * Latest canonical quote per price mapping, with the same feed's quote 7 and 30 days
 * earlier. Both ends of a change come from one feed: comparing today's quote from one
 * source with last month's from another reports the gap between feeds as a move.
 */
const quoteSql = (cardFilter: string): string => `
  SELECT cm.cardId AS cardId, cm.variantKey AS variantKey,
         c.date AS priceDate, c.source AS priceSource,
         COALESCE(c.marketPrice, c.price) AS latestPrice,
         c.lowPrice AS latestLowPrice, c.highPrice AS latestHighPrice,
         ${earlierPriceSql(7, 14)} AS price7d,
         ${earlierPriceSql(30, 45)} AS price30d
  FROM card_mappings cm
  JOIN canonical_price_history c ON c.uniqueIdentifier = cm.uniqueIdentifier
   AND c.date = (
     SELECT c2.date FROM canonical_price_history c2
     WHERE c2.uniqueIdentifier = cm.uniqueIdentifier
       AND c2.source IN (${DISPLAY_PRICE_SOURCE_SQL})
       AND COALESCE(c2.marketPrice, c2.price, 0) > 0
     ORDER BY c2.date DESC LIMIT 1)
  WHERE ${cardFilter}`;

const UNIVERSE_TTL_MS = 2 * 60 * 1000;
const UNIVERSE_CACHE_MAX = 16;
const QUOTE_TTL_MS = 10 * 60 * 1000;
const QUOTE_CACHE_MAX = 120_000;
const QUOTE_CHUNK = 400;
/**
 * How long a resolved page mark is reused. Marks are also dropped on a new UTC
 * day and whenever an import reports changed price rows (marketInvalidationSeq),
 * so a list never trails the detail page by more than this.
 */
const MARK_TTL_MS = 60 * 1000;
const MARK_CACHE_MAX = 20_000;
/** Past this many unpriced cards one scoped query beats dozens of id lists. */
const QUOTE_SCOPE_THRESHOLD = 2000;
/** How long a Japanese search waits on the live TCGdex lookup before answering locally. */
const LIVE_JA_BUDGET_MS = 3500;

export interface BrowseRequest {
  query: string;
  language: BrowseLanguage;
  filters: BrowseFilters;
  sort: BrowseSort;
  offset: number;
  limit: number;
}

export interface BrowseResult {
  data: unknown[];
  /** Cards matching the search and every filter, across the whole catalog. */
  total: number;
  /** Cards matching the search before filters. */
  universe: number;
  offset: number;
  limit: number;
  facets: BrowseFacets;
  language: BrowseLanguage;
}

/**
 * Catalog browser with its own caches. `now` is injected so the freshness rules
 * (cache lifetimes, "this week") are testable without waiting.
 */
export function createCatalogBrowser(deps: { now: () => number }) {
  const universes = new Map<string, { at: number; value: Promise<Universe> }>();
  const quotes = new Map<string, { at: number; quote: Quote | null }>();
  const searchIndex = createPokemonSearchIndex({ now: deps.now });
  const markCache = new Map<string, { at: number; stamp: string; mark: RecordMark | null }>();

  async function loadUniverse(query: string, lang: BrowseLanguage): Promise<Universe> {
    const trimmed = query.trim();
    if (!trimmed) {
      const scope = languageScope(lang);
      const rows = await allDbRows<CatalogRow>(
        getDb(),
        `SELECT ${CATALOG_COLUMNS} FROM catalog_cards cc WHERE ${scope.where}`,
        scope.params
      );
      const cards = rows.map((row) => toUniverseCard(row, false));
      return { cards, facets: browseFacets(cards.map((c) => c.entry)), scope };
    }

    const parsed = parseSearchQuery(trimmed);
    const hits = await searchIndex.search(parsed, lang);
    const byId = new Map(hits.map((hit) => [hit.id, hit]));
    let rows = await catalogRowsByIds(hits.map((hit) => hit.id));
    const exactId = hits.some((hit) => hit.score >= 1000);

    // Japanese sets that are not synced yet only exist upstream. Give the live lookup a
    // short budget; whatever it finds later is written to the catalog for the next search.
    if (lang === 'ja' && !exactId && trimmed.length >= 2) {
      const merged = await settleWithin(
        mergeLiveJaCatalogRows(trimmed, rows.length + 500, rows),
        LIVE_JA_BUDGET_MS
      );
      if (merged.status === 'fulfilled') rows = merged.value as CatalogRow[];
    }

    const cards = rows.map((row) => {
      // Upstream-only rows are scored like indexed ones; the live search already matched them.
      const hit = byId.get(row.cardId) ??
        scorePokemonEntry(parsed, toPokemonSearchEntry(row)) ?? {
          id: row.cardId,
          score: 1,
          identity: false,
        };
      return toUniverseCard(row, hit.identity, hitRank(hit));
    });
    return { cards, facets: browseFacets(cards.map((c) => c.entry)), scope: null };
  }

  function universeFor(query: string, lang: BrowseLanguage): Promise<Universe> {
    const key = `${lang}|${query.trim().toLowerCase()}`;
    const now = deps.now();
    const hit = universes.get(key);
    if (hit && now - hit.at < UNIVERSE_TTL_MS) return hit.value;
    const value = loadUniverse(query, lang);
    universes.set(key, { at: now, value });
    value.catch(() => universes.delete(key));
    while (universes.size > UNIVERSE_CACHE_MAX) {
      universes.delete(universes.keys().next().value as string);
    }
    return value;
  }

  function storeQuotes(rows: QuoteRow[], requestedIds: string[]): void {
    const now = deps.now();
    const today = isoDay(now);
    const best = new Map<string, Quote>();
    for (const row of rows) {
      const priceCents = toCents(
        resolveHistoryPointPrice({
          marketPrice: row.latestPrice,
          lowPrice: row.latestLowPrice,
          highPrice: row.latestHighPrice,
        })
      );
      if (priceCents == null) continue;
      const current = best.get(row.cardId);
      // A card with several price mappings shows its default finish, in the fixed
      // order /api/quotes uses, never whichever print is dearest today. Two
      // mappings of one finish keep the newer quote.
      if (
        current &&
        !finishComesFirst(row.variantKey, current.variantKey) &&
        (finishComesFirst(current.variantKey, row.variantKey) || row.priceDate <= current.asOf)
      )
        continue;
      const fresh = daysBetween(row.priceDate, today) <= MOVEMENT_FRESH_DAYS;
      // Both ends of a change are the feed's own market figure, not the display price.
      const marketCents = toCents(row.latestPrice);
      best.set(row.cardId, {
        priceCents,
        change7dPct: fresh ? movementPct(marketCents, toCents(row.price7d)) : null,
        change30dPct: fresh ? movementPct(marketCents, toCents(row.price30d)) : null,
        asOf: row.priceDate,
        source: row.priceSource,
        latestPrice: row.latestPrice,
        latestLowPrice: row.latestLowPrice,
        latestHighPrice: row.latestHighPrice,
        variantKey: row.variantKey,
      });
    }
    if (quotes.size + best.size + requestedIds.length > QUOTE_CACHE_MAX) quotes.clear();
    for (const [id, quote] of best) quotes.set(id, { at: now, quote });
    for (const id of requestedIds) if (!best.has(id)) quotes.set(id, { at: now, quote: null });
  }

  async function ensureQuotes(ids: string[], scope: Universe['scope'] | null): Promise<void> {
    const now = deps.now();
    const missing = ids.filter((id) => {
      const hit = quotes.get(id);
      return !hit || now - hit.at >= QUOTE_TTL_MS;
    });
    if (missing.length === 0) return;
    try {
      if (scope && missing.length > QUOTE_SCOPE_THRESHOLD) {
        const rows = await allDbRows<QuoteRow>(
          getDb(),
          quoteSql(`cm.cardId IN (SELECT cc.cardId FROM catalog_cards cc WHERE ${scope.where})`),
          scope.params
        );
        storeQuotes(rows, missing);
        return;
      }
      for (let i = 0; i < missing.length; i += QUOTE_CHUNK) {
        const chunk = missing.slice(i, i + QUOTE_CHUNK);
        const rows = await allDbRows<QuoteRow>(
          getDb(),
          quoteSql(`cm.cardId IN (${chunk.map(() => '?').join(', ')})`),
          chunk
        );
        storeQuotes(rows, chunk);
      }
    } catch (err) {
      // No price history table (a fresh database): cards keep their catalog listing price.
      logger.warn('Browse price lookup failed; using catalog listing prices', {
        error: (err as Error).message,
      });
      storeQuotes([], missing);
    }
  }

  function priced(card: UniverseCard): BrowseEntry {
    const quote = quotes.get(card.entry.id)?.quote ?? null;
    return {
      ...card.entry,
      priceCents: quote?.priceCents ?? card.listingCents,
      change7dPct: quote?.change7dPct ?? null,
      change30dPct: quote?.change30dPct ?? null,
    };
  }

  function toPayload(
    card: UniverseCard,
    entry: BrowseEntry,
    mark: RecordMark | undefined,
    searched: boolean
  ): unknown {
    const quote = quotes.get(entry.id)?.quote ?? null;
    const [mapped] = mapCatalogRowsToPokemonCards([
      {
        ...card.row,
        latestPrice: quote?.latestPrice ?? null,
        latestLowPrice: quote?.latestLowPrice ?? null,
        latestHighPrice: quote?.latestHighPrice ?? null,
        latestVariantKey: quote?.variantKey ?? null,
        // The /api/quotes mark for the card's default finish. With it the record
        // shows the same cents as the detail page; without it the mapper prices
        // the default finish from the figures above.
        marketMark: mark ?? null,
      },
    ]);
    return {
      ...mapped,
      // A page of results never shows 0 for "no price".
      marketPrice: mark || entry.priceCents != null ? mapped.marketPrice : undefined,
      browseMove: {
        change7dPct: entry.change7dPct,
        change30dPct: entry.change30dPct,
        asOf: quote?.asOf ?? null,
        source: quote?.source ?? null,
      },
      // How a searched card matched: `exact` prints lead every sort.
      ...(searched ? { searchMatch: { exact: entry.exactId, score: 2000 - entry.rank } } : {}),
    };
  }

  /**
   * The /api/quotes marks for a page. Resolving a mark costs several reads per
   * card, so a mark resolved for an earlier page is reused for a minute within the
   * same market day and import generation; only the rest of the page is resolved.
   */
  async function pageMarks(ids: string[]): Promise<Map<string, RecordMark>> {
    const now = deps.now();
    const stamp = `${isoDay(now)}|${marketInvalidationSeq()}`;
    const found = new Map<string, RecordMark>();
    const missing: string[] = [];
    for (const id of ids) {
      const hit = markCache.get(id);
      if (hit && hit.stamp === stamp && now - hit.at < MARK_TTL_MS) {
        if (hit.mark) found.set(id, hit.mark);
      } else missing.push(id);
    }
    if (missing.length === 0) return found;
    const loaded = await loadRecordMarks(missing, { now: () => new Date(deps.now()) });
    if (markCache.size + missing.length > MARK_CACHE_MAX) markCache.clear();
    for (const id of missing) {
      const mark = loaded.get(id) ?? null;
      markCache.set(id, { at: now, stamp, mark });
      if (mark) found.set(id, mark);
    }
    return found;
  }

  async function browse(request: BrowseRequest): Promise<BrowseResult> {
    const { filters, sort, offset, limit } = request;
    const universe = await universeFor(request.query, request.language);
    const candidates = universe.cards.filter((c) => matchesCatalogFacets(c.entry, filters));

    let total: number;
    let page: { card: UniverseCard; entry: BrowseEntry }[];
    if (needsEveryPrice(filters, sort, limit)) {
      await ensureQuotes(
        candidates.map((c) => c.entry.id),
        universe.scope
      );
      const matching = candidates
        .map((card) => ({ card, entry: priced(card) }))
        .filter(({ entry }) => matchesPriceFilters(entry, filters))
        .sort((a, b) => compareBrowseEntries(a.entry, b.entry, sort));
      total = matching.length;
      page = matching.slice(offset, offset + limit);
    } else {
      // The order does not read prices, so only the page being shown needs them.
      const ordered = [...candidates].sort((a, b) => compareBrowseEntries(a.entry, b.entry, sort));
      total = ordered.length;
      const slice = ordered.slice(offset, offset + limit);
      await ensureQuotes(
        slice.map((c) => c.entry.id),
        null
      );
      page = slice.map((card) => ({ card, entry: priced(card) }));
    }

    // The page shows each card at the mark /api/quotes resolves for it, with the
    // quote's traceRef in `marketQuote`. Sorting and price bands above read the
    // browser's cached figure: the newest canonical row of the default finish, or
    // the record's own default-finish listing figure when there is no history (the
    // figure a result shows without a mark). Resolving marks for every match would
    // cost several reads per card, so the order can still differ from the shown
    // price when the resolver skips a carried-forward copy or a quarantined mapping.
    const marks = await pageMarks(page.map(({ entry }) => entry.id)).catch((err) => {
      logger.warn('Browse quote marks unavailable; showing catalog quotes', {
        error: (err as Error).message,
      });
      return new Map<string, RecordMark>();
    });

    return {
      data: page.map(({ card, entry }) =>
        toPayload(card, entry, marks.get(entry.id), request.query.trim() !== '')
      ),
      total,
      universe: universe.cards.length,
      offset,
      limit,
      facets: universe.facets,
      language: request.language,
    };
  }

  return { browse };
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;

const str = (value: unknown, max = 160): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

const int = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};

export const BROWSE_PAGE_DEFAULT = 60;
/** A restored session asks for everything it had on screen in one request. */
export const BROWSE_PAGE_MAX = 600;
// limit=0 asks for totals and facet counts only (the filter panel before any search).

/** Unknown values fall back to the defaults instead of being trusted or failing the page. */
export function parseBrowseRequest(query: Record<string, unknown>): BrowseRequest {
  const finish = oneOf(query.finish, BROWSE_FINISHES, 'none');
  return {
    query: str(query.query, 120),
    language: query.language === 'ja' ? 'ja' : 'en',
    filters: {
      set: str(query.set),
      rarity: str(query.rarity),
      type: str(query.type),
      finish: typeof query.finish === 'string' && query.finish === finish ? finish : '',
      price: oneOf(query.price, BROWSE_PRICE_BANDS, 'all'),
      quick: oneOf(query.quick, BROWSE_QUICK, 'all'),
    },
    sort: oneOf(query.sort, BROWSE_SORTS, 'price-high'),
    offset: int(query.offset, 0, 0, 1_000_000),
    limit: int(query.limit, BROWSE_PAGE_DEFAULT, 0, BROWSE_PAGE_MAX),
  };
}

const catalogBrowser = createCatalogBrowser({ now: () => Date.now() });

/**
 * Browse the Pokémon catalog: search, filter and sort across every matching card,
 * then return one page with the full-universe total and facet counts.
 */
router.get('/browse', async (req, res) => {
  try {
    const result = await catalogBrowser.browse(parseBrowseRequest(req.query));
    res.json({ ...result, source: 'catalog_database' });
  } catch (error) {
    logger.error('Error browsing catalog:', error);
    res.status(500).json({ error: 'Internal server error', message: (error as Error).message });
  }
});

/**
 * Get all unique sets from local database, enriched with era, series, and logos
 */
router.get('/sets', async (_req, res) => {
  try {
    const { getEnrichedSets } = await import('../../services/setListService');
    const sets = await getEnrichedSets();

    res.json({
      data: sets,
      count: sets.length,
      source: 'catalog_sync_enriched',
    });
  } catch (error) {
    logger.error('Error fetching sets:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

/**
 * Get card statistics
 */
router.get('/stats', async (_req, res) => {
  try {
    const db = getDb();

    const sql = `
      SELECT 
        COUNT(DISTINCT cardName) as totalCards,
        COUNT(DISTINCT setId) as totalSets,
        COUNT(*) as totalEntries
      FROM card_mappings
    `;

    db.get(sql, [], (err, row: any) => {
      if (err) {
        logger.error('Error fetching stats:', err);
        return res.status(500).json({
          error: 'Database error',
          message: err.message,
        });
      }

      res.json({
        totalCards: row.totalCards || 0,
        totalSets: row.totalSets || 0,
        totalEntries: row.totalEntries || 0,
        source: 'local_database',
      });
    });
  } catch (error) {
    logger.error('Error fetching stats:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

/**
 * Refresh Pokemon TCG set mappings from API
 * This endpoint manually triggers a refresh of the set mappings cache
 */
router.post('/refresh-set-mappings', async (_req, res) => {
  try {
    logger.info('🔄 Manual refresh of Pokemon TCG set mappings requested');

    const mappings = await setCodeService.refreshSetMappings();

    res.json({
      success: true,
      message: `Refreshed ${mappings.size} set mappings`,
      mappingsCount: mappings.size,
      source: 'pokemon_tcg_api',
    });
  } catch (error) {
    logger.error('❌ Failed to refresh set mappings:', error);
    res.status(500).json({
      error: 'Failed to refresh set mappings',
      message: (error as Error).message,
    });
  }
});

/**
 * Get set mapping statistics
 */
router.get('/set-mappings/stats', async (_req, res) => {
  try {
    const stats = await setCodeService.getSetMappingStats();

    res.json({
      totalMappingsInDb: stats.databaseMappings,
      cachedMappings: stats.cachedMappings,
      lastRefreshed: stats.lastRefreshed ? new Date(stats.lastRefreshed).toISOString() : null,
      cacheAge: stats.lastRefreshed ? Date.now() - stats.lastRefreshed : null,
      cacheTtl: stats.cacheTtl,
    });
  } catch (error) {
    logger.error('Error fetching set mapping stats:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

export default router;
