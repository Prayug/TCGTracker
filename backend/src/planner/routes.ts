import { Router, type Response } from 'express';
import { z } from 'zod';
import { getDb } from '../db/database';
import { authenticate, optionalAuth, type AuthRequest } from '../middleware/auth';
import type { QuoteClock } from '../pricing/quoteService';
import type { AlbumLayout, BinderService } from '../services/binderService';
import {
  PlannerInputError,
  interpretPrompt,
  planBinderPage,
  planRequestSchema,
} from '../services/binderPlannerService';
import { logger } from '../utils/logger';
import {
  PlanStoreError,
  linkPlanToBinder,
  listPlans,
  loadPlan,
  savePlan,
  savePlanSchema,
} from './store';
import { loadVocabulary } from './catalog';
import { PALETTE_COLOURS, POCKET_COUNTS, TREATMENTS } from './types';

/**
 * Planner endpoints under /api/binders. Planning is public (guests send their
 * own vault lots); saving a plan needs an account.
 */

const LAYOUT_FOR_POCKETS: Record<number, AlbumLayout> = { 4: '2x2', 9: '3x3', 12: '3x4' };

const interpretSchema = z.object({
  prompt: z.string().min(1).max(2000),
  game: z.enum(['pokemon', 'onepiece']).optional(),
  pockets: z.number().int().optional(),
});

type Handler = (req: AuthRequest, res: Response) => Promise<unknown>;

const handle =
  (fn: Handler) =>
  (req: AuthRequest, res: Response): void => {
    fn(req, res).catch((err: unknown) => {
      if (err instanceof PlannerInputError) {
        res.status(400).json({ error: err.message, issues: err.issues });
        return;
      }
      if (err instanceof PlanStoreError) {
        res
          .status(err.code === 'invalid_plan' ? 400 : 409)
          .json({ error: err.message, code: err.code, detail: err.detail });
        return;
      }
      logger.error('Binder planner route error:', err);
      res.status(500).json({ error: 'The planner could not finish this request' });
    });
  };

function badRequest(res: Response, error: z.ZodError): void {
  res.status(400).json({
    error: 'invalid_request',
    issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  });
}

