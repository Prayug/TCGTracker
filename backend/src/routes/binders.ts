import { Router, Response } from 'express';
import { z } from 'zod';
import { AlbumError, BinderService, MAX_ALBUM_PAGES } from '../services/binderService';
import { createPlannerRouter } from '../planner/routes';
import { authenticate, AuthRequest } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { logger } from '../utils/logger';

const router = Router();

// Size caps for the binder (draft) routes, so no request stores an unbounded
// value. The name allows more than an album's 80: the set page names a draft
// "<set name>: what $X buys, cheapest first".
const BINDER_NAME_MAX = 200;
const BINDER_THEME_MAX = 1_000;
const BINDER_CONSTRAINTS_MAX = 20_000;
const BINDER_SNAPSHOT_MAX = 20_000;
const BINDER_NOTES_MAX = 2_000;
/** The app offers 4, 9 and 12 pockets a page; anything past 36 is not a binder page. */
const MAX_SLOTS_PER_PAGE = 36;

// A position past the page size reads as a later page (see pocketIndexOf), so
// a draft can put every pocket on page 1 whatever the layout.
const slotInputSchema = z.object({
  pageNumber: z.number().int().positive().default(1),
  slotPosition: z
    .number()
    .int()
    .min(0)
    .max(MAX_ALBUM_PAGES * 12 - 1),
  cardId: z.string().max(200),
  cardSnapshot: z.string().max(BINDER_SNAPSHOT_MAX).optional(),
  marketPriceCents: z.number().int().optional(),
  notes: z.string().max(BINDER_NOTES_MAX).optional(),
});

const createBinderSchema = z.object({
  body: z.object({
    name: z.string().max(BINDER_NAME_MAX).optional(),
    game: z.enum(['pokemon', 'onepiece']).optional().default('pokemon'),
    pages: z.number().int().min(1).max(MAX_ALBUM_PAGES).optional().default(1),
    slotsPerPage: z.number().int().min(1).max(MAX_SLOTS_PER_PAGE).optional().default(9),
    themeDescription: z.string().max(BINDER_THEME_MAX).optional(),
    budgetCents: z.number().int().optional(),
    constraintsJson: z.string().max(BINDER_CONSTRAINTS_MAX).optional(),
    slots: z
      .array(slotInputSchema)
      .max(MAX_ALBUM_PAGES * 12)
      .optional(),
  }),
});

// PUT /:id hands its body to updateBinder, which reads these snake_case keys.
const updateBinderSchema = z.object({
  body: z.object({
    name: z.string().max(BINDER_NAME_MAX).optional(),
    game: z.enum(['pokemon', 'onepiece']).optional(),
    pages: z.number().int().min(1).max(MAX_ALBUM_PAGES).optional(),
    slots_per_page: z.number().int().min(1).max(MAX_SLOTS_PER_PAGE).optional(),
    theme_description: z.string().max(BINDER_THEME_MAX).nullable().optional(),
    budget_cents: z.number().int().nullable().optional(),
    constraints_json: z.string().max(BINDER_CONSTRAINTS_MAX).nullable().optional(),
    total_cost_cents: z.number().int().nullable().optional(),
  }),
});

const updateSlotSchema = z.object({
  body: z.object({
    cardId: z.string().max(200).optional(),
    cardSnapshot: z.string().max(BINDER_SNAPSHOT_MAX).optional(),
    marketPriceCents: z.number().int().optional(),
    notes: z.string().max(BINDER_NOTES_MAX).optional(),
  }),
});

const asyncHandler =
  (fn: (req: AuthRequest, res: Response) => Promise<any>) => (req: AuthRequest, res: Response) => {
    fn(req, res).catch((err: any) => {
      logger.error('Binder route error:', err);
      res.status(500).json({ error: err.message || 'Internal server error' });
    });
  };

