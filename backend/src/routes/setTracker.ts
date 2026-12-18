import { Router } from 'express';
import { logger } from '../utils/logger';
import {
  resolveSetMeta,
  fetchSetCatalogRows,
  rowToSetCardDto,
  computeSetSummary,
  fetchSetValueHistory,
  fetchSetScopeHistory,
  fetchOnePieceScopeHistory,
  type ValueHistoryRange,
} from '../services/setTrackerService';
import { parseScope, type SetScope } from '../services/setScope';

const router = Router();

const parseOwnedIds = (raw: unknown): Set<string> => {
  if (typeof raw !== 'string' || !raw.trim()) return new Set();
  return new Set(
    raw
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  );
};

const VALID_RANGES: ValueHistoryRange[] = ['1d', '7d', '30d', '90d', 'all'];

/** Most slots a completion basket may name; the largest sets have well under this. */
const MAX_BASKET_SLOTS = 5000;

const readString = (source: Record<string, unknown>, key: string): string | null => {
  const value = source[key];
  return typeof value === 'string' ? value : null;
};

/** Scope from `scope`, `parts` and `rarity`; null when no scope was asked for. */
const scopeFrom = (source: Record<string, unknown>): SetScope | null =>
  readString(source, 'scope') == null ? null : parseScope((key) => readString(source, key));

/**
 * GET /api/cards/sets/:setId/cards — full set checklist with latest prices
 */
router.get('/sets/:setId/cards', async (req, res) => {
  try {
    const { setId } = req.params;
    if (!setId?.trim()) {
      return res.status(400).json({ error: 'Set ID is required' });
    }

    const setMeta = await resolveSetMeta(setId);
    if (!setMeta) {
      return res.status(404).json({ error: 'Set not found', setId });
    }

    const rows = await fetchSetCatalogRows(setMeta.id);
    const cards = rows.map((row) => rowToSetCardDto(row, setMeta));
    const ownedIds = parseOwnedIds(req.query.ownedIds);

    const data = cards.map((card) => ({
      ...card,
      owned: ownedIds.has(card.id),
    }));

    res.json({
      set: setMeta,
      data,
      count: data.length,
      source: 'catalog',
    });
  } catch (error) {
    logger.error('Error fetching set cards:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

/**
 * GET /api/cards/sets/:setId/summary — completion, value, cost and coverage
 * under one scope.
 * Query: scope = numbered | master | custom (custom also reads parts, rarity),
 *        ownedIds (card IDs held in an unknown or standard finish),
 *        ownedReverseIds (card IDs held as a reverse holo).
 * Without `scope`, the numbered checklist is reported, or the master set when
 * ownedReverseIds / includeReverseInCost=true is sent (older clients).
 */
router.get('/sets/:setId/summary', async (req, res) => {
  try {
    const { setId } = req.params;
    if (!setId?.trim()) {
      return res.status(400).json({ error: 'Set ID is required' });
    }

    const setMeta = await resolveSetMeta(setId);
    if (!setMeta) {
      return res.status(404).json({ error: 'Set not found', setId });
    }

    const rows = await fetchSetCatalogRows(setMeta.id);
    const cards = rows.map((row) => rowToSetCardDto(row, setMeta));
    const ownedIds = parseOwnedIds(req.query.ownedIds);
    const wishlistIds = parseOwnedIds(req.query.wishlistIds);
    const hasReverseParam = typeof req.query.ownedReverseIds === 'string';
    const ownedReverseIds = hasReverseParam ? parseOwnedIds(req.query.ownedReverseIds) : undefined;
    const includeReverseInCost = req.query.includeReverseInCost === 'true' || hasReverseParam;

    const summary = computeSetSummary(cards, ownedIds, wishlistIds, {
      ownedReverseIds,
      includeReverseInCost,
      scope: scopeFrom(req.query as Record<string, unknown>) ?? undefined,
    });

    res.json({ set: setMeta, summary });
  } catch (error) {
    logger.error('Error fetching set summary:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

/**
 * GET /api/cards/sets/:setId/value-history — aggregated set value over time
 * Query: range = 1d | 7d | 30d | 90d | all
 */
router.get('/sets/:setId/value-history', async (req, res) => {
  try {
    const { setId } = req.params;
    const range = (req.query.range as ValueHistoryRange) || '30d';
    const validRanges = VALID_RANGES;

    if (!setId?.trim()) {
      return res.status(400).json({ error: 'Set ID is required' });
    }

    if (!validRanges.includes(range)) {
      return res.status(400).json({
        error: 'Invalid range',
        valid: validRanges,
      });
    }

    const setMeta = await resolveSetMeta(setId);
    if (!setMeta) {
      return res.status(404).json({ error: 'Set not found', setId });
    }

    const history = await fetchSetValueHistory(setMeta.id, range, new Date());

    res.json({
      setId: setMeta.id,
      setName: setMeta.name,
      range,
      data: history,
      count: history.length,
      disclaimer:
        'Master set value sums the catalog checklist plus reverse-holo finishes when priced; sparse dates use last-known price carry-forward.',
    });
  } catch (error) {
    logger.error('Error fetching set value history:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

/**
 * POST /api/cards/sets/:setId/scope-history — price history under a scope.
 * A read: nothing is stored. POST only because a basket can name hundreds of
 * slots.
 * Body: range, scope (+ parts, rarity for custom), basketSlotIds (optional:
 * today's missing slots; their history comes back as `completion`),
 * game (optional: "onepiece" reads the One Piece catalog and price archive).
 */
router.post('/sets/:setId/scope-history', async (req, res) => {
  try {
    const { setId } = req.params;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const range = (readString(body, 'range') || '90d') as ValueHistoryRange;

    if (!setId?.trim()) {
      return res.status(400).json({ error: 'Set ID is required' });
    }
    if (!VALID_RANGES.includes(range)) {
      return res.status(400).json({ error: 'Invalid range', valid: VALID_RANGES });
    }

    let basketSlotIds: string[] | null = null;
    if (body.basketSlotIds !== undefined && body.basketSlotIds !== null) {
      const raw = body.basketSlotIds;
      if (
        !Array.isArray(raw) ||
        raw.length > MAX_BASKET_SLOTS ||
        raw.some((id) => typeof id !== 'string')
      ) {
        return res.status(400).json({
          error: `basketSlotIds must be an array of at most ${MAX_BASKET_SLOTS} slot ids`,
        });
      }
      basketSlotIds = raw as string[];
    }

    const scope = parseScope((key) => readString(body, key));

    if (readString(body, 'game') === 'onepiece') {
      const onePiece = await fetchOnePieceScopeHistory(
        setId,
        range,
        scope,
        basketSlotIds,
        new Date()
      );
      if (!onePiece) {
        return res.status(404).json({ error: 'Set not found', setId });
      }
      return res.json({ setId, ...onePiece });
    }

    const setMeta = await resolveSetMeta(setId);
    if (!setMeta) {
      return res.status(404).json({ error: 'Set not found', setId });
    }

    const history = await fetchSetScopeHistory(setMeta.id, range, scope, basketSlotIds, new Date());

    res.json({ setId: setMeta.id, setName: setMeta.name, ...history });
  } catch (error) {
    logger.error('Error fetching set scope history:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: (error as Error).message,
    });
  }
});

export default router;
