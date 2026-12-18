import { Router, Response } from 'express';
import { z } from 'zod';
import { isVaultGame, parseVaultMutationBatch } from '@tcgtracker/shared';
import type { VaultApiErrorCode, VaultValidationIssue } from '@tcgtracker/shared';
import { PortfolioService, VaultBusyError, VaultRequestError } from '../services/portfolioService';
import type { VaultLotQuery } from '../services/portfolioService';
import { authenticate, AuthRequest } from '../middleware/auth';
import { ok, fail } from '../utils/apiResponse';
import {
  HISTORY_LIMITS,
  HistoryRequestError,
  PortfolioHistoryService,
  type HistoryLot,
} from '../services/portfolioHistory';

const addToCollectionSchema = z.object({
  cardId: z.string().min(1),
  cardName: z.string().min(1),
  quantity: z.number().int().positive().default(1),
  purchasePrice: z.number().nonnegative().optional(),
  purchaseDate: z.string().optional(),
  condition: z.string().optional(),
  notes: z.string().optional(),
  cardData: z.string().optional(),
  clientVaultId: z.string().min(1).optional(),
});

const updateItemSchema = z.object({
  quantity: z.number().int().positive().optional(),
  purchasePrice: z.number().nonnegative().optional(),
  condition: z.string().optional(),
  notes: z.string().optional(),
  cardData: z.string().optional(),
});

function invalid(
  res: Response,
  message: string,
  issues?: VaultValidationIssue[],
  code: VaultApiErrorCode = 'invalid_request'
) {
  return fail(res, message, 400, { code, ...(issues ? { issues } : {}) });
}

const centsSchema = z.number().int().min(0).max(1e12);
const historyLotSchema = z.object({
  lotId: z.string().min(1).max(200),
  game: z.enum(['pokemon', 'onepiece']),
  cardId: z.string().min(1).max(300),
  cardName: z.string().max(300),
  variant: z.string().max(100).nullable(),
  condition: z.string().max(60),
  quantity: z.number().int().min(0).max(100000),
  cost: z.union([
    z.object({ state: z.literal('known'), unitCents: centsSchema }),
    z.object({ state: z.literal('legacy_unverified'), unitCents: centsSchema }),
    z.object({ state: z.literal('unknown') }),
  ]),
  acquiredAt: z.string().max(40).nullable(),
  createdAt: z.string().min(10).max(40),
  deletedAt: z.string().max(40).nullable(),
  grade: z.object({ company: z.string().max(40), grade: z.string().max(20) }).nullable(),
  card: z
    .object({
      language: z.string().max(40).optional(),
      set: z
        .object({
          id: z.string().max(100).optional(),
          name: z.string().max(200).optional(),
          series: z.string().max(200).optional(),
          releaseDate: z.string().max(40).optional(),
        })
        .optional(),
    })
    .nullable(),
  sales: z
    .array(
      z.object({
        quantity: z.number().int().min(1).max(100000),
        unitPriceCents: centsSchema,
        feesCents: centsSchema,
        soldAt: z.string().min(10).max(40),
        realizedCents: z.number().int().nullable(),
        voidedAt: z.string().max(40).nullable(),
      })
    )
    .max(500),
});
const deviceHistorySchema = z.object({
  game: z.enum(['pokemon', 'onepiece']),
  days: z.number().int().optional(),
  lots: z.array(historyLotSchema).max(HISTORY_LIMITS.maxLots),
});

function zodIssues(error: z.ZodError): VaultValidationIssue[] {
  return error.errors.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
}

function handleError(res: Response, error: unknown) {
  if (error instanceof VaultRequestError || error instanceof HistoryRequestError) {
    return invalid(res, error.message);
  }
  if (error instanceof VaultBusyError) {
    res.setHeader('Retry-After', '1');
    return fail(res, error.message, 503, { code: 'busy' satisfies VaultApiErrorCode });
  }
  const message = error instanceof Error ? error.message : 'Unexpected error';
  return fail(res, message, 500, { code: 'internal_error' satisfies VaultApiErrorCode });
}

