import { Router, type Response } from 'express';
import { getDb } from '../db/database';
import type { OnePiecePrintRef } from '../pricing/observationStore';
import { logger } from '../utils/logger';
import { allDbRows, getDbRow } from '../utils/dbAsync';
import {
  getOptcgCatalog,
  getOptcgSet,
  getOptcgSetList,
} from '../services/providers/onePieceOptcgClient';
import { buildOnePieceCatalogId, isOnePieceCatalogId } from '../services/onePieceCatalogId';
import { enrichOnePieceApiCards } from '../services/onePiecePriceResolver';
import { mapRawToApiCard, mapRowToApiCard, OnePieceCatalogRow } from '../services/onePieceMapper';
import { rankOnePieceCatalog } from '../search/onePiece';
import { getCardQuotes, summarize, type QuoteClock } from '../pricing/quoteService';
import { marketInvalidationSeq } from '../services/moverSummaryService';

const router = Router();

/** Read at request time only; quote resolution below never reads the system clock itself. */
const REQUEST_CLOCK: QuoteClock = { now: () => new Date() };

/**
 * The market mark a search result shows: the same quote the card page resolves
 * for the print's default finish that day (GET /api/quotes/card/:id), with its
 * receipt reference. The Pokemon catalog query attaches the same shape.
 */
interface ResultMark {
  price: number | null;
  variantKey: string | null;
  kind: string;
  feed: string;
  freshness: string;
  observedDay: string | null;
  traceRef: string | null;
}

/** How long a resolved mark is reused within the same market day and import generation. */
const MARK_TTL_MS = 60 * 1000;
const MARK_CACHE_MAX = 20_000;
const markCache = new Map<string, { at: number; stamp: string; mark: ResultMark | null }>();

function toResultMark(summary: ReturnType<typeof summarize>): ResultMark {
  return {
    price: summary.price,
    variantKey: summary.finish,
    kind: summary.kind ?? 'market_mark',
    feed: summary.feed ?? '',
    freshness: summary.freshness ?? 'stale',
    observedDay: summary.observedDay,
    traceRef: summary.traceRef,
  };
}

/**
 * Attaches `marketQuote` to each result so a row's price, basis line and
 * receipt match the card page. Resolving a mark costs several reads per card,
 * so a mark is reused for a minute within the same market day and import
 * generation (the Pokemon catalog query does the same). When the price store
 * cannot be read the cards go out unmarked and the client falls back to the
 * record's own figure.
 */
async function attachResultMarks<T extends { id: string }>(
  cards: T[],
  clock: QuoteClock = REQUEST_CLOCK
): Promise<Array<T & { marketQuote?: ResultMark }>> {
  if (cards.length === 0) return cards;
  const instant = clock.now();
  const now = instant.getTime();
  const stamp = `${instant.toISOString().slice(0, 10)}|${marketInvalidationSeq()}`;
  const marks = new Map<string, ResultMark | null>();
  const pending = new Set<string>();
  for (const card of cards) {
    const hit = markCache.get(card.id);
    if (hit && hit.stamp === stamp && now - hit.at < MARK_TTL_MS) marks.set(card.id, hit.mark);
    else pending.add(card.id);
  }
  const missing = Array.from(pending);
  if (missing.length > 0) {
    try {
      const results = await getCardQuotes(
        missing.map((cardId) => ({
          game: 'onepiece' as const,
          cardId,
          purpose: 'market_mark' as const,
        })),
        clock
      );
      if (markCache.size + missing.length > MARK_CACHE_MAX) markCache.clear();
      missing.forEach((cardId, index) => {
        const result = results[index];
        const mark = result ? toResultMark(summarize(result)) : null;
        markCache.set(cardId, { at: now, stamp, mark });
        marks.set(cardId, mark);
      });
    } catch (error) {
      logger.warn('One Piece search marks unavailable; rows carry their record figures', {
        error: (error as Error).message,
      });
    }
  }
  return cards.map((card) => {
    const marketQuote = marks.get(card.id);
    return marketQuote ? { ...card, marketQuote } : card;
  });
}

/** The printing fields shown to a caller who must choose; the same shape `/api/quotes` uses. */
interface PrintLike {
  catalogId: string;
  cardImageId: string;
  cardSetId: string;
  name: string;
  set: { id: string; name: string };
}

type SettledPrint<T> =
  | { kind: 'print'; print: T }
  | { kind: 'ambiguous'; prints: T[] }
  | { kind: 'none' };

const AMBIGUOUS_PRINT = 'More than one printing carries this id. Ask by catalog id.';

/** Catalog id order, one entry per catalog id. */
function uniqueByCatalogId<T extends { catalogId: string }>(cards: T[]): T[] {
  const seen = new Set<string>();
  return [...cards]
    .sort((a, b) => (a.catalogId < b.catalogId ? -1 : a.catalogId > b.catalogId ? 1 : 0))
    .filter((card) => (seen.has(card.catalogId) ? false : (seen.add(card.catalogId), true)));
}

