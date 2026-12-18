import { Router, Request, Response } from 'express';
import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import {
  generateUniqueIdentifier,
  findCardByDetails,
  findExactCardByDetails,
  getCardPriceHistory,
  getCardPriceHistoryForProduct,
} from '../services/cardIdentifier';
import { maybeRecoverStalePrices } from '../services/dataFetcher';
import { getOnePiecePriceHistory } from '../services/onePiecePriceHistoryService';
import { getRawTopMovers } from '../services/rawTopMovers';
import { describeHistory } from '../pricing/historyAnnotations';

// Type definitions for database query results
interface PriceHistoryRow {
  productId: number;
  date: string;
  price: number;
  subTypeName: string;
  productName: string;
  groupName: string;
  source: string;
  lowPrice?: number;
  highPrice?: number;
  marketPrice?: number;
  volume?: number;
}

interface SearchResultRow {
  productId: number;
  productName: string;
  groupName: string;
  latestDate: string;
  avgPrice: number;
  minPrice: number;
  maxPrice: number;
  dataPoints: number;
  source: string;
}

interface PriceComparisonRow {
  period: string;
  avgPrice: number;
  minPrice: number;
  maxPrice: number;
  dataPoints: number;
}

interface PriceSnapshotRow {
  date: string;
  totalCards: number;
  avgPrice: number;
  medianPrice: number;
  totalVolume: number;
  topGainers: string;
  topLosers: string;
}

interface TrendAnalysisRow {
  date: string;
  totalCards: number;
  avgPrice: number;
  expensiveCards: number;
  cheapCards: number;
  groupName: string;
}

const router = Router();

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const TOP_MOVERS_TTL_MS = 10 * 60 * 1000;

// Get price history for a specific card using card details
router.get('/card', (req: Request, res: Response): void => {
  maybeRecoverStalePrices();
  const { cardName, setId, cardNumber, variant = 'normal' } = req.query;

  if (!cardName || !setId) {
    res.status(400).json({
      error: 'cardName and setId are required query parameters.',
    });
    return;
  }

  const safeCardName = String(cardName).trim();
  const safeSetId = String(setId).trim();
  const safeCardNumber = cardNumber ? String(cardNumber).trim() : undefined;
  const safeVariant = String(variant).trim();

  // Generate unique identifier
  const uniqueIdentifier = generateUniqueIdentifier(
    safeSetId,
    safeCardNumber,
    safeCardName,
    safeVariant
  );

  // Get price history using the unique identifier
  getCardPriceHistory(uniqueIdentifier)
    .then((priceHistory) => {
      if (priceHistory.length === 0) {
        res.status(404).json({
          message: 'No price history found for the specified card',
          uniqueIdentifier,
        });
        return;
      }

      res.json({
        uniqueIdentifier,
        cardDetails: {
          cardName: safeCardName,
          setId: safeSetId,
          cardNumber: safeCardNumber,
          variant: safeVariant,
        },
        priceHistory,
      });
    })
    .catch((err) => {
      logger.error('Price history query failed', { error: err.message });
      res.status(500).json({
        error: 'Database error fetching price history.',
      });
    });
});

