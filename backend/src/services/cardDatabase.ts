// Database query utilities for cards
import { pricing } from '@tcgtracker/shared';
import { getDb } from '../db/database';
import { buildDeterministicImageUrls, getImageColumnSelectFragment } from './cardImageUtils';
import { isCoherentMarketPrice, resolveHistoryPointPrice } from '../utils/resolveListingPrice';
import { DISPLAY_PRICE_SOURCE_SQL, sqlSourceRankCase } from './topMoversQuality';
import { INCONSISTENT_QUOTE_SQL } from './canonicalPriceService';
import { compactSearchText, compactSqlExpr, searchTokens } from '../utils/searchText';
import { orderFinishes } from '../pricing/observationStore';
import { defaultCutoff, getCardQuotes, summarize, type QuoteClock } from '../pricing/quoteService';
import { logger } from '../utils/logger';

/* ─────────────────────────────────────────────────────────────────────────────
 * The price on a card record.
 *
 * A record's `marketPrice` is the market mark of its default finish, resolved
 * by the same service that answers `/api/quotes` (purpose `market_mark`, no
 * finish named), and `preferredVariant` is that default finish. A list and the
 * detail page therefore show the same cents for the same print, finish,
 * condition and day. Nothing here chooses a finish, a mapping row or a feed by
 * price, and a card with no usable mark has no `marketPrice`: never 0.
 * ──────────────────────────────────────────────────────────────────────────── */

/** The `/api/quotes` market mark of a card's default finish, in the form a card record carries. */
export interface RecordMark {
  /** Dollars. `null` when the resolver found no usable mark: unknown, never 0. */
  price: number | null;
  /** Variant key of the default finish, the finish `price` describes. `null` when the card names none. */
  variantKey: string | null;
  kind: pricing.ObservationKind | null;
  feed: string | null;
  freshness: pricing.FreshnessState | null;
  /** Market day the figure was really read. */
  observedDay: string | null;
  /** The quote's reference: the same value `/api/quotes` returns for this card today. */
  traceRef: string;
}

/** Optional price fields a caller may attach to a catalog or mapping row before it is mapped. */
export interface RowPriceHints {
  /** The loaded mark. When present it is the record's price and nothing else on the row is consulted. */
  marketMark?: RecordMark | null;
  /** Variant key of the mapping `latestPrice` was read from, when the caller knows it. */
  latestVariantKey?: string | null;
  /** Identifier of that mapping. Its last segment names the finish when no variant key is given. */
  latestIdentifier?: string | null;
}

type ListingFields = {
  market?: number | null;
  mid?: number | null;
  low?: number | null;
  high?: number | null;
};

const SYSTEM_CLOCK: QuoteClock = { now: () => new Date() };
/** Cards per quote-service call, the same bound `/api/quotes/batch` applies. */
const MARK_BATCH = 100;

const isChannelKey = (variantKey: string): boolean =>
  variantKey
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .startsWith('cardmarket');

const sameFinish = (a: string, b: string): boolean => {
  const pa = pricing.parseVariantKey(a);
  const pb = pricing.parseVariantKey(b);
  return pa.edition === pb.edition && pa.finish === pb.finish;
};

/**
 * The default finish among some variant keys, by the fixed order the quote
 * service uses (unlimited before first edition; holofoil, normal, reverse).
 * A marketplace channel label is reported as the finish it stands for.
 */
export function defaultVariantKey(variantKeys: readonly string[]): string | null {
  const first = orderFinishes(variantKeys)[0];
  if (!first) return null;
  return isChannelKey(first.variantKey) ? first.finish : first.variantKey;
}

/**
 * Does finish `a` come before finish `b` in that fixed order? False when both
 * name the same finish. A missing key is read as Normal.
 */
export function finishComesFirst(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const first = a && a.trim() !== '' ? a : 'normal';
  const second = b && b.trim() !== '' ? b : 'normal';
  if (sameFinish(first, second)) return false;
  return sameFinish(orderFinishes([first, second])[0].variantKey, first);
}