/**
 * Which printing an id that is not a catalog id names. Only the catalog id is
 * unique per printing: an image id names a printing when exactly one carries
 * it, and a card number names one only when it has a single printing.
 * Anything else is an ambiguity the caller resolves by catalog id. Price
 * never decides.
 */
function settlePrint<T extends { cardImageId: string }>(id: string, prints: T[]): SettledPrint<T> {
  if (prints.length === 0) return { kind: 'none' };
  const carriers = prints.filter((print) => print.cardImageId === id);
  if (carriers.length === 1) return { kind: 'print', print: carriers[0] };
  if (carriers.length > 1) return { kind: 'ambiguous', prints: carriers };
  return prints.length === 1 ? { kind: 'print', print: prints[0] } : { kind: 'ambiguous', prints };
}

function respondAmbiguous(res: Response, requestedId: string, prints: PrintLike[]) {
  const candidates: OnePiecePrintRef[] = prints.map((print) => ({
    catalogId: print.catalogId,
    cardImageId: print.cardImageId,
    cardSetId: print.cardSetId,
    cardName: print.name,
    setId: print.set.id,
    setName: print.set.name,
  }));
  return res
    .status(409)
    .json({ error: AMBIGUOUS_PRINT, cardId: requestedId, ambiguous: true, candidates });
}