// Enhanced match endpoint with better card identification
router.get('/match', (req: Request, res: Response): void => {
  const { cardName, setName, cardNumber, setId, variant = 'normal', productId } = req.query;
  const db = getDb();

  if (!cardName || (!setName && !setId)) {
    res.status(400).json({
      error: 'cardName and either setName or setId are required query parameters.',
    });
    return;
  }

  const safeCardName = String(cardName).trim();
  const safeSetName = setName ? String(setName).trim() : '';
  const safeSetId = setId
    ? String(setId).trim()
    : safeSetName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const safeCardNumber = cardNumber ? String(cardNumber).trim() : undefined;
  const safeVariant = String(variant).trim();
  const safeProductId = productId ? String(productId).trim() : undefined;

  // First try to find using our card mappings
  findCardByDetails(safeCardName, safeSetId, safeCardNumber, undefined, safeVariant, safeProductId)
    .then((mapping) => {
      if (mapping) {
        // Prefer UID-scoped history so shared productIds cannot bleed across prints.
        return getCardPriceHistory(mapping.uniqueIdentifier).then(async (byUid) => {
          let priceHistory = byUid;
          if (priceHistory.length === 0 && mapping.productId) {
            priceHistory = await getCardPriceHistoryForProduct(mapping.productId, safeVariant, {
              setName: mapping.setName,
              uniqueIdentifier: mapping.uniqueIdentifier,
            });
          }
          return {
            matchedProduct: {
              productId: mapping.productId,
              productName: mapping.cardName,
              groupName: mapping.setName,
              uniqueIdentifier: mapping.uniqueIdentifier,
              variant: mapping.variantKey || safeVariant,
            },
            priceHistory,
          };
        });
      }
      return fallbackMatch(safeCardName, safeSetName, safeCardNumber, db);
    })
    .then((result) => {
      res.json(result);
    })
    .catch((err) => {
      res.status(500).json({
        error: 'Database error during card matching.',
        details: err.message,
      });
    });
});

// New endpoint specifically for getting price history by card details
router.get('/history', async (req: Request, res: Response) => {
  const {
    cardId,
    cardName,
    setName,
    cardNumber,
    setId,
    rarity,
    productId,
    variant = 'normal',
  } = req.query;

  if (!cardName || !setName) {
    return res.status(400).json({ error: 'cardName and setName are required.' });
  }

  try {
    const safeCardName = String(cardName);
    const safeSetName = String(setName);
    const safeSetId = String(setId || setName);
    const safeCardNumber = cardNumber ? String(cardNumber) : '';
    const safeVariant = String(variant || 'normal');
    const safeCardId = cardId ? String(cardId) : undefined;

    const exactCard = await findExactCardByDetails({
      cardId: safeCardId,
      // Never pass productId into exact identity lookup — stale main-set SKUs
      // previously excluded Trainer Gallery rows and fell through to #68 history.
      cardName: safeCardName,
      setId: safeSetId,
      cardNumber: safeCardNumber || undefined,
      variantKey: safeVariant,
    });

    if (exactCard) {
      // Prefer uniqueIdentifier history first. Looking up by productId alone
      // stitches main-set series onto Trainer Gallery cards when TCGdex remaps
      // them onto the wrong shared TCGPlayer SKU.
      let priceHistory: Awaited<ReturnType<typeof getCardPriceHistory>> = await getCardPriceHistory(
        exactCard.uniqueIdentifier
      );
      if (priceHistory.length === 0 && exactCard.productId) {
        priceHistory = await getCardPriceHistoryForProduct(exactCard.productId, safeVariant, {
          setName: exactCard.setName,
          uniqueIdentifier: exactCard.uniqueIdentifier,
        });
      }

      const described = await describeHistory(
        priceHistory,
        { cardId: exactCard.cardId, variantKey: exactCard.variantKey || safeVariant },
        { now: () => new Date() }
      );
      return res.json({
        priceHistory: described.priceHistory,
        productId: exactCard.productId,
        uniqueIdentifier: exactCard.uniqueIdentifier,
        variant: exactCard.variantKey || safeVariant,
        quote: described.quote?.quote ?? null,
        receipt: described.quote?.receipt ?? null,
      });
    }

    const card = await findCardByDetails(
      safeCardName,
      safeSetId,
      safeCardNumber,
      rarity ? String(rarity) : undefined,
      safeVariant,
      // productId is a soft hint inside findCardByDetails (rejected on number mismatch).
      productId ? String(productId) : undefined
    );

    if (card) {
      let priceHistory: Awaited<ReturnType<typeof getCardPriceHistory>> = await getCardPriceHistory(
        card.uniqueIdentifier
      );
      if (priceHistory.length === 0 && card.productId) {
        priceHistory = await getCardPriceHistoryForProduct(card.productId, safeVariant, {
          setName: card.setName,
          uniqueIdentifier: card.uniqueIdentifier,
        });
      }

      if (priceHistory.length === 0) {
        return res.status(404).json({
          message: 'No exact price history found for this card variant.',
          strictMatching: true,
        });
      }
      const described = await describeHistory(
        priceHistory,
        { cardId: card.cardId, variantKey: card.variantKey || safeVariant },
        { now: () => new Date() }
      );
      return res.json({
        priceHistory: described.priceHistory,
        productId: card.productId,
        uniqueIdentifier: card.uniqueIdentifier,
        variant: card.variantKey || safeVariant,
        quote: described.quote?.quote ?? null,
        receipt: described.quote?.receipt ?? null,
      });
    }

    return res.status(404).json({
      message: 'No exact price history found for this card.',
      strictMatching: true,
      searched: {
        cardName: safeCardName,
        setName: safeSetName,
        setId: safeSetId,
        cardNumber: safeCardNumber || null,
        variant: safeVariant,
      },
    });
  } catch (error) {
    logger.error('Error fetching price history:', error);
    res.status(500).json({ error: 'Failed to fetch price history.' });
  }
});