/**
 * Market marks for Pokémon catalog cards, by card id: for each card exactly
 * what `GET /api/quotes/card/:id` answers today when no finish is named. Cards
 * the price store does not know are absent.
 */
export async function loadRecordMarks(
  cardIds: readonly string[],
  clock: QuoteClock = SYSTEM_CLOCK
): Promise<Map<string, RecordMark>> {
  const ids = Array.from(new Set(cardIds.filter((id) => typeof id === 'string' && id !== '')));
  const marks = new Map<string, RecordMark>();
  // One cutoff for the whole list, so a long list cannot straddle two market days.
  const cutoff = defaultCutoff(clock);
  for (let start = 0; start < ids.length; start += MARK_BATCH) {
    const batch = ids.slice(start, start + MARK_BATCH);
    const results = await getCardQuotes(
      batch.map((cardId) => ({ game: 'pokemon', cardId, purpose: 'market_mark' })),
      clock,
      cutoff
    );
    results.forEach((result, index) => {
      if (!result) return;
      const summary = summarize(result);
      marks.set(batch[index], {
        price: summary.price,
        variantKey: defaultVariantKey(result.finishes.map((finish) => finish.variantKey)),
        kind: summary.kind,
        feed: summary.feed,
        freshness: summary.freshness,
        observedDay: summary.observedDay,
        traceRef: summary.traceRef,
      });
    });
  }
  return marks;
}

/**
 * Loads the marks for a list of rows and attaches each as `marketMark`. When
 * the price store cannot be read the rows are returned unmarked and the mapper
 * falls back to what each record itself quotes.
 */
async function attachRecordMarks<T extends { cardId?: string | null }>(
  rows: T[],
  clock?: QuoteClock
): Promise<T[]> {
  const ids = rows.map((row) => row.cardId).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return rows;
  try {
    const marks = await loadRecordMarks(ids, clock);
    for (const row of rows) {
      const mark = row.cardId ? marks.get(row.cardId) : undefined;
      if (mark) (row as T & RowPriceHints).marketMark = mark;
    }
  } catch (error) {
    logger.warn('Quote marks unavailable; card records use their own catalog prices', {
      error: (error as Error).message,
    });
  }
  return rows;
}

function parseListingPrices(raw: unknown): Record<string, ListingFields> | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A figure read from one mapping's price series. */
interface SeriesFigure {
  price: number;
  /** `null` when nothing says which finish the figure describes. */
  variantKey: string | null;
  identifier: string;
}

function seriesFigureOf(
  row: {
    latestPrice?: number | null;
    latestLowPrice?: number | null;
    latestHighPrice?: number | null;
  },
  variantKey: unknown,
  identifier: unknown
): SeriesFigure | null {
  const price = resolveHistoryPointPrice({
    marketPrice: row.latestPrice,
    lowPrice: row.latestLowPrice,
    highPrice: row.latestHighPrice,
  });
  if (!(price > 0)) return null;
  const id = typeof identifier === 'string' ? identifier : '';
  const named =
    typeof variantKey === 'string' && variantKey.trim() !== ''
      ? variantKey
      : id.includes('|')
        ? pricing.legacyRowVariantKey({ uniqueIdentifier: id })
        : null;
  return { price, variantKey: named, identifier: id };
}

/**
 * The record's price from the record alone, for rows that carry no loaded
 * mark (a fresh database, a live row not yet in the catalog, a price store
 * that could not be read). The default finish comes from the fixed order, and
 * only a figure known to describe that finish may price it: its own series,
 * else the coherent market on its catalog listing. An asking price is never
 * promoted, and a figure of unknown finish is used only when the record names
 * at most one finish, so it cannot belong to another one.
 */
