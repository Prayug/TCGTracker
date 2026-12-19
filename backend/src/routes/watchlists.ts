import { Router, Response } from 'express';
import { z } from 'zod';
import { WatchlistService, WatchlistKind } from '../services/watchlistService';
import { authenticate, AuthRequest } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { ok, fail } from '../utils/apiResponse';

const listTypeSchema = z.enum(['watchlist', 'wishlist', 'tracked']);
const currencySchema = z.enum(['USD', 'JPY']);

/**
 * Want-model fields a wishlist item may carry. They are stored with the item
 * (card_data) and returned as sent; without them here validation would strip them.
 */
const wantFields = {
  finish: z.string().max(80).nullable().optional(),
  condition: z.enum(['NM', 'LP', 'MP', 'HP', 'DMG']).nullable().optional(),
  targetCents: z.number().int().positive().nullable().optional(),
  targetCurrency: currencySchema.optional(),
  priceWhenAdded: z
    .object({
      cents: z.number().int().positive(),
      currency: currencySchema,
      asOf: z.string().max(40),
      basis: z.enum(['quote', 'card-record']),
    })
    .nullable()
    .optional(),
  origin: z
    .object({
      kind: z.string().max(20),
      id: z.string().max(200).optional(),
      label: z.string().max(200).optional(),
    })
    .nullable()
    .optional(),
  alert: z
    .object({
      id: z.string().max(100),
      kind: z.string().max(40),
      thresholdCents: z.number().int().nullable(),
      createdAt: z.string().max(40),
    })
    .nullable()
    .optional(),
  acquired: z
    .object({
      at: z.string().max(40),
      via: z.enum(['vault', 'show', 'manual']),
      lotId: z.string().max(200).nullable().optional(),
    })
    .nullable()
    .optional(),
};

const syncSchema = z.object({
  body: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        cardId: z.string(),
        cardName: z.string(),
        game: z.string().optional(),
        listType: listTypeSchema,
        priority: z.string().optional(),
        targetPrice: z.number().optional(),
        notes: z.string().optional(),
        card: z.record(z.unknown()).optional(),
        addedAt: z.string().optional(),
        initialPrice: z.number().optional(),
        ...wantFields,
      })
    ),
    wipeListTypes: z.array(listTypeSchema).optional(),
  }),
});

const upsertSchema = z.object({
  body: z.object({
    id: z.string(),
    cardId: z.string(),
    cardName: z.string(),
    game: z.string().optional(),
    listType: listTypeSchema,
    priority: z.string().optional(),
    targetPrice: z.number().optional(),
    notes: z.string().optional(),
    card: z.record(z.unknown()).optional(),
    addedAt: z.string().optional(),
    ...wantFields,
  }),
});

export const createWatchlistsRouter = (watchlistService: WatchlistService) => {
  const router = Router();

  router.get('/', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const listType = req.query.listType as WatchlistKind | undefined;
      const items = await watchlistService.getForUser(req.user!.id, listType);
      ok(res, { items });
    } catch (error: any) {
      fail(res, error.message);
    }
  });

  router.post(
    '/sync',
    authenticate,
    validate(syncSchema),
    async (req: AuthRequest, res: Response) => {
      try {
        const wipeTypes = (req.body.wipeListTypes || []) as WatchlistKind[];
        const items = req.body.items || [];

        if (items.length === 0 && wipeTypes.length > 0) {
          await watchlistService.wipeListTypes(req.user!.id, wipeTypes);
          const remaining = await watchlistService.getForUser(req.user!.id);
          return ok(res, { items: remaining, synced: 0 });
        }

        const synced = await watchlistService.syncForUser(req.user!.id, items);
        ok(res, { items: synced, synced: synced.length });
      } catch (error: any) {
        fail(res, error.message);
      }
    }
  );

  router.post(
    '/',
    authenticate,
    validate(upsertSchema),
    async (req: AuthRequest, res: Response) => {
      try {
        const item = await watchlistService.upsert(req.user!.id, req.body);
        ok(res, { item }, 201);
      } catch (error: any) {
        fail(res, error.message);
      }
    }
  );

  router.delete('/:cardId', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const listType = (req.query.listType as WatchlistKind) || 'tracked';
      const game = (req.query.game as string) || 'pokemon';
      await watchlistService.remove(req.user!.id, req.params.cardId, listType, game);
      ok(res, { deleted: true });
    } catch (error: any) {
      fail(res, error.message);
    }
  });

  return router;
};