/** A positive row id from the path, or null. `parseInt` would accept "12abc". */
function rowId(value: string): number | null {
  return /^\d{1,15}$/.test(value) && Number(value) > 0 ? Number(value) : null;
}

function wholeNumber(value: unknown): number | null {
  return typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : null;
}

/** Read `GET /vault/lots` query parameters, or say which one is wrong. */
function parseLotQuery(query: AuthRequest['query']): VaultLotQuery | VaultValidationIssue[] {
  const issues: VaultValidationIssue[] = [];
  const out: VaultLotQuery = {};
  if (query.game !== undefined) {
    if (isVaultGame(query.game)) out.game = query.game;
    else issues.push({ path: 'game', message: 'must be pokemon or onepiece' });
  }
  if (query.since !== undefined) {
    const since = wholeNumber(query.since);
    if (since === null) issues.push({ path: 'since', message: 'must be a whole number' });
    else out.since = since;
  }
  if (query.limit !== undefined) {
    const limit = wholeNumber(query.limit);
    if (limit === null || limit < 1 || limit > 1000) {
      issues.push({ path: 'limit', message: 'must be a whole number from 1 to 1000' });
    } else out.limit = limit;
  }
  if (query.includeDeleted !== undefined) {
    if (query.includeDeleted === 'true' || query.includeDeleted === 'false') {
      out.includeDeleted = query.includeDeleted === 'true';
    } else issues.push({ path: 'includeDeleted', message: 'must be true or false' });
  }
  if (query.cursor !== undefined) {
    if (typeof query.cursor === 'string') out.cursor = query.cursor;
    else issues.push({ path: 'cursor', message: 'must be the nextCursor of the previous page' });
  }
  return issues.length > 0 ? issues : out;
}

