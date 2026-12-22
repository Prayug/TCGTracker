import { pricing } from '@tcgtracker/shared';
import { getDb } from '../db/database';
import {
  defaultCutoff,
  getCardQuotes,
  summarize,
  type CardQuote,
  type CardQuoteQuery,
  type QuoteClock,
} from '../pricing/quoteService';
import { logger } from '../utils/logger';
import {
  normalizeSetKey,
  resolveSetSearchKeys,
  buildSetMappingWhereClause,
} from './setAliasResolver';
import {
  extractBestListingPrice,
  ListingPriceFields,
  resolveListingPrice,
} from '../utils/resolveListingPrice';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  centsToDollars,
  dollarsToCents,
  finishLabel,
  isReverseFinishKey,
  isVariantPrint,
  matchingFor,
  normalizeFinishKey,
  scopeLabel,
  slotsFromCatalogCards,
  slotsFromPrints,
  slotsInScope,
  stableBasketHistory,
  summarizeScope,
  type BasketHistory,
  type ScopeLot,
  type ScopeMatching,
  type ScopeSlot,
  type ScopeTotals,
  type SetScope,
  type SlotObservation,
  type SlotRole,
} from './setScope';

const PRICE_SOURCES = "('tcgcsv', 'tcgdex', 'catalog_fallback')";

export const CATALOG_PRODUCT_EXCLUSIONS = `
  AND cc.cardName NOT LIKE '%Binder%'
  AND cc.cardName NOT LIKE '%binder%'
  AND cc.cardName NOT LIKE '%Collection Case%'
  AND cc.cardName NOT LIKE '%Booster Box%'
  AND cc.cardName NOT LIKE '%Elite Trainer%'
  AND cc.cardName NOT LIKE '%ETB%'
  AND cc.cardNumber NOT LIKE '%Binder%'
`;

export const parsePrices = (
  value?: string | null
): Record<string, ListingPriceFields> | undefined => {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

export const extractMarketPriceFromVariants = (
  prices?: Record<string, ListingPriceFields>
): number | null => {
  const best = extractBestListingPrice(prices);
  return best.price > 0 ? best.price : null;
};

export interface SetCatalogRow {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  setReleaseDate: string | null;
  cardNumber: string | null;
  rarity: string | null;
  imageSmall: string | null;
  imageLarge: string | null;
  tcgplayerPrices: string | null;
  tcgplayerProductId: string | null;
  latestPrice: number | null;
  priceDate: string | null;
  priceSource: 'market_sync' | 'tcgplayer_catalog' | null;
  /** Extra reverse-holo market quote when distinct from the primary finish. */
  reversePrice: number | null;
  reversePriceDate: string | null;
  reversePriceSource: 'market_sync' | 'tcgplayer_catalog' | null;
  /** Every slot the catalog defines for this card, priced or not. */
  slots: ResolvedCardSlot[];
}

export type SetPriceSource = 'market_sync' | 'tcgplayer_catalog';

/** One catalog-defined slot of a card: the card in one finish. */
export interface CatalogSlotDef {
  slotId: string;
  role: SlotRole;
  /** Normalised finish key; null when the catalog names no finish. */
  finish: string | null;
  /** The key as spelled in the catalog's TCGplayer price JSON, when it came from there. */
  catalogKey: string | null;
}

/**
 * What the shared quote resolver said for one slot: the reading
 * `/api/quotes/card/:id?finish=` gives for the same card, finish and day.
 */
export interface SlotQuoteBasis {
  /** The quote's trace reference; equal to the one `/api/quotes` returns for this print today. */
  traceRef: string;
  status: 'resolved' | 'unknown';
  kind: pricing.ObservationKind | null;
  feed: string | null;
  freshness: pricing.FreshnessState | null;
  /** Market day the figure was really read. */
  observedDay: string | null;
  /** The receipt's line at rest, e.g. "$0.14 · Normal · Near Mint · Dec 18, 2026". */
  line: string;
  /** The finish the quote is for, as the receipt names it ("Normal"). */
  finishLabel: string;
  unknownReason: pricing.ResolvedQuote['unknownReason'];
}

export interface ResolvedCardSlot extends CatalogSlotDef {
  /** Latest market quote in dollars; null when this finish has no price. */
  price: number | null;
  priceDate: string | null;
  priceSource: SetPriceSource | null;
  /** The shared quote behind `price`; null only when the price store could not be read. */
  quote: SlotQuoteBasis | null;
}

export interface SetCardFinishDto {
  slotId: string;
  role: SlotRole;
  finish: string | null;
  /** The finish as the catalog spells it (e.g. reverseHolofoil), for price lookups. */
  catalogKey: string | null;
  label: string | null;
  /** Dollars; null when this finish has no price. Never 0 for unknown. */
  price: number | null;
  priceDate: string | null;
  priceSource: SetPriceSource | null;
  /** The shared quote behind `price` (absent on older payloads, null on the fallback path). */
  quote?: SlotQuoteBasis | null;
}

export interface SetCardDto {
  id: string;
  name: string;
  number: string;
  rarity?: string;
  /** Dollars for the primary slot; null when it has no price. Never 0 for unknown. */
  marketPrice: number | null;
  /** Reverse-holo market price counted toward master set when present; null when unknown. */
  reverseMarketPrice: number | null;
  hasPriceData: boolean;
  priceSource: 'market_sync' | 'tcgplayer_catalog' | null;
  priceDate: string | null;
  images: { small: string; large: string };
  set: { id: string; name: string; releaseDate: string; total: number };
  /**
   * Catalog-defined slots for this card (primary finish first). Absent only on
   * hand-built legacy payloads, which are read as a primary slot plus a
   * reverse slot when a reverse price is present.
   */
  finishes?: SetCardFinishDto[];
}

/** True for reverse / reverse-holo finishes (TCGPlayer + mapping key variants). */
export const isReverseFinish = (subTypeName: string, variantKey: string): boolean => {
  const combined = `${subTypeName} ${variantKey}`.toLowerCase().replace(/[\s_-]/g, '');
  return combined.includes('reverseholo');
};

export const extractReversePriceFromVariants = (
  prices?: Record<string, ListingPriceFields>
): number | null => {
  if (!prices) return null;
  for (const [key, fields] of Object.entries(prices)) {
    if (!isReverseFinish(key, key)) continue;
    const price = resolveListingPrice(fields);
    if (price > 0) return price;
  }
  return null;
};

const dbAll = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve((rows as T[]) || []);
    });
  });

const dbGet = <T>(sql: string, params: unknown[] = []): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row as T | undefined);
    });
  });

