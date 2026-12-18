import { Request, RequestHandler, Response, Router } from 'express';
import type { AuthRequest } from '../middleware/auth';
import { findPack, PackGame, PackMode } from '../services/packs/packConfig';
import { MAX_EXCLUDED_IDENTITIES, PackDrawService } from '../services/packs/packDrawService';
import {
  MAX_PULLS_PER_SAVE,
  SimulatedPullInput,
  SimulatedPullStore,
  SIMULATORS,
  Simulator,
} from '../services/packs/simulatedPulls';

export interface TieredPackRouterDeps {
  draws: PackDrawService;
  simulated: SimulatedPullStore;
  authenticate: RequestHandler;
  onError?: (message: string, error: unknown) => void;
}

const DRAW_ID = /^[A-Za-z0-9_-]{8,64}$/;

function parseGame(value: unknown): PackGame | null {
  if (value === undefined || value === 'pokemon') return 'pokemon';
  if (value === 'onepiece') return 'onepiece';
  return null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  return text(value, max) ?? undefined;
}

/** Whole cents or unknown. Anything else is a malformed request. */
function optionalCents(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined;
  return value;
}

function parsePull(raw: unknown): SimulatedPullInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  const game = parseGame(body.game);
  const simulator = SIMULATORS.includes(body.simulator as Simulator)
    ? (body.simulator as Simulator)
    : null;
  const drawId = text(body.drawId, 120);
  const packId = text(body.packId, 80);
  const packName = text(body.packName, 120);
  const cardId = text(body.cardId, 300);
  const cardName = text(body.cardName, 300);
  const openedAt = text(body.openedAt, 40);
  const setName = optionalText(body.setName, 200);
  const cardNumber = optionalText(body.cardNumber, 60);
  const rarity = optionalText(body.rarity, 80);
  const imageUrl = optionalText(body.imageUrl, 600);
  const grader = optionalText(body.grader, 20);
  const grade = optionalText(body.grade, 10);
  const poolVersion = optionalText(body.poolVersion, 120);
  const valueCents = optionalCents(body.valueCents);
  const packPriceCents = optionalCents(body.packPriceCents);
  const pullKind = body.pullKind === 'slab' ? 'slab' : body.pullKind === 'raw' ? 'raw' : null;

  if (!game || !simulator || !drawId || !packId || !packName || !cardId || !cardName) return null;
  if (!openedAt || Number.isNaN(Date.parse(openedAt)) || !pullKind) return null;
  if (
    setName === undefined ||
    cardNumber === undefined ||
    rarity === undefined ||
    imageUrl === undefined ||
    grader === undefined ||
    grade === undefined ||
    poolVersion === undefined ||
    valueCents === undefined ||
    packPriceCents === undefined
  ) {
    return null;
  }

  return {
    game,
    simulator,
    drawId,
    packId,
    packName,
    cardId,
    cardName,
    setName,
    cardNumber,
    rarity,
    imageUrl,
    pullKind,
    grader,
    grade,
    valueCents,
    packPriceCents,
    poolVersion,
    openedAt,
  };
}

/**
 * Play-money bracket packs and the simulated collection.
 * Mounted under /api/packs.
 */