export function recordOnlyPrice(
  catalogPrices: Record<string, ListingFields> | undefined,
  figures: readonly SeriesFigure[]
): { price: number | null; variantKey: string | null } {
  const listed = Object.keys(catalogPrices ?? {});
  const named = figures.filter((figure) => figure.variantKey != null);
  const variantKey = defaultVariantKey([
    ...listed,
    ...named.map((figure) => figure.variantKey as string),
  ]);
  if (variantKey == null) {
    return { price: figures.length === 1 ? figures[0].price : null, variantKey: null };
  }
  const own = named
    .filter((figure) => sameFinish(figure.variantKey as string, variantKey))
    .sort((a, b) => (a.identifier < b.identifier ? -1 : a.identifier > b.identifier ? 1 : 0));
  if (own.length > 0) return { price: own[0].price, variantKey };
  const listingKey = listed.find((key) => sameFinish(key, variantKey));
  const fields = listingKey && catalogPrices ? catalogPrices[listingKey] : undefined;
  if (fields && isCoherentMarketPrice(fields.market, fields.low, fields.mid, fields.high)) {
    return { price: fields.market as number, variantKey };
  }
  const finishCount = orderFinishes([
    ...listed,
    ...named.map((figure) => figure.variantKey as string),
  ]).length;
  if (finishCount === 1 && figures.length === 1 && named.length === 0) {
    return { price: figures[0].price, variantKey };
  }
  return { price: null, variantKey };
}

/** The price fields of a card record: from the loaded mark when there is one, else from the record alone. */
function recordPriceFields(
  mark: RecordMark | null | undefined,
  catalogPrices: Record<string, ListingFields> | undefined,
  figures: readonly SeriesFigure[]
): { marketPrice?: number; preferredVariant?: string; marketQuote?: RecordMark } {
  if (mark) {
    return {
      marketPrice: mark.price != null && mark.price > 0 ? mark.price : undefined,
      preferredVariant: mark.variantKey ?? undefined,
      marketQuote: mark,
    };
  }
  const own = recordOnlyPrice(catalogPrices, figures);
  return {
    marketPrice: own.price != null && own.price > 0 ? own.price : undefined,
    preferredVariant: own.variantKey ?? undefined,
  };
}

/**
 * Stamps a loaded mark onto a card record built elsewhere (a live API card),
 * so it carries the same default-finish price as a catalog record.
 */
export function applyRecordMark<T extends object>(
  card: T,
  mark: RecordMark
): T & { marketPrice?: number; preferredVariant?: string; marketQuote: RecordMark } {
  const fields = recordPriceFields(mark, undefined, []);
  return {
    ...card,
    marketPrice: fields.marketPrice,
    ...(fields.preferredVariant ? { preferredVariant: fields.preferredVariant } : {}),
    marketQuote: mark,
  };
}

/** Sealed / non-single SKUs that pollute name search when Pokemon API is down. */
const NON_SINGLE_CARD_PATTERN =
  /\b(elite trainer box|etb|tin|blister|collection|booster|code card|premium collection|special collection|deck|box set|bundle|case)\b/i;

/**
 * Pull a printable card number out of TCGCSV-style names like
 * "Jolteon (H12)", "Jolteon (4)", "Jolteon - 169 (Cosmos Holo)".
 */
export const extractCardNumberFromName = (cardName?: string | null): string | null => {
  if (!cardName) return null;

  const dashMatch = cardName.match(/\s-\s(\d{1,4}[a-zA-Z]?)\b/);
  if (dashMatch?.[1]) return dashMatch[1];

  const parenMatch = cardName.match(/\(([A-Za-z]?\d{1,4}[A-Za-z]?|[A-Z]{1,3}\d{1,4})\)\s*$/);
  if (
    parenMatch?.[1] &&
    !/^(delta species|team plasma|master ball pattern|poke ball pattern|cosmos holo)$/i.test(
      parenMatch[1]
    )
  ) {
    return parenMatch[1];
  }

  return null;
};

export const looksLikeNonSingleCard = (cardName?: string | null): boolean => {
  if (!cardName) return false;
  return NON_SINGLE_CARD_PATTERN.test(cardName);
};

