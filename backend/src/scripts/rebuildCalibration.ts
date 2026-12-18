/**
 * Full calibration reset + rebuild.
 *
 * The old sample pool was unusable: 634k of 830k 7d samples came from stale
 * June-era rows that predate any prediction run, bucket keys mixed scales
 * (v3.x stored post-calibration expected returns via a COALESCE fallback), and
 * the backtest harvest produced zero samples because card_mappings.rarity was
 * blank. This script purges everything, re-harvests from the current engine
 * (raw signal keys on one scale), and rebuilds the curves.
 *
 * Usage: npx ts-node src/scripts/rebuildCalibration.ts
 */
import { initializeDatabase, getDb } from '../db/database';
import { runMigrations } from '../db/migrations';
import {
  collectForwardTestSamples,
  collectSlabForwardTestSamples,
  harvestBacktestSamples,
  rebuildAllCalibrationModels,
  getCalibrationStatus,
} from '../services/returnCalibration';
import { DEFAULT_BACKTEST_SEED } from '../services/backtestEngine';
import { addDays, lastCompleteDay } from '../research/labels';
import { logger } from '../utils/logger';

const SAMPLE_SIZE = 2500;

/** Cutoffs counted back from the last fully ingested day, so a re-run on the same data repeats. */
function cutoffs(now: string, weeksBefore: number[]): string[] {
  return weeksBefore.map((w) => addDays(now, -w * 7));
}

async function main() {
  logger.info('Initializing database + running migrations...');
  await initializeDatabase();
  const db = getDb();
  await runMigrations(db);

  logger.info('Purging calibration_samples + calibration_model...');
  await new Promise<void>((resolve, reject) => {
    db.serialize(() => {
      db.run('DELETE FROM calibration_samples', (err) => (err ? reject(err) : resolve()));
    });
  });
  await new Promise<void>((resolve, reject) => {
    db.run('DELETE FROM calibration_model', (err) => (err ? reject(err) : resolve()));
  });

  // Forward-test samples: only runs that recorded a true raw signal_score
  // (v4.0.0+) are eligible; v3.x rows are scale-polluted and stay out.
  const now = lastCompleteDay();
  logger.info('Collecting forward-test samples (signal_score IS NOT NULL)...');
  const ft = await collectForwardTestSamples(undefined, { now });
  const slabFt = await collectSlabForwardTestSamples(undefined, { now });
  logger.info(`Forward-test samples collected: ${ft} raw, ${slabFt} PSA 10`);

  // Backtest harvest: every cutoff is far enough back that its outcome window
  // has closed; a cutoff whose labels are not mature yet is skipped.
  const harvests: Array<{ days: number; cutoffs: string[] }> = [
    { days: 7, cutoffs: cutoffs(now, [2, 3, 4]) },
    { days: 30, cutoffs: cutoffs(now, [5, 7, 9]) },
    { days: 90, cutoffs: cutoffs(now, [15, 18, 21]) },
  ];
  for (const h of harvests) {
    logger.info(`Harvesting ${h.days}d backtest samples at ${h.cutoffs.join(', ')}...`);
    const stored = await harvestBacktestSamples(h.cutoffs, h.days, SAMPLE_SIZE, {
      now,
      seed: DEFAULT_BACKTEST_SEED,
    });
    logger.info(`${h.days}d backtest samples stored: ${stored}`);
  }

  logger.info('Rebuilding calibration models...');
  for (const asset of ['raw', 'psa10'] as const) {
    const models = await rebuildAllCalibrationModels(asset, { now });
    for (const s of getCalibrationStatus(models)) {
      logger.info(
        `Calibration ${asset} ${s.horizon}d: samples=${s.sampleCount} bias=${s.bias} ` +
          `marketMedian=${s.marketMedianReturn} builtAt=${s.builtAt}`
      );
    }
  }

  logger.info('Calibration rebuild complete.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