export const resolveSetMeta = async (
  setId: string
): Promise<{
  id: string;
  name: string;
  releaseDate: string;
  total: number;
  series?: string;
  era?: string;
  eraLabel?: string;
  images?: { symbol: string; logo: string };
} | null> => {
  const slugify = (value: string) =>
    value
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

  try {
    const { enrichSetById } = await import('./setListService');
    const enriched = await enrichSetById(setId);
    if (enriched) return enriched;
  } catch {
    // fall through to DB lookup
  }

  let row = await dbGet<{ id: string; name: string; releaseDate: string; total: number }>(
    `
    SELECT setId as id, setName as name, MAX(setReleaseDate) as releaseDate, COUNT(*) as total
    FROM catalog_cards cc
    WHERE setId = ? OR setName = ?
    GROUP BY setId, setName
    ORDER BY total DESC
    LIMIT 1
    `,
    [setId, setId]
  );

  // Vault imports / Collectr slugs often use "black-bolt" instead of catalog setId.
  if (!row) {
    const needle = slugify(setId);
    const spaced = needle.replace(/-/g, ' ');
    row = await dbGet<{ id: string; name: string; releaseDate: string; total: number }>(
      `
      SELECT setId as id, setName as name, MAX(setReleaseDate) as releaseDate, COUNT(*) as total
      FROM catalog_cards
      WHERE lower(setName) = lower(?)
         OR lower(replace(replace(replace(setName, '&', ' and '), ' ', '-'), '--', '-')) = ?
         OR lower(setName) = lower(?)
      GROUP BY setId, setName
      ORDER BY total DESC
      LIMIT 1
      `,
      [spaced, needle, setId]
    );
  }

  if (row) {
    const { classifySetEra, getEraLabel, resolveSetImages } = await import('../utils/setEra');
    const { setCodeService } = await import('./setCodeService');
    await setCodeService.initialize();
    const apiMeta = setCodeService.resolveApiSet(row.id, row.name);
    const era = classifySetEra({
      id: apiMeta?.id || row.id,
      name: row.name,
      series: apiMeta?.series,
    });
    return {
      id: row.id,
      name: row.name,
      releaseDate: apiMeta?.releaseDate || row.releaseDate || '',
      total: row.total,
      series: apiMeta?.series,
      era,
      eraLabel: getEraLabel(era),
      images: resolveSetImages(apiMeta?.images, apiMeta?.id || row.id),
    };
  }

  return null;
};

const variantPriority = (
  rarity: string | null | undefined,
  subTypeName: string,
  variantKey: string
): number => {
  const r = (rarity || '').toLowerCase();
  const wantsHolo =
    r.includes('holo') || r.includes('ultra') || r.includes('secret') || r.includes('illustration');
  const sub = subTypeName.toLowerCase();
  const variant = variantKey.toLowerCase();

  if (wantsHolo) {
    if (sub === 'holofoil' || variant === 'holofoil') return 0;
    if (sub === 'reverseholofoil' || variant === 'reverseholofoil') return 1;
    if (sub === 'normal' || variant === 'normal') return 2;
    return 3;
  }

  if (sub === 'normal' || variant === 'normal') return 0;
  if (sub === 'holofoil' || variant === 'holofoil') return 1;
  if (sub === 'reverseholofoil' || variant === 'reverseholofoil') return 2;
  return 3;
};

interface ResolvedPrice {
  price: number;
  date: string | null;
  source: 'market_sync';
  priority: number;
  isReverse: boolean;
}

type MarketPriceRow = {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  cardNumber: string | null;
  tcgplayerProductId: string | null;
  marketPrice: number;
  date: string;
  subTypeName: string;
  variantKey: string;
  rarity: string | null;
};

type MappingIdentityRow = Pick<
  MarketPriceRow,
  'cardId' | 'cardName' | 'setId' | 'setName' | 'cardNumber' | 'tcgplayerProductId'
>;

const considerResolvedPrice = (
  map: Map<string, ResolvedPrice>,
  key: string,
  candidate: ResolvedPrice
) => {
  const existing = map.get(key);
  if (
    !existing ||
    candidate.priority < existing.priority ||
    (candidate.priority === existing.priority && candidate.price > existing.price)
  ) {
    map.set(key, candidate);
  }
};

const indexResolvedPrice = (
  maps: {
    byCardId: Map<string, ResolvedPrice>;
    bySetNumber: Map<string, ResolvedPrice>;
    bySetNameNumber: Map<string, ResolvedPrice>;
    byCardNameNumber: Map<string, ResolvedPrice>;
    byProductId: Map<string, ResolvedPrice>;
  },
  row: MappingIdentityRow,
  resolved: ResolvedPrice
) => {
  if (row.cardId) considerResolvedPrice(maps.byCardId, row.cardId, resolved);
  if (row.setId && row.cardNumber) {
    considerResolvedPrice(maps.bySetNumber, `${row.setId}::${row.cardNumber}`, resolved);
  }
  if (row.setName && row.cardNumber) {
    considerResolvedPrice(
      maps.bySetNameNumber,
      `${normalizeSetKey(row.setName)}::${row.cardNumber}`,
      resolved
    );
  }
  if (row.cardName && row.cardNumber) {
    considerResolvedPrice(
      maps.byCardNameNumber,
      `${normalizeSetKey(row.cardName)}::${row.cardNumber}`,
      resolved
    );
  }
  if (row.tcgplayerProductId) {
    considerResolvedPrice(maps.byProductId, row.tcgplayerProductId, resolved);
  }
};

const emptyPriceMaps = () => ({
  byCardId: new Map<string, ResolvedPrice>(),
  bySetNumber: new Map<string, ResolvedPrice>(),
  bySetNameNumber: new Map<string, ResolvedPrice>(),
  byCardNameNumber: new Map<string, ResolvedPrice>(),
  byProductId: new Map<string, ResolvedPrice>(),
});

/** Primary-finish candidates: every non-reverse quote, best finish for the rarity first. */
const buildPriceLookup = (rows: MarketPriceRow[]) => {
  const maps = emptyPriceMaps();

  for (const row of rows) {
    if (!row.marketPrice || row.marketPrice <= 0) continue;
    // A reverse-holo quote prices the reverse slot, never the standard print.
    if (isReverseFinish(row.subTypeName, row.variantKey)) continue;

    const resolved: ResolvedPrice = {
      price: row.marketPrice,
      date: row.date,
      source: 'market_sync',
      priority: variantPriority(row.rarity, row.subTypeName, row.variantKey),
      isReverse: false,
    };

    indexResolvedPrice(maps, row, resolved);
  }

  return maps;
};