export const getCatalogCardsForQuery = async (
  query: string,
  setId?: string,
  limit: number = 250,
  language: string = 'en',
  options?: { clock?: QuoteClock }
) => {
  const db = getDb();
  const trimmed = query.trim();
  const lang = (language || 'en').toLowerCase();
  const langClause =
    lang === 'all' ? '' : `AND COALESCE(cc.language, 'en') = '${lang === 'ja' ? 'ja' : 'en'}'`;

  // Fast path: exact catalog id lookups (base1-4, bw6-90, …) skip the heavy price join.
  // Requires a digit so hyphenated names ("Ho-Oh", "Porygon-Z") still reach the name search.
  const looksLikeCardId =
    /^[a-z0-9][a-z0-9_-]{1,40}$/i.test(trimmed) && trimmed.includes('-') && /\d/.test(trimmed);
  if (looksLikeCardId && !setId) {
    const exact = await new Promise<any[]>((resolve, reject) => {
      db.all(
        `SELECT
           cc.cardId, cc.cardName, cc.setId, cc.setName, cc.setReleaseDate,
           cc.cardNumber, cc.rarity, cc.types, cc.artist,
           cc.imageSmall, cc.imageLarge, cc.tcgplayerProductId, cc.tcgplayerPrices,
           COALESCE(cc.language, 'en') AS language,
           COALESCE(cc.matchName, cc.cardName) AS matchName,
           NULL as latestPrice, NULL as latestLowPrice, NULL as latestHighPrice
         FROM catalog_cards cc
         WHERE cc.cardId = ?
         LIMIT 1`,
        [trimmed],
        (err, rows) => {
          if (err) reject(err);
          else resolve((rows as any[]) || []);
        }
      );
    });
    if (exact.length > 0) return attachRecordMarks(exact, options?.clock);
    // Exact id miss (tcgcsv-197651, etc.): do NOT fall through to LIKE '%id%'
    // plus a full price_history scan — that locks SQLite and 500s /auth/me.
    return [];
  }

  const compact = compactSearchText(trimmed);
  const tokens = searchTokens(trimmed);
  if (!compact) return [];

  const nameExpr = compactSqlExpr('cc.cardName');
  const matchNameExpr = compactSqlExpr('cc.matchName');
  const setNameExpr = compactSqlExpr('cc.setName');
  const contains = `%${compact}%`;

  // Match ranks (lower is better):
  //   0 exact card id, 1 exact name, 2 name prefix, 3 name contains,
  //   4 exact set name/id ("breakpoint", "xy9"), 5 set name contains,
  //   6 every word appears somewhere in the name or set name ("charizard base").
  const rankSql = `CASE
      WHEN lower(cc.cardId) = lower(?) THEN 0
      WHEN ${nameExpr} = ? OR ${matchNameExpr} = ? THEN 1
      WHEN ${nameExpr} LIKE ? OR ${matchNameExpr} LIKE ? THEN 2
      WHEN ${nameExpr} LIKE ? OR ${matchNameExpr} LIKE ? THEN 3
      WHEN ${setNameExpr} = ? OR lower(cc.setId) = lower(?) THEN 4
      WHEN ${setNameExpr} LIKE ? THEN 5
      ELSE 6
    END`;
  const rankParams: any[] = [
    trimmed,
    compact,
    compact,
    `${compact}%`,
    `${compact}%`,
    contains,
    contains,
    compact,
    trimmed,
    contains,
  ];

  const whereParts = [
    'lower(cc.cardId) = lower(?)',
    `${nameExpr} LIKE ?`,
    `${matchNameExpr} LIKE ?`,
    `${setNameExpr} LIKE ?`,
    'lower(cc.setId) = lower(?)',
  ];
  const whereParams: any[] = [trimmed, contains, contains, contains, trimmed];
  if (tokens.length > 1) {
    whereParts.push(
      `(${tokens.map(() => `(${nameExpr} LIKE ? OR ${setNameExpr} LIKE ?)`).join(' AND ')})`
    );
    for (const token of tokens) whereParams.push(`%${token}%`, `%${token}%`);
  }

  let setFilter = '';
  const setParams: any[] = [];
  if (setId) {
    setFilter = 'AND (cc.setId = ? OR cc.setName LIKE ?)';
    setParams.push(setId, `%${setId}%`);
  }

  // Rank and LIMIT the catalog first, then join prices for just those rows. Joining
  // price_history before the LIMIT ran the latest-price subquery for every match.
  const sql = `
    SELECT
      m.cardId,
      m.cardName,
      m.setId,
      m.setName,
      m.setReleaseDate,
      m.cardNumber,
      m.rarity,
      m.types,
      m.artist,
      m.imageSmall,
      m.imageLarge,
      m.tcgplayerProductId,
      m.tcgplayerPrices,
      m.language,
      m.matchName,
      m.matchRank,
      cm.uniqueIdentifier as latestIdentifier,
      ph.marketPrice as latestPrice,
      ph.lowPrice as latestLowPrice,
      ph.highPrice as latestHighPrice
    FROM (
      SELECT
        cc.cardId, cc.cardName, cc.setId, cc.setName, cc.setReleaseDate,
        cc.cardNumber, cc.rarity, cc.types, cc.artist,
        cc.imageSmall, cc.imageLarge, cc.tcgplayerProductId, cc.tcgplayerPrices,
        COALESCE(cc.language, 'en') AS language,
        COALESCE(cc.matchName, cc.cardName) AS matchName,
        ${rankSql} AS matchRank
      FROM catalog_cards cc
      WHERE (${whereParts.join(' OR ')})
      ${langClause}
      ${setFilter}
      ORDER BY matchRank ASC, cc.setReleaseDate DESC, cc.cardName ASC
      LIMIT ?
    ) m
    LEFT JOIN card_mappings cm ON cm.cardId = m.cardId
    LEFT JOIN price_history ph ON ph.uniqueIdentifier = cm.uniqueIdentifier
      AND ph.rowid = (
        SELECT ph2.rowid FROM price_history ph2
        WHERE ph2.uniqueIdentifier = cm.uniqueIdentifier
          AND ph2.source IN (${DISPLAY_PRICE_SOURCE_SQL})
          AND IFNULL(ph2.marketPrice, 0) > 0
        ORDER BY ph2.date DESC, ${INCONSISTENT_QUOTE_SQL('ph2')} ASC, ${sqlSourceRankCase('ph2.source')} ASC
        LIMIT 1
      )
    ORDER BY m.matchRank ASC, m.setReleaseDate DESC, m.cardName ASC
  `;
  const params = [...rankParams, ...whereParams, ...setParams, limit];

  const rows = await new Promise<any[]>((resolve, reject) => {
    db.all(sql, params, (err, result) => {
      if (err) return reject(err);
      resolve(result || []);
    });
  });

  // Loose word matches only fill in when nothing matched the name or set directly,
  // so "ho oh" shows Ho-Oh and not every card with "ho" and "oh" somewhere in it.
  const hasDirectMatch = rows.some((row) => Number(row.matchRank) < 6);
  return attachRecordMarks(
    hasDirectMatch ? rows.filter((row) => Number(row.matchRank) < 6) : rows,
    options?.clock
  );
};