// Fallback matching function for cards not in our mapping system
const fallbackMatch = (
  cardName: string,
  setName: string,
  cardNumber: string | undefined,
  db: any
) => {
  return new Promise((resolve, reject) => {
    const findProductSql = `
      SELECT 
        productId, 
        productName, 
        groupName
      FROM price_history
      WHERE 
        (productName LIKE ? OR productName LIKE ?)
        AND groupName LIKE ?
        AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
      GROUP BY productId, productName, groupName
      ORDER BY
        CASE WHEN groupName = ? THEN 0 ELSE 1 END,
        CASE WHEN ? IS NOT NULL AND productName LIKE '%' || ? || '%' THEN 0 ELSE 1 END,
        CASE WHEN groupName LIKE ? THEN 0 ELSE 1 END,
        COUNT(productId) DESC
      LIMIT 1;
    `;

    const cardNamePattern = `%${cardName}%`;
    const cardNameWithNumberPattern = cardNumber
      ? `%${cardName}%(${cardNumber})%`
      : cardNamePattern;
    const setNamePattern = `%${setName}%`;

    const params = [
      cardNamePattern,
      cardNameWithNumberPattern,
      setNamePattern,
      setName,
      cardNumber,
      cardNumber,
      setNamePattern,
    ];

    db.get(findProductSql, params, (err: any, row: any) => {
      if (err) {
        reject(err);
        return;
      }
      if (!row) {
        resolve({
          message: 'No matching product found for the given criteria.',
          searchCriteria: { cardName, setName, cardNumber },
        });
        return;
      }

      const matchedProduct = row as { productId: number; productName: string; groupName: string };

      const historySql =
        "SELECT * FROM price_history WHERE productId = ? AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback') ORDER BY date ASC";
      db.all(historySql, [matchedProduct.productId], (historyErr: any, rows: any) => {
        if (historyErr) {
          reject(historyErr);
          return;
        }
        resolve({
          matchedProduct: {
            productId: matchedProduct.productId,
            productName: matchedProduct.productName,
            groupName: matchedProduct.groupName,
          },
          priceHistory: rows || [],
        });
      });
    });
  });
};

// One Piece price history — prefers TCGPlayer when OPTCG data is stale
router.get('/onepiece/:catalogId', async (req: Request, res: Response): Promise<void> => {
  const catalogId = decodeURIComponent(req.params.catalogId);
  const days = req.query.days ? parseInt(req.query.days as string, 10) : undefined;

  if (days != null && (Number.isNaN(days) || days < 1)) {
    res.status(400).json({ error: 'Invalid days parameter' });
    return;
  }

  try {
    const result = await getOnePiecePriceHistory(catalogId, days);
    if (!result) {
      res.status(404).json({ error: 'Card not found', catalogId });
      return;
    }

    if (result.priceHistory.length === 0) {
      res.status(404).json({
        message: 'No price history found for this card yet.',
        catalogId,
      });
      return;
    }

    res.json({
      catalogId: result.catalogId,
      priceSource: result.priceSource,
      currentPrice: result.currentPrice,
      priceHistory: result.priceHistory.map((point) => ({
        date: point.date,
        price: point.price,
        source: point.source,
      })),
    });
  } catch (error) {
    logger.error(`One Piece price history failed for ${catalogId}:`, error);
    res.status(500).json({ error: (error as Error).message });
  }
});