router.get('/onepiece', async (req, res) => {
  try {
    const { query, setId, limit = '500' } = req.query;

    if (!query || typeof query !== 'string' || query.trim().length < 2) {
      return res
        .status(400)
        .json({ error: 'Query parameter with at least 2 characters is required.' });
    }

    const sanitizedQuery = query.trim();
    const normalizedSetId =
      typeof setId === 'string' && setId.trim().length > 0 ? setId.trim() : undefined;
    const searchLimit = Math.min(Math.max(parseInt(limit as string, 10) || 500, 1), 3000);

    const { cards: allCards, origin } = await getOptcgCatalog();
    // Closest first: the print a code names, then names, then crews. Each card says
    // how it matched so a client re-sorting by price can still keep exact prints first.
    let matches = rankOnePieceCatalog(allCards, sanitizedQuery);

    if (normalizedSetId) {
      matches = matches.filter(
        ({ card: c }) =>
          c.set_id === normalizedSetId ||
          c.set_name.toLowerCase().includes(normalizedSetId.toLowerCase())
      );
    }

    const apiCards = matches.map(({ card, match }) => ({
      ...mapRawToApiCard(card),
      searchMatch: match,
    }));
    const cards = await attachResultMarks(
      await enrichOnePieceApiCards(apiCards.slice(0, searchLimit))
    );

    logger.info(
      `One Piece search: ${cards.length}/${apiCards.length} results for "${sanitizedQuery}" (${allCards.length} catalog)`
    );

    res.json({
      data: cards,
      count: cards.length,
      totalMatches: apiCards.length,
      catalogSize: allCards.length,
      source:
        origin.kind === 'provider'
          ? 'optcg_full_catalog_tcgplayer_enriched'
          : 'local_catalog_tcgplayer_enriched',
      catalog: origin,
    });
  } catch (error) {
    logger.error('One Piece card search failed:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

router.get('/onepiece/sets', async (_req, res) => {
  try {
    const { sets: liveSets, origin } = await getOptcgSetList();
    const db = getDb();
    const localCounts = await allDbRows<{ setId: string; cardCount: number }>(
      db,
      `SELECT setId, COUNT(*) AS cardCount FROM onepiece_catalog GROUP BY setId`
    );
    const countMap = new Map(localCounts.map((r) => [r.setId, r.cardCount]));

    res.json({
      data: liveSets.map((s) => ({
        id: s.set_id,
        name: s.set_name,
        total: countMap.get(s.set_id),
      })),
      count: liveSets.length,
      source: origin.kind === 'provider' ? 'optcg_live' : 'local_catalog',
      catalog: origin,
    });
  } catch (error) {
    logger.error('One Piece sets fetch failed:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

router.get('/onepiece/stats', async (_req, res) => {
  try {
    const { cards, origin } = await getOptcgCatalog();
    res.json({
      totalCards: cards.length,
      catalog: origin,
      sources: {
        note: 'Includes booster sets, starter decks, promos, and Don!! cards from OPTCG bulk endpoints',
      },
    });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

router.get('/onepiece/card/:catalogId', async (req, res) => {
  try {
    const catalogId = decodeURIComponent(req.params.catalogId);

    if (isOnePieceCatalogId(catalogId)) {
      const db = getDb();
      const row = await getDbRow<OnePieceCatalogRow>(
        db,
        `SELECT
          oc.*,
          latest.marketPrice AS latestMarketPrice,
          latest.inventoryPrice AS latestInventoryPrice
         FROM onepiece_catalog oc
         LEFT JOIN (
           SELECT oph1.catalogId, oph1.marketPrice, oph1.inventoryPrice
           FROM onepiece_price_history oph1
           INNER JOIN (
             SELECT catalogId, MAX(date) AS maxDate
             FROM onepiece_price_history
             GROUP BY catalogId
           ) latest_dates
             ON oph1.catalogId = latest_dates.catalogId AND oph1.date = latest_dates.maxDate
         ) latest ON oc.catalogId = latest.catalogId
         WHERE oc.catalogId = ?`,
        [catalogId]
      );

      if (row) {
        const enriched = await enrichOnePieceApiCards([mapRowToApiCard(row)]);
        return res.json({ data: enriched[0], source: 'local_database_tcgplayer_enriched' });
      }

      const { cards: allCards } = await getOptcgCatalog();
      const live = allCards.find((c) => buildOnePieceCatalogId(c) === catalogId);
      if (live) {
        const enriched = await enrichOnePieceApiCards([mapRawToApiCard(live)]);
        return res.json({ data: enriched[0], source: 'optcg_full_catalog_tcgplayer_enriched' });
      }
    }

    // Not a catalog id: an image id (OP05-119_p1) or a card number (OP05-119).
    const requestedId = catalogId;
    const db = getDb();
    const rows = await allDbRows<OnePieceCatalogRow>(
      db,
      `SELECT oc.*,
          latest.marketPrice AS latestMarketPrice,
          latest.inventoryPrice AS latestInventoryPrice
       FROM onepiece_catalog oc
       LEFT JOIN (
         SELECT oph1.catalogId, oph1.marketPrice, oph1.inventoryPrice
         FROM onepiece_price_history oph1
         INNER JOIN (
           SELECT catalogId, MAX(date) AS maxDate FROM onepiece_price_history GROUP BY catalogId
         ) latest_dates ON oph1.catalogId = latest_dates.catalogId AND oph1.date = latest_dates.maxDate
       ) latest ON oc.catalogId = latest.catalogId
       WHERE oc.cardSetId = ?
          OR oc.cardSetId IN (SELECT cardSetId FROM onepiece_catalog WHERE cardImageId = ?)
       ORDER BY oc.catalogId ASC`,
      [requestedId, requestedId]
    );

    if (rows.length > 0) {
      const prints = uniqueByCatalogId(rows.map((row) => mapRowToApiCard(row)));
      const settled = settlePrint(requestedId, prints);
      if (settled.kind === 'ambiguous') return respondAmbiguous(res, requestedId, settled.prints);
      if (settled.kind === 'print') {
        const variants = await enrichOnePieceApiCards(prints);
        return res.json({
          data: variants.find((card) => card.catalogId === settled.print.catalogId),
          variants,
          source: 'local_database_tcgplayer_enriched',
        });
      }
    }

    const { cards: allCards } = await getOptcgCatalog();
    const cardSetIds = new Set([
      requestedId,
      ...allCards.filter((c) => c.card_image_id === requestedId).map((c) => c.card_set_id),
    ]);
    const livePrints = uniqueByCatalogId(
      allCards.filter((c) => cardSetIds.has(c.card_set_id)).map((raw) => mapRawToApiCard(raw))
    );
    const liveSettled = settlePrint(requestedId, livePrints);
    if (liveSettled.kind === 'none') {
      return res.status(404).json({ error: 'Card not found', catalogId: requestedId });
    }
    if (liveSettled.kind === 'ambiguous') {
      return respondAmbiguous(res, requestedId, liveSettled.prints);
    }
    const liveVariants = await enrichOnePieceApiCards(livePrints);
    res.json({
      data: liveVariants.find((card) => card.catalogId === liveSettled.print.catalogId),
      variants: liveVariants,
      source: 'optcg_full_catalog_tcgplayer_enriched',
    });
  } catch (error) {
    logger.error(`One Piece card fetch failed for ${req.params.catalogId}:`, error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

router.get('/onepiece/set/:setId', async (req, res) => {
  try {
    const setId = decodeURIComponent(req.params.setId);
    const { cards: rawCards, origin } = await getOptcgSet(setId);
    const cards = await enrichOnePieceApiCards(rawCards.map((raw) => mapRawToApiCard(raw)));

    res.json({
      data: cards,
      count: cards.length,
      source:
        origin.kind === 'provider'
          ? 'optcg_live_tcgplayer_enriched'
          : 'local_catalog_tcgplayer_enriched',
      catalog: origin,
    });
  } catch (error) {
    logger.error(`One Piece set cards fetch failed for ${req.params.setId}:`, error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

export default router;
