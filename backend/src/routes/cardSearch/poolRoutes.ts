import { Router } from 'express';
import { logger } from '../../utils/logger';
import { packPoolService } from '../../services/packs';
import type { PackPoolService } from '../../services/packs/packPool';

/**
 * GET /pool: the pack-shop card pool.
 *
 * This used to run a grouped scan of the whole price history on every request,
 * which took minutes and held the database connection. It now serves the same
 * card shape from the compact pool the pack service keeps warm, so it answers
 * from memory. Pack opens no longer call it (a draw is sampled server-side);
 * it stays for clients that still expect the list.
 */
export function createPoolRouter(pools: PackPoolService): Router {
  const router = Router();

  router.get('/pool', async (req, res) => {
    try {
      const limit = Math.min(
        Math.max(parseInt(String(req.query.limit ?? '250'), 10) || 250, 1),
        10000
      );
      const minCents = Math.round((Number(req.query.minPrice ?? 0) || 0) * 100);
      const maxCents = Math.round((Number(req.query.maxPrice ?? 100000) || 100000) * 100);
      const includeSlabs = ['1', 'true', 'yes'].includes(String(req.query.includeSlabs ?? ''));

      const state = await pools.whenReady('pokemon', 6000);
      if (state.status !== 'ready') {
        res.set('Cache-Control', 'no-store');
        res.set('Retry-After', '2');
        return res.status(503).json({
          error: state.status === 'warming' ? 'pool_warming' : 'pool_failed',
          message:
            state.status === 'warming'
              ? 'The card pool is being prepared. Try again in a moment.'
              : state.message,
        });
      }

      const { pool } = state;
      if (req.headers['if-none-match'] === `"${pool.version}"` && !req.query.limit) {
        return res.status(304).end();
      }

      const inRange = pool.entries.filter(
        (entry) => entry.priceCents >= minCents && entry.priceCents <= maxCents
      );
      // An even stride keeps every era and price band represented when trimmed.
      const stride = Math.max(1, Math.ceil(inRange.length / limit));
      const picked = inRange.filter((_, index) => index % stride === 0).slice(0, limit);

      res.set('Cache-Control', 'private, max-age=300');
      res.set('ETag', `"${pool.version}"`);
      res.json({
        data: picked.map((entry) => ({
          id: entry.cardId,
          name: entry.name,
          number: entry.number,
          rarity: entry.rarity,
          set: { id: entry.setId, name: entry.setName },
          ...(entry.imageSmall || entry.imageLarge
            ? {
                images: {
                  small: entry.imageSmall ?? entry.imageLarge,
                  large: entry.imageLarge ?? entry.imageSmall,
                },
              }
            : {}),
          marketPrice: entry.priceCents / 100,
          ...(includeSlabs && entry.psa10Cents != null
            ? { psa10Price: entry.psa10Cents / 100 }
            : {}),
          eraBand: entry.band,
        })),
        count: picked.length,
        total: inRange.length,
        version: pool.version,
        pricesTo: pool.pricesTo,
        source: 'local_database',
        includeSlabs,
      });
    } catch (error) {
      logger.error('Error serving card pool:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: (error as Error).message,
      });
    }
  });

  return router;
}

export default createPoolRouter(packPoolService);
