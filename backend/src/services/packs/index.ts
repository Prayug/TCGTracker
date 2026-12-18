import { getDb } from '../../db/database';
import { logger } from '../../utils/logger';
import { buildDeterministicImageUrls } from '../cardImageUtils';
import { PackDrawService } from './packDrawService';
import { PackPoolService } from './packPool';
import { SimulatedPullStore } from './simulatedPulls';

/** Process-wide pack services wired to the real database and clock. */
export const packPoolService = new PackPoolService({
  db: getDb,
  now: () => new Date(),
  pause: () => new Promise((resolve) => setImmediate(resolve)),
  onError: (message, error) =>
    logger.warn(message, { error: error instanceof Error ? error.message : String(error) }),
});

export const packDrawService = new PackDrawService(packPoolService, {
  now: () => new Date(),
  resolveImages: async (entry) => {
    if (!entry.setId || !entry.number || entry.band === 'onepiece') return undefined;
    const images = await buildDeterministicImageUrls(entry.setId, entry.number, entry.setName);
    return images ?? undefined;
  },
});

export const simulatedPullStore = new SimulatedPullStore(getDb);