// Hobby capital rotation across era / finish / special cohorts
router.get('/money-flow', async (req: Request, res: Response) => {
  const requestedDays = parseInt(req.query.days as string, 10) || 7;
  const days = requestedDays === 90 ? 90 : requestedDays === 30 ? 30 : 7;
  // Only a missing game means Pokémon; anything else unrecognised is answered as unsupported.
  const rawGame = req.query.game;
  const game = rawGame == null || rawGame === '' ? 'pokemon' : String(rawGame);
  try {
    const { getMoneyFlow, ensureMarketWarm } = await import('../services/moneyFlowService');
    const payload = await getMoneyFlow(days, { game });
    // Queued behind this window: the others are built before anyone asks for them.
    void ensureMarketWarm();
    if (payload.market.status === 'computing') {
      // Nothing complete to serve yet: say so, and let the client come back.
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', '3');
      res.status(202).json(payload);
      return;
    }
    // Always revalidate (the body carries its data version); a cached copy may stand in on errors.
    res.setHeader(
      'Cache-Control',
      `public, max-age=0, must-revalidate, stale-if-error=${Math.floor(TOP_MOVERS_TTL_MS / 1000)}`
    );
    res.json(payload);
  } catch (error) {
    logger.error('Money flow query failed', { error: (error as Error).message });
    res.status(500).json({ error: (error as Error).message });
  }
});

// Get top movers (cards with the biggest price changes over a period)
router.get('/top-movers', async (req: Request, res: Response) => {
  const requestedDays = parseInt(req.query.days as string, 10) || 7;
  const requestedLimit = parseInt(req.query.limit as string, 10) || 20;
  const requestedFloor = Number.parseFloat(req.query.minPrice as string);
  const limit = Math.min(Math.max(requestedLimit, 1), 50);
  try {
    const { normalizeMoverWindow, unsupportedMoversResponse } = await import(
      '../services/moverSummaryService'
    );
    const { parseMoverGame } = await import('../services/moverFeeds');
    const days = normalizeMoverWindow(clampNumber(requestedDays, 1, 365));
    const game = parseMoverGame(req.query.game);
    const payload = game
      ? await getRawTopMovers(days, limit, {
          game,
          minPrice: Number.isFinite(requestedFloor) && requestedFloor > 0 ? requestedFloor : null,
        })
      : unsupportedMoversResponse(String(req.query.game), 'raw', days, new Date());
    void (await import('../services/moneyFlowService')).ensureMarketWarm();
    if (payload.market.status === 'computing') {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', '3');
      res.status(202).json(payload);
      return;
    }
    res.setHeader(
      'Cache-Control',
      `public, max-age=0, must-revalidate, stale-if-error=${Math.floor(TOP_MOVERS_TTL_MS / 1000)}`
    );
    res.json(payload);
  } catch (error) {
    logger.error('Top movers query failed', { error: (error as Error).message });
    res.status(500).json({ error: (error as Error).message });
  }
});