/** One reverse-holo quote per card identity — used as the extra master-set slot. */
const buildReversePriceLookup = (rows: MarketPriceRow[]) => {
  const maps = emptyPriceMaps();

  for (const row of rows) {
    if (!row.marketPrice || row.marketPrice <= 0) continue;
    if (!isReverseFinish(row.subTypeName, row.variantKey)) continue;

    // Among reverse listings only, prefer the higher market quote.
    const resolved: ResolvedPrice = {
      price: row.marketPrice,
      date: row.date,
      source: 'market_sync',
      priority: 0,
      isReverse: true,
    };

    indexResolvedPrice(maps, row, resolved);
  }

  return maps;
};

/**
 * The finish a market row quotes: the price row's sub-type when it names one,
 * otherwise the mapping's variant key.
 */
export const marketRowFinish = (subTypeName: string, variantKey: string): string => {
  if (isReverseFinish(subTypeName, variantKey)) return 'reverseholofoil';
  const sub = normalizeFinishKey(subTypeName);
  if (sub && sub !== 'normal') return sub;
  return normalizeFinishKey(variantKey) ?? 'normal';
};

/** Quotes by exact finish, for cards the catalog lists in more than one standard finish. */
const buildFinishPriceLookups = (rows: MarketPriceRow[]) => {
  const byFinish = new Map<string, ReturnType<typeof emptyPriceMaps>>();

  for (const row of rows) {
    if (!row.marketPrice || row.marketPrice <= 0) continue;
    const finish = marketRowFinish(row.subTypeName, row.variantKey);
    let maps = byFinish.get(finish);
    if (!maps) {
      maps = emptyPriceMaps();
      byFinish.set(finish, maps);
    }
    indexResolvedPrice(maps, row, {
      price: row.marketPrice,
      date: row.date,
      source: 'market_sync',
      priority: 0,
      isReverse: finish === 'reverseholofoil',
    });
  }

  return byFinish;
};

const pickFromPriceMaps = (
  row: {
    cardId: string;
    cardName: string;
    setId: string;
    setName: string;
    cardNumber: string | null;
    tcgplayerProductId: string | null;
  },
  lookup: ReturnType<typeof emptyPriceMaps>
): ResolvedPrice | undefined => {
  const fromId = lookup.byCardId.get(row.cardId);
  const fromNumber =
    row.setId && row.cardNumber
      ? lookup.bySetNumber.get(`${row.setId}::${row.cardNumber}`)
      : undefined;
  const fromSetNameNumber =
    row.setName && row.cardNumber
      ? lookup.bySetNameNumber.get(`${normalizeSetKey(row.setName)}::${row.cardNumber}`)
      : undefined;
  const fromCardNameNumber =
    row.cardName && row.cardNumber
      ? lookup.byCardNameNumber.get(`${normalizeSetKey(row.cardName)}::${row.cardNumber}`)
      : undefined;
  const fromProduct = row.tcgplayerProductId
    ? lookup.byProductId.get(row.tcgplayerProductId)
    : undefined;

  return fromId || fromProduct || fromSetNameNumber || fromCardNameNumber || fromNumber;
};

const resolveSetMappingWhere = async (setId: string, setName?: string) => {
  const keys = await resolveSetSearchKeys(setId, setName);
  return buildSetMappingWhereClause(keys);
};

type MappingWhere = { sql: string; params: unknown[] };

/**
 * Latest quote per mapped print of the set. card_mappings drives the join
 * (CROSS JOIN pins the order): the set has a few hundred prints, so each is a
 * primary-key probe into price_history instead of a scan of the whole table.
 */
const fetchMarketPricesForSet = async (where: MappingWhere) =>
  dbAll<MarketPriceRow>(
    `
    SELECT
      cm.cardId,
      cm.cardName,
      cm.setId,
      cm.setName,
      cm.cardNumber,
      cm.tcgplayerProductId,
      ph.marketPrice,
      ph.date,
      COALESCE(ph.subTypeName, 'normal') as subTypeName,
      COALESCE(cm.variantKey, 'normal') as variantKey,
      cm.rarity
    FROM card_mappings cm
    CROSS JOIN price_history ph ON ph.uniqueIdentifier = cm.uniqueIdentifier
    WHERE ${where.sql}
      AND ph.source IN ${PRICE_SOURCES}
      AND ph.marketPrice IS NOT NULL AND ph.marketPrice > 0
      AND cm.cardName NOT LIKE '%Binder%'
      AND ph.date = (
        SELECT MAX(latest.date)
        FROM price_history latest
        WHERE latest.uniqueIdentifier = cm.uniqueIdentifier
          AND latest.source IN ${PRICE_SOURCES}
      )
    `,
    where.params
  );

/**
 * Prints the price catalog maps as reverse holo, priced or not. A reverse
 * slot exists because the catalog knows the print, not because it has a
 * quote today.
 */
const fetchReverseMappingsForSet = async (where: MappingWhere) =>
  dbAll<MappingIdentityRow>(
    `
    SELECT cm.cardId, cm.cardName, cm.setId, cm.setName, cm.cardNumber, cm.tcgplayerProductId
    FROM card_mappings cm
    WHERE ${where.sql}
      AND cm.cardName NOT LIKE '%Binder%'
      AND lower(replace(replace(replace(COALESCE(cm.variantKey, ''), ' ', ''), '_', ''), '-', ''))
        LIKE '%reverseholo%'
    `,
    where.params
  );

const buildReverseMappingIndex = (rows: MappingIdentityRow[]) => {
  const maps = emptyPriceMaps();
  const present: ResolvedPrice = {
    price: 0,
    date: null,
    source: 'market_sync',
    priority: 0,
    isReverse: true,
  };
  for (const row of rows) indexResolvedPrice(maps, row, present);
  return maps;
};

const HOLO_FIRST = [
  'holofoil',
  'unlimitedholofoil',
  '1steditionholofoil',
  'normal',
  'unlimited',
  '1stedition',
];
const NORMAL_FIRST = [
  'normal',
  'unlimited',
  '1stedition',
  'holofoil',
  'unlimitedholofoil',
  '1steditionholofoil',
];

const wantsHoloPrimary = (rarity: string | null | undefined): boolean => {
  const r = (rarity || '').toLowerCase();
  return (
    r.includes('holo') || r.includes('ultra') || r.includes('secret') || r.includes('illustration')
  );
};

/**
 * The slots a catalog card asks for, from the catalog alone: the finishes
 * TCGplayer lists for it and whether the price catalog maps a reverse-holo
 * print. Today's prices play no part, so a slot does not appear or vanish
 * with a quote.
 *
 *   primary  the standard print (holo for holo rarities, otherwise normal,
 *            Unlimited before 1st Edition)
 *   reverse  the reverse holo, when the card has one besides its primary
 *   finish   any other standard finish the catalog lists
 */