export const createBinderRouter = (binderService: BinderService) => {
  // Albums first: their paths must win over '/:id' below.
  registerAlbumRoutes(router, binderService);

  // The planner (planning is public; saving a plan needs an account). Its
  // paths must also win over '/:id' below.
  router.use(createPlannerRouter(binderService));

  router.get(
    '/',
    authenticate,
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const binders = await binderService.listBinders(req.user!.id);
      const bindersWithSlots = await Promise.all(
        binders.map((b) => binderService.getBinderWithSlots(b.id, req.user!.id))
      );
      res.json({ binders: bindersWithSlots.filter(Boolean) });
    })
  );

  router.get(
    '/:id',
    authenticate,
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const binderId = parseInt(req.params.id, 10);
      const binder = await binderService.getBinderWithSlots(binderId, req.user!.id);
      if (!binder) {
        return res.status(404).json({ error: 'Binder not found' });
      }
      res.json({ binder });
    })
  );

  router.post(
    '/',
    authenticate,
    validate(createBinderSchema),
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const slots = req.body.slots?.map(
        (s: {
          pageNumber: number;
          slotPosition: number;
          cardId: string;
          cardSnapshot?: string;
          marketPriceCents?: number;
          notes?: string;
        }) => ({
          page_number: s.pageNumber,
          slot_position: s.slotPosition,
          card_id: s.cardId,
          card_snapshot: s.cardSnapshot,
          market_price_cents: s.marketPriceCents,
          notes: s.notes,
        })
      );
      const binder = await binderService.createBinder(
        req.user!.id,
        {
          name: req.body.name,
          game: req.body.game,
          pages: req.body.pages,
          slots_per_page: req.body.slotsPerPage,
          theme_description: req.body.themeDescription,
          budget_cents: req.body.budgetCents,
          constraints_json: req.body.constraintsJson,
        },
        slots
      );
      res.status(201).json({ binder });
    })
  );

  router.put(
    '/:id',
    authenticate,
    validate(updateBinderSchema),
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const binderId = parseInt(req.params.id, 10);
      await binderService.updateBinder(binderId, req.user!.id, req.body);
      const binder = await binderService.getBinder(binderId, req.user!.id);
      if (!binder) return res.status(404).json({ error: 'Binder not found' });
      res.json({ binder });
    })
  );

  router.delete(
    '/:id',
    authenticate,
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const binderId = parseInt(req.params.id, 10);
      await binderService.deleteBinder(binderId, req.user!.id);
      res.json({ success: true });
    })
  );

  router.post(
    '/:id/commit/vault',
    authenticate,
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const binderId = parseInt(req.params.id, 10);
      const count = await binderService.commitToVault(binderId, req.user!.id);
      res.json({ success: true, cardsAdded: count });
    })
  );

  router.post(
    '/:id/commit/wishlist',
    authenticate,
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const binderId = parseInt(req.params.id, 10);
      const slots = await binderService.commitToWishlist(binderId, req.user!.id);
      const cards = slots.map((s) => ({
        cardId: s.card_id,
        cardSnapshot: s.card_snapshot ? JSON.parse(s.card_snapshot) : null,
        marketPrice: s.market_price_cents ? s.market_price_cents / 100 : null,
      }));
      res.json({ success: true, cards });
    })
  );

  router.put(
    '/:id/slots/:slotId',
    authenticate,
    validate(updateSlotSchema),
    asyncHandler(async (req: AuthRequest, res: Response) => {
      const binderId = parseInt(req.params.id, 10);
      const slotId = parseInt(req.params.slotId, 10);

      const slot = await binderService.getSlot(slotId);
      if (!slot || slot.binder_id !== binderId) {
        return res.status(404).json({ error: 'Slot not found in this binder' });
      }

      await binderService.updateSlot(slotId, binderId, req.user!.id, {
        card_id: req.body.cardId,
        card_snapshot: req.body.cardSnapshot,
        market_price_cents: req.body.marketPriceCents,
        notes: req.body.notes,
      });

      const binder = await binderService.getBinderWithSlots(binderId, req.user!.id);
      res.json({ binder });
    })
  );

  return router;
};