// PSA 10 slab movers (graded_price_history) — must stay before /:productId
router.get('/top-slab-movers', async (req: Request, res: Response) => {
  const requestedDays = parseInt(req.query.days as string, 10) || 7;
  const requestedLimit = parseInt(req.query.limit as string, 10) || 20;
  const requestedFloor = Number.parseFloat(req.query.minPrice as string);
  const limit = Math.min(Math.max(requestedLimit, 1), 50);
  try {
    const { getSlabTopMovers } = await import('../services/slabTopMovers');
    const { normalizeMoverWindow, unsupportedMoversResponse } = await import(
      '../services/moverSummaryService'
    );
    const { parseMoverGame } = await import('../services/moverFeeds');
    const days = normalizeMoverWindow(clampNumber(requestedDays, 1, 365));
    const game = parseMoverGame(req.query.game);
    const payload = game
      ? await getSlabTopMovers(days, limit, {
          game,
          minPrice: Number.isFinite(requestedFloor) && requestedFloor > 0 ? requestedFloor : null,
        })
      : unsupportedMoversResponse(String(req.query.game), 'psa10', days, new Date());
    void (await import('../services/moneyFlowService')).ensureMarketWarm();
    if (payload.market.status === 'computing') {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', '3');
      res.status(202).json(payload);
      return;
    }
    res.setHeader(
      'Cache-Control',
      `public, max-age=0, must-revalidate, stale-if-error=${Math.floor(TOP_MOVERS_TTL_MS / 1000)}`
    );
    res.json(payload);
  } catch (error) {
    logger.error('Slab top movers query failed', { error: (error as Error).message });
    res.status(500).json({ error: (error as Error).message });
  }
});

// Get price history for a specific product
router.get('/:productId', (req: Request, res: Response) => {
  const { productId } = req.params;
  const { days } = req.query;
  const db = getDb();

  let sql =
    "SELECT * FROM price_history WHERE productId = ? AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')";
  const params: any[] = [productId];

  if (days) {
    const daysNum = parseInt(days as string, 10);
    if (isNaN(daysNum) || daysNum < 1) {
      res.status(400).json({ error: 'Invalid days parameter' });
      return;
    }
    sql += ' AND date >= date("now", ?)';
    params.push(`-${daysNum} days`);
  }

  sql += ' ORDER BY date ASC';

  db.all(sql, params, (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ data: rows as PriceHistoryRow[] });
  });
});

// Search for cards by name with price history summary
router.get('/search/:cardName', (req: Request, res: Response) => {
  const { cardName } = req.params;
  const { minPrice, maxPrice, sortBy = 'avgPrice' } = req.query;
  const db = getDb();

  let sql = `
    SELECT DISTINCT productId, productName, groupName, 
           MAX(date) as latestDate, 
           AVG(price) as avgPrice,
           MIN(price) as minPrice,
           MAX(price) as maxPrice,
           COUNT(*) as dataPoints,
           source
    FROM price_history 
    WHERE productName LIKE ?
      AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
  `;
  const params: any[] = [`%${cardName}%`];

  if (minPrice) {
    sql += ' AND price >= ?';
    params.push(minPrice as string);
  }

  if (maxPrice) {
    sql += ' AND price <= ?';
    params.push(maxPrice as string);
  }

  sql += ` GROUP BY productId, productName, groupName, source`;

  // Add sorting using whitelist mapping (never interpolate raw input)
  const orderMap: Record<string, string> = {
    avgPrice: 'avgPrice DESC',
    minPrice: 'minPrice DESC',
    maxPrice: 'maxPrice DESC',
    latestDate: 'latestDate DESC',
    dataPoints: 'dataPoints DESC',
  };
  const orderClause = orderMap[sortBy as string] || 'avgPrice DESC';
  sql += ` ORDER BY ${orderClause}`;

  sql += ' LIMIT 20';

  db.all(sql, params, (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ data: rows as SearchResultRow[] });
  });
});