export const defineCardSlots = (
  card: { cardId: string; rarity: string | null; tcgplayerPrices: string | null },
  hasReverseMapping: boolean
): CatalogSlotDef[] => {
  const catalogKeyByFinish = new Map<string, string>();
  // Two spellings of one print ("holofoil" and "unlimitedHolofoil") are one
  // slot, as they are one quote; the plainer spelling names it.
  const finishByPrint = new Map<string, string>();
  for (const key of Object.keys(parsePrices(card.tcgplayerPrices) ?? {})) {
    const finish = normalizeFinishKey(key);
    if (!finish || catalogKeyByFinish.has(finish)) continue;
    const parsed = pricing.parseVariantKey(key);
    const print = `${parsed.edition}|${parsed.finish}`;
    const held = finishByPrint.get(print);
    if (held !== undefined) {
      if (finish.length >= held.length) continue;
      catalogKeyByFinish.delete(held);
    }
    finishByPrint.set(print, finish);
    catalogKeyByFinish.set(finish, key);
  }

  const finishes = [...catalogKeyByFinish.keys()];
  const reverse = finishes.find((f) => isReverseFinishKey(f)) ?? null;
  const order = wantsHoloPrimary(card.rarity) ? HOLO_FIRST : NORMAL_FIRST;
  const rank = (finish: string) => {
    const i = order.indexOf(finish);
    return i === -1 ? order.length : i;
  };
  const standard = finishes
    .filter((f) => !isReverseFinishKey(f))
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));

  const slotId = (suffix: string) => `${card.cardId}::${suffix}`;
  const keyOf = (finish: string | null) =>
    finish ? (catalogKeyByFinish.get(finish) ?? null) : null;

  // The catalog lists this card only as a reverse holo: that is its one print.
  if (standard.length === 0 && reverse) {
    return [
      { slotId: slotId('primary'), role: 'primary', finish: reverse, catalogKey: keyOf(reverse) },
    ];
  }

  const primary = standard[0] ?? null;
  const slots: CatalogSlotDef[] = [
    { slotId: slotId('primary'), role: 'primary', finish: primary, catalogKey: keyOf(primary) },
  ];
  if (reverse || hasReverseMapping) {
    slots.push({
      slotId: slotId('reverse'),
      role: 'reverse',
      finish: reverse ?? 'reverseholofoil',
      catalogKey: keyOf(reverse),
    });
  }
  for (const finish of standard.slice(1)) {
    slots.push({ slotId: slotId(finish), role: 'finish', finish, catalogKey: keyOf(finish) });
  }
  return slots;
};

type SlotQuote = Pick<ResolvedCardSlot, 'price' | 'priceDate' | 'priceSource'>;

const UNKNOWN_QUOTE: SlotQuote = { price: null, priceDate: null, priceSource: null };

const SYSTEM_CLOCK: QuoteClock = { now: () => new Date() };
/**
 * Cards per quote-service call. Turning a batch's stored rows into
 * observations holds the API's only thread, so a batch stays small enough for
 * other requests to run between two of them.
 */
const QUOTE_BATCH_CARDS = 25;

/** The variant key a slot asks the resolver for; null asks for the card's default finish. */
const slotVariantKey = (def: CatalogSlotDef): string | null => def.catalogKey ?? def.finish ?? null;

/** A slot's price from the shared quote: unknown stays null, never 0. */
const slotFromQuote = (
  def: CatalogSlotDef,
  result: CardQuote | null | undefined
): ResolvedCardSlot => {
  if (!result) return { ...def, ...UNKNOWN_QUOTE, quote: null };
  const summary = summarize(result);
  const quote: SlotQuoteBasis = {
    traceRef: summary.traceRef,
    status: summary.status,
    kind: summary.kind,
    feed: summary.feed,
    freshness: summary.freshness,
    observedDay: summary.observedDay,
    line: summary.line.text,
    finishLabel: summary.line.finish,
    unknownReason: summary.unknownReason,
  };
  if (summary.price == null || !(summary.price > 0)) return { ...def, ...UNKNOWN_QUOTE, quote };
  return {
    ...def,
    price: summary.price,
    priceDate: summary.observedDay,
    priceSource: summary.feed === 'catalog_json' ? 'tcgplayer_catalog' : 'market_sync',
    quote,
  };
};

/**
 * Prices every slot through the shared quote resolver (purpose market_mark,
 * Near Mint, the slot's own finish; the card's default finish when the slot
 * names none), so a checklist row, the set value and the cost to complete
 * carry the same cents and trace reference as `/api/quotes`, search and card
 * research for that print. One cutoff for the whole set.
 */
export const quoteSetSlots = async (
  cards: ReadonlyArray<{ cardId: string }>,
  defs: ReadonlyArray<CatalogSlotDef[]>,
  clock: QuoteClock = SYSTEM_CLOCK
): Promise<ResolvedCardSlot[][]> => {
  const cutoff = defaultCutoff(clock);
  const out: ResolvedCardSlot[][] = [];
  for (let start = 0; start < cards.length; start += QUOTE_BATCH_CARDS) {
    const end = Math.min(cards.length, start + QUOTE_BATCH_CARDS);
    const queries: CardQuoteQuery[] = [];
    for (let i = start; i < end; i++) {
      for (const def of defs[i]) {
        queries.push({
          game: 'pokemon',
          cardId: cards[i].cardId,
          purpose: 'market_mark',
          finish: slotVariantKey(def),
        });
      }
    }
    const results = await getCardQuotes(queries, clock, cutoff);
    let k = 0;
    for (let i = start; i < end; i++) {
      out.push(defs[i].map((def) => slotFromQuote(def, results[k++])));
    }
  }
  return out;
};

const quoteFromMarket = (hit: ResolvedPrice | undefined): SlotQuote | null =>
  hit && hit.price > 0
    ? { price: hit.price, priceDate: hit.date, priceSource: 'market_sync' }
    : null;

const quoteFromCatalogKey = (
  prices: Record<string, ListingPriceFields> | undefined,
  key: string | null
): SlotQuote | null => {
  if (!prices || !key || !prices[key]) return null;
  const price = resolveListingPrice(prices[key]);
  return price > 0 ? { price, priceDate: null, priceSource: 'tcgplayer_catalog' } : null;
};

interface SetPriceLookups {
  primary: ReturnType<typeof emptyPriceMaps>;
  reverse: ReturnType<typeof emptyPriceMaps>;
  byFinish: Map<string, ReturnType<typeof emptyPriceMaps>>;
}

type CatalogBaseRow = Omit<
  SetCatalogRow,
  | 'latestPrice'
  | 'priceDate'
  | 'priceSource'
  | 'reversePrice'
  | 'reversePriceDate'
  | 'reversePriceSource'
  | 'slots'
>;

/** True when the card has two or more standard finishes, so quotes must match by finish. */
const needsExactFinish = (defs: CatalogSlotDef[]): boolean =>
  defs.filter((d) => d.role !== 'reverse' && !isReverseFinishKey(d.finish)).length >= 2;