export default router;

// ---------------------------------------------------------------------------
// Album handlers: layouts, pocket types, placement, sharing. Answers carry the
// album as `binder` (camelCase); errors are { error, code, ...details }.
// ---------------------------------------------------------------------------

const albumLayout = z.enum(['2x2', '3x3', '3x4']);
const albumVersion = z.number().int().positive();
const pocketIndex = z
  .number()
  .int()
  .min(0)
  .max(MAX_ALBUM_PAGES * 12);
const slotIdList = z
  .array(z.number().int().positive())
  .min(1)
  .max(MAX_ALBUM_PAGES * 12);

const albumSchemas = {
  create: z.object({
    name: z.string().trim().min(1).max(80),
    game: z.enum(['pokemon', 'onepiece']),
    layout: albumLayout.default('3x3'),
    pages: z.number().int().min(1).max(MAX_ALBUM_PAGES).default(4),
    themeDescription: z.string().trim().max(300).optional(),
  }),
  update: z.object({
    expectedVersion: albumVersion.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    themeDescription: z.string().trim().max(300).nullable().optional(),
    pages: z.number().int().min(1).max(MAX_ALBUM_PAGES).optional(),
    cover: z
      .union([
        z.object({ kind: z.literal('swatch'), id: z.string().min(1).max(40) }),
        z.object({ kind: z.literal('art'), cardId: z.string().min(1).max(200) }),
      ])
      .nullable()
      .optional(),
  }),
  arrange: z.object({
    expectedVersion: albumVersion,
    placements: z
      .array(z.object({ slotId: z.number().int().positive(), index: pocketIndex }))
      .min(1)
      .max(MAX_ALBUM_PAGES * 12),
  }),
  lock: z.object({ expectedVersion: albumVersion, slotIds: slotIdList, locked: z.boolean() }),
  clear: z.object({ expectedVersion: albumVersion, slotIds: slotIdList }),
  plan: z.object({
    expectedVersion: albumVersion,
    index: pocketIndex,
    cardId: z.string().min(1).max(200),
    cardSnapshot: z.string().max(20_000).optional(),
    marketPriceCents: z.number().int().min(0).optional(),
  }),
  fill: z.object({
    index: pocketIndex,
    lotId: z.string().min(1).max(100),
    mirror: z.boolean().optional(),
    expectedVersion: albumVersion.optional(),
  }),
  layout: z.object({
    layout: albumLayout,
    expectedVersion: albumVersion.optional(),
    dryRun: z.boolean().optional(),
    resolution: z.enum(['keep-order', 'unlock']).optional(),
  }),
};