export const mapCatalogRowsToPokemonCards = (rows: any[]) => {
  // One record per card. A card with several price mappings arrives as several
  // rows that differ only in the series figure each carries.
  const groups = new Map<string, any[]>();
  for (const row of rows) {
    if (!row.cardId) continue;
    const group = groups.get(row.cardId);
    if (group) group.push(row);
    else groups.set(row.cardId, [row]);
  }

  const cards: any[] = [];
  for (const group of groups.values()) {
    const row = group[0];
    const catalogPrices = parseListingPrices(row.tcgplayerPrices);
    const figures: SeriesFigure[] = [];
    for (const entry of group) {
      const figure = seriesFigureOf(entry, entry.latestVariantKey, entry.latestIdentifier);
      if (figure) figures.push(figure);
    }
    const marked = group.find((entry) => entry.marketMark);

    let types: string[] | undefined;
    if (row.types) {
      try {
        const parsed = JSON.parse(row.types);
        types = Array.isArray(parsed) ? parsed : undefined;
      } catch {
        types = undefined;
      }
    }

    const productId = row.tcgplayerProductId || undefined;
    cards.push({
      id: row.cardId,
      name: row.cardName,
      number: row.cardNumber || '',
      rarity: row.rarity || undefined,
      types,
      artist: row.artist || undefined,
      language: row.language || 'en',
      matchName: row.matchName || row.cardName,
      images: {
        small: row.imageSmall || row.imageLarge || '',
        large: row.imageLarge || row.imageSmall || '',
      },
      set: {
        id: row.setId,
        name: row.setName,
        releaseDate: row.setReleaseDate || '2020-01-01',
        total: 0,
      },
      tcgplayer:
        catalogPrices || productId
          ? {
              productId,
              prices: catalogPrices,
            }
          : undefined,
      ...recordPriceFields(marked ? marked.marketMark : null, catalogPrices, figures),
      source: 'catalog_sync',
    });
  }

  return cards;
};