/**
 * Price each catalog slot with a quote for that finish: the synced market
 * price first, the catalog's own TCGplayer listing for the same finish next,
 * otherwise unknown. A quote for one finish never stands in for another.
 */
const resolveCardSlots = (
  row: CatalogBaseRow,
  defs: CatalogSlotDef[],
  lookups: SetPriceLookups
): ResolvedCardSlot[] => {
  const prices = parsePrices(row.tcgplayerPrices);
  const exact = needsExactFinish(defs);

  return defs.map((def) => {
    let quote: SlotQuote | null;
    if (def.role === 'reverse' || isReverseFinishKey(def.finish)) {
      quote = quoteFromMarket(pickFromPriceMaps(row, lookups.reverse));
    } else if (exact) {
      const maps = def.finish ? lookups.byFinish.get(def.finish) : undefined;
      quote = maps ? quoteFromMarket(pickFromPriceMaps(row, maps)) : null;
    } else {
      quote = quoteFromMarket(pickFromPriceMaps(row, lookups.primary));
    }
    quote = quote ?? quoteFromCatalogKey(prices, def.catalogKey);
    return { ...def, ...(quote ?? UNKNOWN_QUOTE), quote: null };
  });
};

const CATALOG_ROWS_SQL = `
    SELECT
      cc.cardId,
      cc.cardName,
      cc.setId,
      cc.setName,
      cc.setReleaseDate,
      cc.cardNumber,
      cc.rarity,
      cc.imageSmall,
      cc.imageLarge,
      cc.tcgplayerPrices,
      cc.tcgplayerProductId
    FROM catalog_cards cc
    WHERE (cc.setId = ? OR cc.setName = ?)
    ${CATALOG_PRODUCT_EXCLUSIONS}
    GROUP BY cc.cardId
    ORDER BY
      CASE WHEN cc.cardNumber GLOB '[0-9]*' THEN CAST(cc.cardNumber AS INTEGER) ELSE 9999 END,
      cc.cardNumber,
      cc.cardName
    `;

/**
 * The set's own latest-row lookup. Used only when the shared price store
 * cannot be read, the same fallback card records take in search.
 */
const resolveSlotsFromSetLookup = async (
  where: MappingWhere,
  catalogBase: CatalogBaseRow[],
  defsByCard: CatalogSlotDef[][]
): Promise<ResolvedCardSlot[][]> => {
  const marketRows = await fetchMarketPricesForSet(where);
  const lookups: SetPriceLookups = {
    primary: buildPriceLookup(marketRows),
    reverse: buildReversePriceLookup(marketRows),
    byFinish: buildFinishPriceLookups(marketRows),
  };
  return catalogBase.map((row, i) => resolveCardSlots(row, defsByCard[i], lookups));
};

export const fetchSetCatalogRows = async (
  setId: string,
  options: { clock?: QuoteClock } = {}
): Promise<SetCatalogRow[]> => {
  const catalogBase = await dbAll<CatalogBaseRow>(CATALOG_ROWS_SQL, [setId, setId]);
  if (catalogBase.length === 0) return [];

  const where = await resolveSetMappingWhere(setId, catalogBase[0].setName);
  const reverseMapped = buildReverseMappingIndex(await fetchReverseMappingsForSet(where));
  const defsByCard = catalogBase.map((row) =>
    defineCardSlots(row, pickFromPriceMaps(row, reverseMapped) !== undefined)
  );

  let slotsByCard: ResolvedCardSlot[][];
  try {
    slotsByCard = await quoteSetSlots(catalogBase, defsByCard, options.clock);
  } catch (error) {
    logger.warn('Quote store unavailable; the set checklist uses its own price lookup', {
      setId,
      error: (error as Error).message,
    });
    slotsByCard = await resolveSlotsFromSetLookup(where, catalogBase, defsByCard);
  }

  return catalogBase.map((row, i) => {
    const slots = slotsByCard[i];
    const primary = slots.find((s) => s.role === 'primary');
    const reverse = slots.find((s) => s.role === 'reverse');
    return {
      ...row,
      latestPrice: primary?.price ?? null,
      priceDate: primary?.priceDate ?? null,
      priceSource: primary?.priceSource ?? null,
      reversePrice: reverse?.price ?? null,
      reversePriceDate: reverse?.priceDate ?? null,
      reversePriceSource: reverse?.priceSource ?? null,
      slots,
    };
  });
};

export const rowToSetCardDto = (
  row: SetCatalogRow,
  setMeta: { id: string; name: string; releaseDate: string; total: number }
): SetCardDto => {
  const primary = row.slots.find((s) => s.role === 'primary');
  const reverse = row.slots.find((s) => s.role === 'reverse');
  // Unknown is null here as everywhere else: a row with no price is counted, never zeroed.
  const marketPrice = primary?.price != null && primary.price > 0 ? primary.price : null;
  const reverseMarketPrice = reverse?.price != null && reverse.price > 0 ? reverse.price : null;

  return {
    id: row.cardId,
    name: row.cardName,
    number: row.cardNumber || '',
    rarity: row.rarity || undefined,
    marketPrice,
    reverseMarketPrice,
    hasPriceData: marketPrice != null,
    priceSource: primary?.priceSource ?? null,
    priceDate: primary?.priceDate ?? null,
    images: {
      small: row.imageSmall || row.imageLarge || '',
      large: row.imageLarge || row.imageSmall || '',
    },
    set: {
      id: setMeta.id,
      name: setMeta.name,
      releaseDate: setMeta.releaseDate,
      total: setMeta.total,
    },
    finishes: row.slots.map((s) => ({
      slotId: s.slotId,
      role: s.role,
      finish: s.finish,
      catalogKey: s.catalogKey,
      label: finishLabel(s.catalogKey ?? s.finish),
      price: s.price,
      priceDate: s.priceDate,
      priceSource: s.priceSource,
      quote: s.quote,
    })),
  };
};

export const getCardMarketPrice = (card: SetCardDto): number | null => card.marketPrice;

/** Scope slots for a set's cards: the same derivation the client runs on the same payload. */
export const scopeSlotsFromCards = (cards: SetCardDto[]): ScopeSlot[] =>
  slotsFromCatalogCards(
    cards.map((card) => ({
      id: card.id,
      rarity: card.rarity ?? null,
      finishes: card.finishes,
      marketPrice: card.marketPrice,
      reverseMarketPrice: card.reverseMarketPrice,
    }))
  );

export interface SetSummaryResult {
  setId: string;
  setName: string;
  releaseDate: string;
  /** Catalog cards in the set (numbered-checklist slots). */
  totalCards: number;
  wishlistCount: number;