function registerAlbumRoutes(r: Router, binderService: BinderService) {
  const handle =
    (fn: (req: AuthRequest, res: Response) => Promise<unknown>) =>
    (req: AuthRequest, res: Response) => {
      fn(req, res).catch((err: unknown) => {
        if (err instanceof AlbumError) {
          res.status(err.status).json({ error: err.message, code: err.code, ...err.details });
          return;
        }
        logger.error('Album route error:', err);
        res.status(500).json({ error: 'Internal server error', code: 'internal' });
      });
    };
  const albumId = (req: AuthRequest): number => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n <= 0) throw new AlbumError(404, 'not_found', 'Binder not found');
    return n;
  };
  const parse = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, req: AuthRequest): T => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      }));
      throw new AlbumError(
        400,
        'invalid_request',
        issues.map((i) => `${i.path || 'body'}: ${i.message}`).join('; '),
        { issues }
      );
    }
    return parsed.data;
  };

  r.get(
    '/next-pocket',
    authenticate,
    handle(async (req, res) => {
      const cardId =
        typeof req.query.cardId === 'string' && req.query.cardId ? req.query.cardId : undefined;
      const game =
        req.query.game === 'pokemon' || req.query.game === 'onepiece' ? req.query.game : undefined;
      res.json({
        pocket: await binderService.nextAttainablePocket(req.user!.id, { cardId, game }),
      });
    })
  );

  r.get(
    '/shared/:token',
    handle(async (req, res) => {
      const album = await binderService.getSharedAlbum(String(req.params.token));
      if (!album) {
        res.status(404).json({ error: 'This preview link is not active.', code: 'not_found' });
        return;
      }
      res.set('Cache-Control', 'private, no-store');
      res.json({ album });
    })
  );

  r.get(
    '/albums',
    authenticate,
    handle(async (req, res) => {
      res.json({ binders: await binderService.listAlbums(req.user!.id) });
    })
  );

  r.post(
    '/albums',
    authenticate,
    handle(async (req, res) => {
      const input = parse(albumSchemas.create, req);
      res.status(201).json({ binder: await binderService.createAlbum(req.user!.id, input) });
    })
  );

  r.get(
    '/albums/:id',
    authenticate,
    handle(async (req, res) => {
      const binder = await binderService.getAlbum(albumId(req), req.user!.id);
      if (!binder) throw new AlbumError(404, 'not_found', 'Binder not found');
      res.json({ binder });
    })
  );

  r.patch(
    '/albums/:id',
    authenticate,
    handle(async (req, res) => {
      const input = parse(albumSchemas.update, req);
      res.json({ binder: await binderService.updateAlbum(albumId(req), req.user!.id, input) });
    })
  );

  r.post(
    '/albums/:id/arrange',
    authenticate,
    handle(async (req, res) => {
      const { expectedVersion, placements } = parse(albumSchemas.arrange, req);
      res.json({
        binder: await binderService.arrange(
          albumId(req),
          req.user!.id,
          expectedVersion,
          placements
        ),
      });
    })
  );

  r.post(
    '/albums/:id/lock',
    authenticate,
    handle(async (req, res) => {
      const { expectedVersion, slotIds, locked } = parse(albumSchemas.lock, req);
      res.json({
        binder: await binderService.setLocked(
          albumId(req),
          req.user!.id,
          expectedVersion,
          slotIds,
          locked
        ),
      });
    })
  );

  r.post(
    '/albums/:id/clear',
    authenticate,
    handle(async (req, res) => {
      const { expectedVersion, slotIds } = parse(albumSchemas.clear, req);
      res.json({
        binder: await binderService.clearPockets(
          albumId(req),
          req.user!.id,
          expectedVersion,
          slotIds
        ),
      });
    })
  );

  r.post(
    '/albums/:id/plan',
    authenticate,
    handle(async (req, res) => {
      const { expectedVersion, ...input } = parse(albumSchemas.plan, req);
      res.json({
        binder: await binderService.planPocket(albumId(req), req.user!.id, expectedVersion, input),
      });
    })
  );

  r.post(
    '/albums/:id/fill',
    authenticate,
    handle(async (req, res) => {
      const input = parse(albumSchemas.fill, req);
      res.json({ binder: await binderService.fillPocket(req.user!.id, albumId(req), input) });
    })
  );

  r.post(
    '/albums/:id/layout',
    authenticate,
    handle(async (req, res) => {
      const input = parse(albumSchemas.layout, req);
      res.json(await binderService.changeLayout(albumId(req), req.user!.id, input));
    })
  );

  r.post(
    '/albums/:id/share',
    authenticate,
    handle(async (req, res) => {
      const token = await binderService.setShared(albumId(req), req.user!.id, true);
      res.json({ token, path: `/binders?preview=${token}` });
    })
  );

  r.delete(
    '/albums/:id/share',
    authenticate,
    handle(async (req, res) => {
      await binderService.setShared(albumId(req), req.user!.id, false);
      res.json({ success: true });
    })
  );
}