export const getLocalCardsForQuery = async (
  query: string,
  setId?: string,
  limit: number = 250,
  language: string = 'en',
  options?: { clock?: QuoteClock }
) => {
  const db = getDb();
  const trimmed = query.trim();
  const likeQuery = `%${trimmed}%`;
  const params: any[] = [trimmed, likeQuery, likeQuery, likeQuery];
  let whereClause =
    "(cm.cardId = ? OR cm.cardId LIKE ? OR cm.cardName LIKE ? OR IFNULL(cm.matchName, '') LIKE ?)";

  const lang = (language || 'en').toLowerCase();
  if (lang !== 'all') {
    whereClause += ` AND COALESCE(cm.language, 'en') = ?`;
    params.push(lang === 'ja' ? 'ja' : 'en');
  }

  if (setId) {
    whereClause += ' AND (cm.setId = ? OR cm.setName LIKE ?)';
    params.push(setId, `%${setId}%`);
  }

  const imageColumns = await getImageColumnSelectFragment();

  const sql = `
    SELECT 
      cm.cardId,
      cm.cardName,
      cm.setId,
      cm.setName,
      COALESCE(NULLIF(cm.cardNumber, ''), cc.cardNumber) as cardNumber,
      cm.rarity,
      cm.tcgplayerProductId,
      cm.uniqueIdentifier,
      cm.variantKey,
      COALESCE(cm.language, cc.language, 'en') AS language,
      COALESCE(cm.matchName, cc.matchName, cm.cardName) AS matchName,
      ${
        imageColumns
          ? `COALESCE(NULLIF(cm.imageSmall, ''), cc.imageSmall) as imageSmall,
             COALESCE(NULLIF(cm.imageLarge, ''), cc.imageLarge) as imageLarge,
             cm.imageSource as imageSource,
             cm.imageLastUpdated,`
          : `cc.imageSmall as imageSmall,
             cc.imageLarge as imageLarge,
             NULL as imageSource,`
      }
      ph.marketPrice as latestPrice,
      ph.lowPrice as latestLowPrice,
      ph.highPrice as latestHighPrice,
      ph.date as priceDate,
      cc.tcgplayerPrices as catalogPrices
    FROM card_mappings cm
    LEFT JOIN price_history ph ON ph.uniqueIdentifier = cm.uniqueIdentifier
      AND ph.rowid = (
        SELECT ph2.rowid FROM price_history ph2
        WHERE ph2.uniqueIdentifier = cm.uniqueIdentifier
          AND ph2.source IN (${DISPLAY_PRICE_SOURCE_SQL})
          AND IFNULL(ph2.marketPrice, 0) > 0
        ORDER BY ph2.date DESC, ${INCONSISTENT_QUOTE_SQL('ph2')} ASC, ${sqlSourceRankCase('ph2.source')} ASC
        LIMIT 1
      )
    LEFT JOIN catalog_cards cc ON cc.cardId = cm.cardId
    WHERE ${whereClause}
    ORDER BY
      CASE WHEN cm.cardId = ? THEN 0 ELSE 1 END,
      cm.cardName ASC
    LIMIT ?
  `;

  params.push(trimmed, limit);

  const rows = await new Promise<any[]>((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) {
        return reject(err);
      }
      resolve(rows || []);
    });
  });
  return attachRecordMarks(rows, options?.clock);
};