  /** The scope every figure below is computed under, unless its name says otherwise. */
  scope: SetScope & { label: string; matching: ScopeMatching };
  requiredCount: number;
  ownedCount: number;
  missingCount: number;
  completionPct: number;
  /** Extra copies beyond the first in owned slots. */
  duplicateCopies: number;
  valueCents: number;
  ownedValueCents: number;
  missingCostCents: number;
  pricedSlotCount: number;
  unpricedSlotCount: number;
  missingUnpricedCount: number;
  /** Priced slots over required slots, 0–100. */
  slotCoveragePct: number;
  /** False when a missing slot has no price: the cost is then a floor. */
  costIsComplete: boolean;
  byRole: Partial<Record<SlotRole, ScopeTotals>>;

  /** Dollar mirrors of the scope figures (same scope on every line). */
  setValue: number;
  ownedValue: number;
  missingValue: number;
  costToComplete: number;

  /** Numbered-checklist value, whatever the scope. */
  checklistValue: number;
  /** Master-set value (every catalog slot), whatever the scope. */
  masterSetValue: number;
  /** Reverse-holo slots in the catalog and the value of the priced ones. */
  reverseHoloCount: number;
  reverseHoloPricedCount: number;
  reverseHoloValue: number;
  /** Missing reverse-holo cost and owned reverse count within the scope. */
  missingReverseValue: number;
  ownedReverseCount: number;

  /** Numbered cards with a price, over totalCards. */
  pricedCardCount: number;
  priceCoveragePct: number;
  marketSyncCount: number;
  catalogPriceCount: number;
}

export interface SetSummaryOptions {
  /** Card IDs for which the reverse-holo finish is owned. */
  ownedReverseIds?: Set<string>;
  /** Legacy switch: asks for the master set when no scope is given. */
  includeReverseInCost?: boolean;
  /** Scope to report under. Defaults to the numbered checklist. */
  scope?: SetScope;
}

/**
 * Completion, value, cost and coverage for a set under one scope. Value,
 * owned value and cost to complete always use the same slots, so with
 * nothing owned and every slot priced, cost to complete equals value.
 */
export const computeSetSummary = (
  cards: SetCardDto[],
  ownedIds: Set<string>,
  wishlistIds: Set<string>,
  options: SetSummaryOptions = {}
): SetSummaryResult => {
  const setMeta = cards[0]?.set;
  const scope =
    options.scope ??
    (options.includeReverseInCost === true || options.ownedReverseIds !== undefined
      ? MASTER_SCOPE
      : NUMBERED_SCOPE);

  const lots: ScopeLot[] = [];
  for (const cardId of ownedIds) lots.push({ cardId, finish: null, quantity: 1 });
  for (const cardId of options.ownedReverseIds ?? []) {
    lots.push({ cardId, finish: 'reverseholofoil', quantity: 1 });
  }

  const slots = scopeSlotsFromCards(cards);
  const inScope = summarizeScope(slots, lots, scope);
  const numbered = summarizeScope(slots, lots, NUMBERED_SCOPE);
  const master = summarizeScope(slots, lots, MASTER_SCOPE);
  const reverseAll = master.byRole.reverse;
  const reverseInScope = inScope.byRole.reverse;

  let marketSyncCount = 0;
  let catalogPriceCount = 0;
  for (const card of cards) {
    if (card.marketPrice == null || !(card.marketPrice > 0)) continue;
    if (card.priceSource === 'market_sync') marketSyncCount++;
    else if (card.priceSource === 'tcgplayer_catalog') catalogPriceCount++;
  }

  const totalCards = cards.length;
  return {
    setId: setMeta?.id || '',
    setName: setMeta?.name || '',
    releaseDate: setMeta?.releaseDate || '',
    totalCards,
    wishlistCount: wishlistIds.size,

    scope: { ...scope, label: scopeLabel(scope), matching: matchingFor(scope) },
    requiredCount: inScope.required,
    ownedCount: inScope.owned,
    missingCount: inScope.missing,
    completionPct: inScope.completionPct,
    duplicateCopies: inScope.duplicateCopies,
    valueCents: inScope.valueCents,
    ownedValueCents: inScope.ownedValueCents,
    missingCostCents: inScope.missingCostCents,
    pricedSlotCount: inScope.pricedCount,
    unpricedSlotCount: inScope.unpricedCount,
    missingUnpricedCount: inScope.missingUnpricedCount,
    slotCoveragePct: inScope.coveragePct,
    costIsComplete: inScope.costIsComplete,
    byRole: inScope.byRole,

    setValue: centsToDollars(inScope.valueCents),
    ownedValue: centsToDollars(inScope.ownedValueCents),
    missingValue: centsToDollars(inScope.missingCostCents),
    costToComplete: centsToDollars(inScope.missingCostCents),

    checklistValue: centsToDollars(numbered.valueCents),
    masterSetValue: centsToDollars(master.valueCents),
    reverseHoloCount: reverseAll?.required ?? 0,
    reverseHoloPricedCount: reverseAll?.pricedCount ?? 0,
    reverseHoloValue: centsToDollars(reverseAll?.valueCents ?? 0),
    missingReverseValue: centsToDollars(reverseInScope?.missingCostCents ?? 0),
    ownedReverseCount: reverseInScope?.owned ?? 0,

    pricedCardCount: numbered.pricedCount,
    priceCoveragePct: totalCards > 0 ? (numbered.pricedCount / totalCards) * 100 : 0,
    marketSyncCount,
    catalogPriceCount,
  };
};

export type ValueHistoryRange = '1d' | '7d' | '30d' | '90d' | 'all';

export type SetValueHistoryRow = {
  date: string;
  setValue: number;
  cardsPriced: number;
};

/** Minimum catalog coverage and value share before a daily total is chart-worthy. */
const SET_VALUE_HISTORY_MIN_COVERAGE = 0.5;
const SET_VALUE_HISTORY_MIN_VALUE_RATIO = 0.25;

const RANGE_DAYS: Record<Exclude<ValueHistoryRange, 'all'>, number> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

/** Safety cap for "all" — unbounded price_history scans can stall the whole API. */
const ALL_RANGE_MAX_DAYS = 365 * 5;

/**
 * Drop leading days where only a handful of cards had prices (pre-sync noise).
 * Requires both enough cards priced and a total value near the series peak.
 */
export const trimUnreliableSetValueHistory = <T extends SetValueHistoryRow>(
  history: T[],
  totalCatalogCards?: number
): T[] => {
  if (history.length <= 1) return history;

  const peakPriced =
    totalCatalogCards && totalCatalogCards > 0
      ? totalCatalogCards
      : Math.max(...history.map((p) => p.cardsPriced));

  const peakValue = Math.max(...history.map((p) => p.setValue));
  if (peakPriced <= 0 || peakValue <= 0) return history;

  const minCards = Math.ceil(peakPriced * SET_VALUE_HISTORY_MIN_COVERAGE);
  const minValue = peakValue * SET_VALUE_HISTORY_MIN_VALUE_RATIO;

  const startIdx = history.findIndex((p) => p.cardsPriced >= minCards && p.setValue >= minValue);

  if (startIdx <= 0) return startIdx === -1 ? [] : history;
  return history.slice(startIdx);
};