export const createPortfolioRouter = (
  portfolioService: PortfolioService,
  historyService: PortfolioHistoryService = new PortfolioHistoryService()
) => {
  const router = Router();

  /* ------------------------------ history ------------------------------- */

  // Daily value and its split for the account's lots of one game (bounded window, cached).
  router.get('/vault/history', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const game = req.query.game ?? 'pokemon';
      if (!isVaultGame(game)) {
        return invalid(res, 'The history query is not valid.', [
          { path: 'game', message: 'must be pokemon or onepiece' },
        ]);
      }
      const userId = req.user!.id;
      const { version, lots } = await portfolioService.readVaultLotsForHistory(userId, game);
      const days = PortfolioHistoryService.clampDays(req.query.days);
      ok(res, await historyService.compute(`account:${userId}:${version}`, game, lots, days));
    } catch (error) {
      handleError(res, error);
    }
  });

  // The same answer for lots kept on this device (guest storage). Nothing is stored.
  router.post('/history/device', async (req: AuthRequest, res: Response) => {
    try {
      const parsed = deviceHistorySchema.safeParse(req.body);
      if (!parsed.success) {
        return invalid(res, 'The history request is not valid.', zodIssues(parsed.error));
      }
      const lots = parsed.data.lots as HistoryLot[];
      const days = PortfolioHistoryService.clampDays(parsed.data.days);
      ok(
        res,
        await historyService.compute(
          PortfolioHistoryService.deviceScope(lots),
          parsed.data.game,
          lots,
          days
        )
      );
    } catch (error) {
      handleError(res, error);
    }
  });

  /* ------------------------------- vault -------------------------------- */

  router.get('/vault/state', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      ok(res, await portfolioService.getVaultState(req.user!.id));
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/vault/lots', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const query = parseLotQuery(req.query);
      if (Array.isArray(query)) return invalid(res, 'The lot query is not valid.', query);
      ok(res, await portfolioService.listVaultLots(req.user!.id, query));
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/vault/mutations', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const parsed = parseVaultMutationBatch(req.body);
      if (!parsed.ok) return invalid(res, 'The mutation batch is not valid.', parsed.issues);
      ok(res, await portfolioService.applyVaultMutations(req.user!.id, parsed.value));
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/vault/stats', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const game = req.query.game;
      if (game !== undefined && !isVaultGame(game)) {
        return invalid(res, 'The stats query is not valid.', [
          { path: 'game', message: 'must be pokemon or onepiece' },
        ]);
      }
      ok(res, await portfolioService.getVaultStats(req.user!.id, game));
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/vault/recovery', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      ok(res, await portfolioService.getVaultRecovery(req.user!.id));
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/vault/export', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      ok(res, await portfolioService.exportVault(req.user!.id));
    } catch (error) {
      handleError(res, error);
    }
  });

  /* --------------------- endpoints older clients use --------------------- */

  router.get('/', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const collection = await portfolioService.getCollection(req.user!.id);
      ok(res, { collection });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/stats', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const stats = await portfolioService.getPortfolioStats(req.user!.id);
      ok(res, { stats });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/lots', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const openOnly = req.query.openOnly === 'true';
      const lots = await portfolioService.getLots(req.user!.id, openOnly);
      ok(res, { lots });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/lots/:id/close', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const lotId = rowId(req.params.id);
      const body: unknown = req.body;
      const salePrice = (body as { salePrice?: unknown } | null)?.salePrice;
      const soldAt = (body as { soldAt?: unknown } | null)?.soldAt;
      if (typeof salePrice !== 'number' || !Number.isFinite(salePrice) || salePrice < 0) {
        return invalid(res, 'salePrice is required', [
          { path: 'salePrice', message: 'must be a number, zero or more' },
        ]);
      }
      if (soldAt !== undefined && soldAt !== null && typeof soldAt !== 'string') {
        return invalid(res, 'soldAt must be a date', [
          { path: 'soldAt', message: 'must be a date' },
        ]);
      }
      const lot =
        lotId === null
          ? undefined
          : await portfolioService.closeLot(req.user!.id, lotId, salePrice, soldAt ?? undefined);
      if (!lot) return fail(res, 'Lot not found', 404, { code: 'not_found' });
      ok(res, { lot });
    } catch (error) {
      handleError(res, error);
    }
  });

  /**
   * Snapshot sync from older clients. Creates and updates by entry id and
   * never deletes; see PortfolioService.syncVault.
   */
  router.post('/sync', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const body: unknown = req.body;
      const cards = (body as { cards?: unknown } | null)?.cards;
      if (!Array.isArray(cards)) {
        return invalid(
          res,
          'This sync needs a list of holdings in "cards". Nothing was changed. Update the app to keep syncing.',
          [{ path: 'cards', message: 'must be a list of vault entries' }],
          'legacy_snapshot_rejected'
        );
      }
      ok(res, await portfolioService.syncVault(req.user!.id, cards));
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const parsed = addToCollectionSchema.safeParse(req.body);
      if (!parsed.success) {
        return invalid(res, 'The holding is not valid.', zodIssues(parsed.error));
      }
      const body = parsed.data;
      const item = await portfolioService.addToCollection(
        req.user!.id,
        body.cardId,
        body.cardName,
        body.quantity,
        body.purchasePrice,
        body.purchaseDate,
        body.condition,
        body.notes,
        body.cardData,
        body.clientVaultId
      );
      ok(res, { item }, 201);
    } catch (error) {
      handleError(res, error);
    }
  });

  router.put('/:id', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const itemId = rowId(req.params.id);
      const parsed = updateItemSchema.safeParse(req.body);
      if (!parsed.success) {
        return invalid(res, 'The edit is not valid.', zodIssues(parsed.error));
      }
      const updated =
        itemId !== null && (await portfolioService.updateItem(itemId, req.user!.id, parsed.data));
      if (!updated) return fail(res, 'Holding not found', 404, { code: 'not_found' });
      ok(res, { updated: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.delete('/:id', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const itemId = rowId(req.params.id);
      const deleted =
        itemId !== null && (await portfolioService.removeFromCollection(itemId, req.user!.id));
      if (!deleted) return fail(res, 'Holding not found', 404, { code: 'not_found' });
      ok(res, { deleted: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  return router;
};