export function createTieredPackRouter(deps: TieredPackRouterDeps): Router {
  const router = Router();
  const fail = (res: Response, message: string, error: unknown) => {
    deps.onError?.(message, error);
    res.status(500).json({ error: 'internal_error', message });
  };

  /** Pack definitions plus the odds the current pool really produces. */
  router.get('/tiered', async (req: Request, res: Response) => {
    const game = parseGame(req.query.game);
    if (!game) return res.status(400).json({ error: 'invalid_game' });
    try {
      const catalog = await deps.draws.catalog(game);
      // Short private cache: the odds only change when the pool version does.
      res.set(
        'Cache-Control',
        catalog.pool.status === 'ready' ? 'private, max-age=60' : 'no-store'
      );
      res.json(catalog);
    } catch (error) {
      fail(res, 'Could not load the pack catalog', error);
    }
  });

  /** Resolve one draw. Retrying with the same drawId returns the same pull. */
  router.post('/tiered/draw', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const game = parseGame(body.game);
    const drawId = typeof body.drawId === 'string' && DRAW_ID.test(body.drawId) ? body.drawId : '';
    const packId = typeof body.packId === 'string' ? body.packId : '';
    const mode: PackMode | null =
      body.mode === 'boosted' ? 'boosted' : body.mode === 'normal' ? 'normal' : null;
    const excludedRaw = body.excluded ?? [];

    if (!game) return res.status(400).json({ error: 'invalid_game' });
    if (!drawId) return res.status(400).json({ error: 'invalid_draw_id' });
    if (!mode) return res.status(400).json({ error: 'invalid_mode' });
    if (!findPack(packId)) return res.status(404).json({ error: 'unknown_pack' });
    if (
      !Array.isArray(excludedRaw) ||
      excludedRaw.length > MAX_EXCLUDED_IDENTITIES ||
      excludedRaw.some((item) => typeof item !== 'string' || item.length > 400)
    ) {
      return res.status(400).json({ error: 'invalid_excluded' });
    }

    try {
      const result = await deps.draws.draw({
        drawId,
        game,
        packId,
        mode,
        excluded: excludedRaw as string[],
      });
      res.set('Cache-Control', 'no-store');
      if (result.status === 'ok') return res.json(result.body);
      if (result.status === 'warming') {
        res.set('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
        return res.status(503).json({
          error: 'pool_warming',
          pool: result.pool,
          retryAfterMs: result.retryAfterMs,
        });
      }
      const status = result.code === 'pack_empty' ? 409 : 503;
      return res.status(status).json({ error: result.code, message: result.message });
    } catch (error) {
      fail(res, 'Could not open the pack', error);
    }
  });

  // ---- Simulated collection (signed-in users) -------------------------------

  router.get('/simulated', deps.authenticate, async (req: AuthRequest, res: Response) => {
    const game = parseGame(req.query.game);
    if (!game) return res.status(400).json({ error: 'invalid_game' });
    try {
      const pulls = await deps.simulated.list(req.user!.id, game);
      res.json({ game, pulls });
    } catch (error) {
      fail(res, 'Could not load the simulated collection', error);
    }
  });

  router.post('/simulated', deps.authenticate, async (req: AuthRequest, res: Response) => {
    const raw = (req.body ?? {}) as { pulls?: unknown };
    if (!Array.isArray(raw.pulls) || raw.pulls.length === 0) {
      return res.status(400).json({ error: 'invalid_pulls' });
    }
    if (raw.pulls.length > MAX_PULLS_PER_SAVE) {
      return res.status(413).json({ error: 'too_many_pulls', max: MAX_PULLS_PER_SAVE });
    }
    const pulls: SimulatedPullInput[] = [];
    for (const item of raw.pulls) {
      const pull = parsePull(item);
      if (!pull) return res.status(400).json({ error: 'invalid_pulls' });
      pulls.push(pull);
    }
    try {
      const result = await deps.simulated.save(req.user!.id, pulls);
      res.status(201).json(result);
    } catch (error) {
      fail(res, 'Could not save to the simulated collection', error);
    }
  });

  router.delete('/simulated/:id', deps.authenticate, async (req: AuthRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid_id' });
    try {
      const removed = await deps.simulated.remove(req.user!.id, id);
      if (!removed) return res.status(404).json({ error: 'not_found' });
      res.json({ removed: true });
    } catch (error) {
      fail(res, 'Could not remove the simulated pull', error);
    }
  });

  router.delete('/simulated', deps.authenticate, async (req: AuthRequest, res: Response) => {
    const game = parseGame(req.query.game);
    if (!game || req.query.game === undefined) {
      return res.status(400).json({ error: 'invalid_game' });
    }
    try {
      const removed = await deps.simulated.clear(req.user!.id, game);
      res.json({ removed });
    } catch (error) {
      fail(res, 'Could not clear the simulated collection', error);
    }
  });

  return router;
}