const rangeToCutoff = (range: ValueHistoryRange, now: Date): string => {
  const days = range === 'all' ? ALL_RANGE_MAX_DAYS : RANGE_DAYS[range];
  const d = new Date(now.getTime());
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

interface CatalogCardRef {
  cardId: string;
  cardName: string;
  setName: string;
  cardNumber: string | null;
  rarity: string | null;
  tcgplayerProductId: string | null;
}

const buildCatalogMatchIndex = (catalogCards: CatalogCardRef[]) => {
  const byId = new Map<string, CatalogCardRef>();
  const bySetNameNumber = new Map<string, string>();
  const byCardNameNumber = new Map<string, string>();
  const byProductId = new Map<string, string>();

  for (const card of catalogCards) {
    byId.set(card.cardId, card);
    if (card.setName && card.cardNumber) {
      bySetNameNumber.set(`${normalizeSetKey(card.setName)}::${card.cardNumber}`, card.cardId);
    }
    if (card.cardName && card.cardNumber) {
      byCardNameNumber.set(`${normalizeSetKey(card.cardName)}::${card.cardNumber}`, card.cardId);
    }
    if (card.tcgplayerProductId) {
      byProductId.set(card.tcgplayerProductId, card.cardId);
    }
  }

  return { byId, bySetNameNumber, byCardNameNumber, byProductId };
};

const resolveHistoryRowToCatalogId = (
  row: {
    cardId: string;
    cardName: string;
    setName: string;
    cardNumber: string | null;
    tcgplayerProductId: string | null;
  },
  index: ReturnType<typeof buildCatalogMatchIndex>
): string | null => {
  if (index.byId.has(row.cardId)) return row.cardId;
  if (row.tcgplayerProductId && index.byProductId.has(row.tcgplayerProductId)) {
    return index.byProductId.get(row.tcgplayerProductId)!;
  }
  if (row.setName && row.cardNumber) {
    const hit = index.bySetNameNumber.get(`${normalizeSetKey(row.setName)}::${row.cardNumber}`);
    if (hit) return hit;
  }
  if (row.cardName && row.cardNumber) {
    const hit = index.byCardNameNumber.get(`${normalizeSetKey(row.cardName)}::${row.cardNumber}`);
    if (hit) return hit;
  }
  return null;
};

export interface SetHistoryRow {
  cardId: string;
  cardName: string;
  setName: string;
  cardNumber: string | null;
  tcgplayerProductId: string | null;
  rarity: string | null;
  date: string;
  marketPrice: number;
  subTypeName: string;
  variantKey: string;
}

type HistoryCatalogCard = CatalogCardRef & { slots: CatalogSlotDef[] };

/** The slot of a card that a market row prices, or null when it prices none of them. */
const slotForMarketRow = (
  defs: CatalogSlotDef[],
  subTypeName: string,
  variantKey: string
): CatalogSlotDef | null => {
  const finish = marketRowFinish(subTypeName, variantKey);
  if (finish === 'reverseholofoil') {
    return (
      defs.find((d) => d.role === 'reverse') ??
      defs.find((d) => isReverseFinishKey(d.finish)) ??
      null
    );
  }
  if (needsExactFinish(defs)) {
    return defs.find((d) => d.role !== 'reverse' && d.finish === finish) ?? null;
  }
  const primary = defs.find((d) => d.role === 'primary');
  return primary && !isReverseFinishKey(primary.finish) ? primary : null;
};

/**
 * One observation per slot per day from the set's raw price rows, by the same
 * finish rules as today's quotes: when several rows price a slot on one day,
 * the best finish for the rarity wins, then the higher quote.
 */
export const collectSlotObservations = (
  cards: HistoryCatalogCard[],
  historyRows: SetHistoryRow[]
): SlotObservation[] => {
  const catalogIndex = buildCatalogMatchIndex(cards);
  const cardById = new Map(cards.map((c) => [c.cardId, c]));
  const best = new Map<string, Map<string, { price: number; priority: number }>>();

  for (const row of historyRows) {
    if (!(row.marketPrice > 0)) continue;
    const catalogId = resolveHistoryRowToCatalogId(row, catalogIndex);
    const card = catalogId ? cardById.get(catalogId) : undefined;
    if (!card) continue;
    const slot = slotForMarketRow(card.slots, row.subTypeName, row.variantKey);
    if (!slot) continue;

    const priority =
      slot.role === 'primary' && !needsExactFinish(card.slots)
        ? variantPriority(card.rarity ?? row.rarity, row.subTypeName, row.variantKey)
        : 0;
    let byDate = best.get(slot.slotId);
    if (!byDate) {
      byDate = new Map();
      best.set(slot.slotId, byDate);
    }
    const existing = byDate.get(row.date);
    if (
      !existing ||
      priority < existing.priority ||
      (priority === existing.priority && row.marketPrice > existing.price)
    ) {
      byDate.set(row.date, { price: row.marketPrice, priority });
    }
  }

  const observations: SlotObservation[] = [];
  for (const [slotId, byDate] of best) {
    for (const [date, point] of byDate) {
      const priceCents = dollarsToCents(point.price);
      if (priceCents != null) observations.push({ slotId, date, priceCents });
    }
  }
  return observations;
};

const scopeSlotsFromRows = (rows: SetCatalogRow[]): ScopeSlot[] =>
  slotsFromCatalogCards(
    rows.map((row) => ({
      id: row.cardId,
      rarity: row.rarity,
      finishes: row.slots.map((s) => ({
        slotId: s.slotId,
        role: s.role,
        finish: s.finish,
        price: s.price,
      })),
    }))
  );

const loadSetSlotObservations = async (
  setId: string,
  range: ValueHistoryRange,
  now: Date
): Promise<{ rows: SetCatalogRow[]; observations: SlotObservation[] }> => {
  // Today's slot prices come from the same quotes as the checklist, read at the history's own clock.
  const rows = await fetchSetCatalogRows(setId, { clock: { now: () => now } });
  if (rows.length === 0) return { rows, observations: [] };

  const where = await resolveSetMappingWhere(setId, rows[0].setName);
  const cutoff = rangeToCutoff(range, now);

  // card_mappings drives the join (see fetchMarketPricesForSet).
  const historyRows = await dbAll<SetHistoryRow>(
    `
    SELECT
      cm.cardId,
      cm.cardName,
      cm.setName,
      cm.cardNumber,
      cm.tcgplayerProductId,
      cm.rarity,
      ph.date,
      ph.marketPrice,
      COALESCE(ph.subTypeName, 'normal') as subTypeName,
      COALESCE(cm.variantKey, 'normal') as variantKey
    FROM card_mappings cm
    CROSS JOIN price_history ph ON ph.uniqueIdentifier = cm.uniqueIdentifier
    WHERE ${where.sql}
      AND ph.source IN ${PRICE_SOURCES}
      AND ph.marketPrice IS NOT NULL AND ph.marketPrice > 0
      AND cm.cardName NOT LIKE '%Binder%'
      AND ph.date >= ?
    `,
    [...where.params, cutoff]
  );

  return { rows, observations: collectSlotObservations(rows, historyRows) };
};

/**
 * Legacy daily series: every numbered card plus every reverse holo, each
 * carried forward from its last quote, so the sum grows as prices arrive.
 * Kept for clients that still read `setValue` / `cardsPriced`.
 */
export const growingMasterSeries = (
  slots: ScopeSlot[],
  observations: SlotObservation[]
): SetValueHistoryRow[] => {
  const roleBySlot = new Map<string, SlotRole>();
  for (const slot of slots) {
    if (slot.role === 'primary' || slot.role === 'reverse') roleBySlot.set(slot.slotId, slot.role);
  }
  const byDate = new Map<string, SlotObservation[]>();
  for (const o of observations) {
    if (!roleBySlot.has(o.slotId)) continue;
    const list = byDate.get(o.date);
    if (list) list.push(o);
    else byDate.set(o.date, [o]);
  }

  const last = new Map<string, number>();
  let totalCents = 0;
  let cardsPriced = 0;
  const result: SetValueHistoryRow[] = [];
  for (const date of [...byDate.keys()].sort()) {
    for (const o of byDate.get(date)!) {
      const previous = last.get(o.slotId);
      if (previous === undefined && roleBySlot.get(o.slotId) === 'primary') cardsPriced++;
      totalCents += o.priceCents - (previous ?? 0);
      last.set(o.slotId, o.priceCents);
    }
    result.push({ date, setValue: centsToDollars(totalCents), cardsPriced });
  }
  return result;
};

export const fetchSetValueHistory = async (
  setId: string,
  range: ValueHistoryRange = '30d',
  now: Date = new Date()
): Promise<SetValueHistoryRow[]> => {
  const { rows, observations } = await loadSetSlotObservations(setId, range, now);
  if (rows.length === 0) return [];
  return trimUnreliableSetValueHistory(
    growingMasterSeries(scopeSlotsFromRows(rows), observations),
    rows.length
  );
};

export interface SetScopeHistory {
  scope: SetScope & { label: string };
  range: ValueHistoryRange;
  /** Slots the scope asks for. */
  requiredCount: number;
  /** History of every slot in the scope, as one stable basket. */
  value: BasketHistory;
  /** History of the given missing slots as one stable basket; null when none were given. */
  completion: BasketHistory | null;
}

/**
 * Scope-aware price history. `value` follows every slot of the scope;
 * `completion` follows exactly the slots named in `basketSlotIds` (today's
 * missing slots), so it shows what that same basket cost on earlier days and
 * is not moved by cards bought since.
 */
const scopeHistoryFrom = (
  slots: ScopeSlot[],
  observations: SlotObservation[],
  range: ValueHistoryRange,
  scope: SetScope,
  basketSlotIds: string[] | null
): SetScopeHistory => {
  const inScope = slotsInScope(slots, scope);
  const wanted = basketSlotIds ? new Set(basketSlotIds) : null;
  return {
    scope: { ...scope, label: scopeLabel(scope) },
    range,
    requiredCount: inScope.length,
    value: stableBasketHistory(inScope, observations),
    completion: wanted
      ? stableBasketHistory(
          inScope.filter((s) => wanted.has(s.slotId)),
          observations
        )
      : null,
  };
};

export const fetchSetScopeHistory = async (
  setId: string,
  range: ValueHistoryRange,
  scope: SetScope,
  basketSlotIds: string[] | null,
  now: Date = new Date()
): Promise<SetScopeHistory> => {
  const { rows, observations } = await loadSetSlotObservations(setId, range, now);
  return scopeHistoryFrom(scopeSlotsFromRows(rows), observations, range, scope, basketSlotIds);
};

/** The daily market series One Piece history is read from; sold-listing rows are another measure. */
const ONE_PIECE_HISTORY_SOURCE = 'optcg';

/**
 * Scope-aware price history for a One Piece set, from the local catalog and
 * its daily price archive. Every print is a slot (see slotsFromPrints), with
 * the print's catalog id as the slot id, which is the id the set page uses.
 * Null when the local catalog holds no print of the set.
 */
export const fetchOnePieceScopeHistory = async (
  setId: string,
  range: ValueHistoryRange,
  scope: SetScope,
  basketSlotIds: string[] | null,
  now: Date = new Date()
): Promise<SetScopeHistory | null> => {
  const prints = await dbAll<{
    catalogId: string;
    cardSetId: string;
    cardImageId: string | null;
    cardName: string;
    rarity: string | null;
    marketPrice: number | null;
  }>(
    `SELECT catalogId, cardSetId, cardImageId, cardName, rarity, marketPrice
     FROM onepiece_catalog
     WHERE setId = ?`,
    [setId]
  );
  if (prints.length === 0) return null;

  // onepiece_catalog drives the join: each print is a primary-key probe into its history.
  const quotes = await dbAll<{ catalogId: string; date: string; marketPrice: number }>(
    `SELECT oph.catalogId, oph.date, oph.marketPrice
     FROM onepiece_catalog oc
     CROSS JOIN onepiece_price_history oph ON oph.catalogId = oc.catalogId
     WHERE oc.setId = ?
       AND oph.source = ?
       AND oph.marketPrice IS NOT NULL AND oph.marketPrice > 0
       AND oph.date >= ?`,
    [setId, ONE_PIECE_HISTORY_SOURCE, rangeToCutoff(range, now)]
  );

  const slots = slotsFromPrints(
    prints.map((p) => ({
      id: p.catalogId,
      number: p.cardSetId,
      rarity: p.rarity,
      price: p.marketPrice,
      variant: isVariantPrint({ number: p.cardSetId, imageId: p.cardImageId, name: p.cardName }),
      sortKey: p.cardImageId || p.catalogId,
    }))
  );
  const observations: SlotObservation[] = [];
  for (const q of quotes) {
    const priceCents = dollarsToCents(q.marketPrice);
    if (priceCents != null) {
      observations.push({ slotId: q.catalogId, date: q.date.slice(0, 10), priceCents });
    }
  }
  return scopeHistoryFrom(slots, observations, range, scope, basketSlotIds);
};