export const mapLocalRowsToPokemonCards = async (rows: any[]) => {
  // One record per card. Each row is one price mapping (one finish) of it.
  const groups = new Map<string, any[]>();
  for (const row of rows) {
    const key = row.cardId || row.uniqueIdentifier || `${row.setId}-${row.cardNumber}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const uniqueRows = Array.from(groups.values()).map((group) => {
    const figures: SeriesFigure[] = [];
    for (const entry of group) {
      const figure = seriesFigureOf(entry, entry.variantKey, entry.uniqueIdentifier);
      if (figure) figures.push(figure);
    }
    const marked = group.find((entry) => entry.marketMark);
    const price = recordPriceFields(
      marked ? marked.marketMark : null,
      parseListingPrices(group[0].catalogPrices),
      figures
    );
    // The record stands on the mapping of the finish it prices: the default
    // finish, never the mapping with the highest figure.
    const ordered = [...group].sort((a, b) =>
      String(a.uniqueIdentifier ?? '') < String(b.uniqueIdentifier ?? '') ? -1 : 1
    );
    const variantOf = (entry: any): string =>
      (typeof entry.variantKey === 'string' && entry.variantKey.trim() !== ''
        ? entry.variantKey
        : null) ??
      (typeof entry.uniqueIdentifier === 'string' && entry.uniqueIdentifier.includes('|')
        ? pricing.legacyRowVariantKey({ uniqueIdentifier: entry.uniqueIdentifier })
        : 'normal');
    const wanted = price.preferredVariant;
    const row =
      (wanted ? ordered.find((entry) => sameFinish(variantOf(entry), wanted)) : undefined) ??
      ordered[0];
    return { row, price };
  });

  const mapped = await Promise.all(
    uniqueRows.map(async ({ row, price }) => {
      const cardNumber =
        (typeof row.cardNumber === 'string' && row.cardNumber.trim()) ||
        extractCardNumberFromName(row.cardName) ||
        null;

      // Skip sealed / product SKUs that have no printable card identity.
      if (
        looksLikeNonSingleCard(row.cardName) &&
        !cardNumber &&
        !row.imageSmall &&
        !row.imageLarge
      ) {
        return null;
      }

      let images: { small?: string; large?: string } | undefined;
      let imageSource = row.imageSource;

      if (row.imageSmall || row.imageLarge) {
        images = {
          small: row.imageSmall || row.imageLarge,
          large: row.imageLarge || row.imageSmall,
        };
        imageSource = imageSource || 'stored';
      } else if (cardNumber) {
        const deterministicImages = await buildDeterministicImageUrls(
          row.setId,
          cardNumber,
          row.setName
        );
        if (deterministicImages) {
          images = deterministicImages;
          imageSource = 'deterministic';
        }
      }
      // No SVG data-URI placeholders — leave images undefined so the UI shows "No image".

      const catalogPrices = parseListingPrices(row.catalogPrices);
      const marketPrice = price.marketPrice;

      const psa10Price =
        typeof row.psa10Price === 'number' && Number.isFinite(row.psa10Price) && row.psa10Price > 0
          ? row.psa10Price
          : undefined;

      return {
        id: row.cardId || `${row.setId}-${cardNumber || 'na'}`,
        name: row.cardName,
        number: cardNumber || '',
        rarity: row.rarity,
        language: row.language || 'en',
        matchName: row.matchName || row.cardName,
        set: {
          id: row.setId,
          name: row.setName,
          releaseDate: '2020-01-01',
          total: 100,
        },
        images: images ?? { small: '', large: '' },
        imageSource,
        tcgplayer: catalogPrices
          ? {
              productId: row.tcgplayerProductId,
              prices: catalogPrices,
            }
          : marketPrice != null
            ? {
                productId: row.tcgplayerProductId,
                prices: {
                  [price.preferredVariant || 'normal']: { market: marketPrice },
                },
              }
            : undefined,
        ...price,
        ...(psa10Price != null ? { psa10Price } : {}),
        uniqueIdentifier: row.uniqueIdentifier,
        isLocalDbCard: true,
        source: 'local_database',
      };
    })
  );

  return mapped.filter((card): card is NonNullable<typeof card> => card !== null);
};