export function createPlannerRouter(
  binderService: BinderService,
  clock: QuoteClock = { now: () => new Date() }
): Router {
  const router = Router();

  router.get(
    '/plan/constraints',
    handle(async (_req, res) => {
      // Sets and crews come from the catalog, so the settings offer only what it carries.
      // The fixed lists still answer when the catalog cannot be read.
      const vocabulary = await loadVocabulary(getDb(), clock).catch((err: unknown) => {
        logger.warn('Planner options: catalog vocabulary unavailable', {
          error: err instanceof Error ? err.message : String(err),
        });
        return { sets: [], crews: [] as string[] };
      });
      res.json({
        pockets: POCKET_COUNTS,
        palette: PALETTE_COLOURS,
        treatments: TREATMENTS,
        pokemonTypes: [
          'Water',
          'Darkness',
          'Fire',
          'Grass',
          'Lightning',
          'Psychic',
          'Fighting',
          'Metal',
          'Fairy',
          'Dragon',
          'Colorless',
        ],
        onePieceColours: ['Red', 'Green', 'Blue', 'Purple', 'Black', 'Yellow'],
        duplicates: ['none', 'distinct_characters'],
        ownership: ['owned_first', 'ignore', 'owned_only'],
        missingPrice: ['exclude', 'allow_unbudgeted'],
        order: ['best_fit', 'number', 'price_low_high', 'price_high_low'],
        sets: vocabulary.sets,
        crews: vocabulary.crews ?? [],
      });
    })
  );

  router.post(
    '/plan/interpret',
    optionalAuth,
    handle(async (req, res) => {
      const parsed = interpretSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const interpretation = await interpretPrompt(
        getDb(),
        parsed.data.prompt,
        { game: parsed.data.game, pockets: parsed.data.pockets },
        clock
      );
      res.json({ interpretation });
    })
  );

  router.post(
    '/plan',
    optionalAuth,
    handle(async (req, res) => {
      const parsed = planRequestSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      if (parsed.data.constraints === undefined && !parsed.data.prompt) {
        res.status(400).json({ error: 'Describe the page or send constraints' });
        return;
      }
      const result = await planBinderPage(getDb(), req.user?.id ?? null, parsed.data, clock);
      res.json(result);
    })
  );

  router.get(
    '/plans',
    authenticate,
    handle(async (req, res) => {
      res.json({ plans: await listPlans(getDb(), req.user!.id) });
    })
  );

  router.get(
    '/plans/:planId',
    authenticate,
    handle(async (req, res) => {
      const planId = Number.parseInt(req.params.planId, 10);
      if (!Number.isSafeInteger(planId)) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const loaded = await loadPlan(getDb(), req.user!.id, planId, clock);
      if (!loaded) {
        res.status(404).json({ error: 'Plan not found' });
        return;
      }
      res.json(loaded);
    })
  );

  /** Saves the plan (verified), then makes it an album: planned prints and owned copies. */
  router.post(
    '/plans',
    authenticate,
    handle(async (req, res) => {
      const parsed = savePlanSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const db = getDb();
      const userId = req.user!.id;
      const saved = await savePlan(db, userId, parsed.data, clock);
      const { constraints, pockets } = saved.plan;
      const binder = await binderService.createBinder(
        userId,
        {
          name: parsed.data.name,
          game: constraints.game,
          pages: 1,
          layout: LAYOUT_FOR_POCKETS[constraints.pockets],
          theme_description: parsed.data.prompt || undefined,
          budget_cents: constraints.budgetCents ?? undefined,
          constraints_json: JSON.stringify(constraints),
        },
        pockets
          .filter((p) => p.kind === 'planned' && p.cardId)
          .map((p) => ({
            page_number: 1,
            slot_position: p.pocket,
            card_id: p.cardId as string,
            card_snapshot: JSON.stringify({
              cardId: p.cardId,
              cardName: p.name,
              setId: p.setId,
              setName: p.setName,
              cardNumber: p.number,
              rarity: p.rarity,
              imageSmall: p.image,
              planId: saved.plan.id,
              plannedPriceCents: p.priceCents,
              plannedDay: saved.plan.basis.cutoffDay,
              traceRef: p.traceRef,
            }),
            market_price_cents: p.priceCents ?? undefined,
          }))
      );
      const placementIssues: Array<{ pocket: number; error: string }> = [];
      for (const pocket of pockets) {
        if (pocket.kind !== 'owned' || !pocket.lotId) continue;
        try {
          await binderService.fillPocket(userId, binder.id, {
            index: pocket.pocket,
            lotId: pocket.lotId,
          });
        } catch (err) {
          placementIssues.push({
            pocket: pocket.pocket,
            error: err instanceof Error ? err.message : 'Could not place the copy',
          });
        }
      }
      await linkPlanToBinder(db, userId, saved.plan.id, binder.id);
      res.status(201).json({
        binder: await binderService.getBinderWithSlots(binder.id, userId),
        plan: { ...saved.plan, binderId: binder.id },
        verification: saved.verification,
        placementIssues,
      });
    })
  );

  /** A fresh plan for a saved binder's theme. It changes nothing in the binder. */
  router.post(
    '/:id/refresh',
    authenticate,
    handle(async (req, res) => {
      const binderId = Number.parseInt(req.params.id, 10);
      const binder = Number.isSafeInteger(binderId)
        ? await binderService.getBinder(binderId, req.user!.id)
        : undefined;
      if (!binder) {
        res.status(404).json({ error: 'Binder not found' });
        return;
      }
      let constraints: unknown;
      try {
        constraints = binder.constraints_json ? JSON.parse(binder.constraints_json) : undefined;
      } catch {
        constraints = undefined;
      }
      const request = planRequestSchema.parse({
        prompt: binder.theme_description || 'A page for this binder',
        game: binder.game === 'onepiece' ? 'onepiece' : 'pokemon',
      });
      let result;
      try {
        result = await planBinderPage(getDb(), req.user!.id, { ...request, constraints }, clock);
      } catch (err) {
        if (!(err instanceof PlannerInputError)) throw err;
        // Constraints saved by the old planner do not fit the schema: read the theme instead.
        result = await planBinderPage(getDb(), req.user!.id, request, clock);
      }
      res.json({
        binder: await binderService.getBinderWithSlots(binderId, req.user!.id),
        plan: result.plan,
      });
    })
  );

  return router;
}