// Get price comparison between two time periods
router.get('/compare/:productId', (req: Request, res: Response) => {
  const { productId } = req.params;
  const { outer, inner } = req.query; // e.g., "90" (outer window) and "7" (inner window) for days ago
  const db = getDb();

  const outerDays = clampNumber(parseInt(outer as string, 10) || 90, 2, 365);
  const innerDays = clampNumber(parseInt(inner as string, 10) || 7, 1, outerDays - 1);

  const sql = `
    SELECT 
      'outer' as period,
      AVG(price) as avgPrice,
      MIN(price) as minPrice,
      MAX(price) as maxPrice,
      COUNT(*) as dataPoints
    FROM price_history 
    WHERE productId = ? 
      AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
      AND date >= date('now', ?)
      AND date < date('now', ?)
    
    UNION ALL
    
    SELECT 
      'inner' as period,
      AVG(price) as avgPrice,
      MIN(price) as minPrice,
      MAX(price) as maxPrice,
      COUNT(*) as dataPoints
    FROM price_history 
    WHERE productId = ? 
      AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
      AND date >= date('now', ?)
  `;

  const params = [
    productId,
    `-${outerDays} days`,
    `-${innerDays} days`,
    productId,
    `-${innerDays} days`,
  ];

  db.all(sql, params, (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }

    const typedRows = rows as PriceComparisonRow[];

    // Calculate percentage changes
    const outerData = typedRows.find((r) => r.period === 'outer');
    const innerData = typedRows.find((r) => r.period === 'inner');

    let priceChange = null;
    if (outerData && innerData && outerData.avgPrice > 0) {
      priceChange = ((innerData.avgPrice - outerData.avgPrice) / outerData.avgPrice) * 100;
    }

    res.json({
      data: typedRows,
      analysis: {
        priceChange: priceChange ? parseFloat(priceChange.toFixed(2)) : null,
        trend: priceChange
          ? priceChange > 0
            ? 'UP'
            : priceChange < 0
              ? 'DOWN'
              : 'STABLE'
          : 'UNKNOWN',
      },
    });
  });
});

// Get daily market snapshot
router.get('/snapshots/daily', (req: Request, res: Response) => {
  const requestedDays = parseInt(req.query.days as string, 10) || 30;
  const days = clampNumber(requestedDays, 1, 365);
  const db = getDb();

  const sql = `
    SELECT 
      date,
      COUNT(DISTINCT productId) as totalCards,
      AVG(marketPrice) as avgPrice,
      SUM(volume) as totalVolume
    FROM price_history
    WHERE date >= date('now', ?)
      AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
    GROUP BY date
    ORDER BY date ASC
  `;

  db.all(sql, [`-${days} days`], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ data: rows as PriceSnapshotRow[] });
  });
});

// Get market trends and analytics
router.get('/analytics/trends', (req: Request, res: Response) => {
  const requestedDays = parseInt(req.query.days as string, 10) || 30;
  const days = clampNumber(requestedDays, 1, 365);
  const { groupName } = req.query;
  const db = getDb();

  let sql = `
    SELECT 
      date,
      COUNT(DISTINCT productId) as totalCards,
      AVG(price) as avgPrice
    FROM price_history
    WHERE date >= date('now', ?)
      AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
  `;
  const params: any[] = [`-${days} days`];

  if (groupName) {
    sql += ' AND groupName LIKE ?';
    params.push(`%${groupName}%`);
  }

  sql += ' GROUP BY date ORDER BY date ASC';

  db.all(sql, params, (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ data: rows as TrendAnalysisRow[] });
  });
});

// Export price data
router.get('/export/:productId', (req: Request, res: Response) => {
  const { productId } = req.params;
  const { format = 'json' } = req.query;

  const db = getDb();
  const sql =
    "SELECT * FROM price_history WHERE productId = ? AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback') ORDER BY date ASC";

  db.all(sql, [productId], (err, rows: PriceHistoryRow[]) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }

    if (format === 'csv') {
      res.header('Content-Type', 'text/csv');
      res.attachment(`price_history_${productId}.csv`);

      if (rows.length === 0) {
        return res.send('');
      }

      const escapeCsv = (val: unknown): string => {
        const str = val == null ? '' : String(val);
        if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };
      const headers = Object.keys(rows[0]).map(escapeCsv).join(',');
      const csvRows = rows.map((row) => Object.values(row).map(escapeCsv).join(',')).join('\n');
      return res.send(`${headers}\n${csvRows}`);
    } else {
      res.json({ data: rows as PriceHistoryRow[] });
    }
  });
});

export default router;
