/**
 * The scheduled jobs: what runs, when, and in which process.
 *
 * Each job keeps computing exactly what it did before; this file only says
 * when it is due and wraps it in the job runner, which adds the ledger entry,
 * the cross-process lease, retry, cancel and resumable steps (src/ops).
 *
 * Which process runs them is set by TCG_JOBS_ROLE:
 *   all    (default) the API process schedules the jobs itself;
 *   serve  the API process only serves requests, a worker runs the jobs
 *          (`node dist/ops/worker.js`);
 *   worker the worker process: jobs, no HTTP.
 * Isolated mode keeps jobs off regardless (see src/isolated).
 */
import { updatePriceData, recoverMissedPriceUpdates } from './services/dataFetcher';
import { syncCatalogData } from './services/catalogSync';
import { syncOnePieceData } from './services/onePieceSync';
import { backfillCardMappingImages } from './services/cardImageBackfillService';
import type { AlertService } from './services/alertService';
import { getDb } from './db/database';
import { logger } from './utils/logger';
import { systemClock, type Clock } from './ops/clock';
import {
  JobSkipped,
  newWorkerId,
  type JobContext,
  type JobDefinition,
} from './ops/jobRunner';
import { realNotificationsAllowed } from './ops/notificationGuard';
import { readJobsRole, setActiveScheduler } from './ops/runtime';
import { createScheduler, type JobScheduler } from './ops/scheduler';
import type { Schedule } from './ops/schedule';

const TIME_ZONE = 'America/New_York';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const daily = (...times: string[]): Schedule => ({
  kind: 'wallClock',
  timeZone: TIME_ZONE,
  times,
});

/** How late the nightly jobs may still be run after a restart. */
const NIGHTLY_CATCH_UP = { policy: 'once', maxLatenessMs: 12 * HOUR } as const;
const NO_CATCH_UP = { policy: 'skip' } as const;

const numberField = (value: unknown, field: string): number | undefined => {
  const found = (value as Record<string, unknown> | null)?.[field];
  return typeof found === 'number' && Number.isFinite(found) ? found : undefined;
};

/**
 * A step whose failure does not stop the steps after it (as before), but is
 * no longer silent: the run ends as failed, naming the step, and the step
 * stays unfinished so a resumed run does it again.
 */
async function softStep(
  ctx: JobContext,
  failures: string[],
  name: string,
  fn: () => Promise<void>
): Promise<void> {
  try {
    await ctx.step(name, fn);
  } catch (error) {
    ctx.throwIfCancelled();
    const message = (error as Error).message;
    logger.warn(`Job step ${name} failed`, { error: message });
    failures.push(`${name}: ${message}`);
  }
}

const failIfAny = (failures: string[]): void => {
  if (failures.length > 0) throw new Error(failures.join('; '));
};

async function evaluateSmartAlerts(ctx: JobContext, alertService: AlertService): Promise<void> {
  // Evaluating alerts delivers them, so it only happens on real time.
  await ctx.notify('smart alerts', async () => {
    const triggered = await alertService.evaluateAllSmartAlertsFromPrices();
    logger.info('Smart alerts evaluated', { triggered });
  });
}

async function runSignalScrape(ctx: JobContext): Promise<void> {
  const { runSignalScrape: scrape } = await import('./services/scrapers/scraperRunner');
  ctx.setResult(await scrape());
}

export function buildJobDefinitions(alertService: AlertService): JobDefinition[] {
  return [
    {
      name: 'catalog-sync',
      kind: 'ingestion',
      description: 'Pokémon catalog sync, then card image backfill.',
      schedules: [daily('01:30')],
      catchUp: NIGHTLY_CATCH_UP,
      // Catalog upserts are idempotent, so one more try after a provider hiccup is safe.
      retry: { maxAttempts: 2, baseDelayMs: 5 * MINUTE, maxDelayMs: 30 * MINUTE },
      run: async (ctx) => {
        await ctx.step('catalog-sync', async () => {
          ctx.setResult(await syncCatalogData());
        });
        await ctx.step('image-backfill', async () => {
          const images = await backfillCardMappingImages();
          ctx.count({ changed: images.bulkUpdated + images.individuallyUpdated });
        });
      },
    },
    {
      name: 'onepiece-sync',
      kind: 'ingestion',
      description: 'One Piece catalog and price sync.',
      schedules: [daily('01:45')],
      catchUp: NIGHTLY_CATCH_UP,
      retry: { maxAttempts: 2, baseDelayMs: 5 * MINUTE, maxDelayMs: 30 * MINUTE },
      run: async (ctx) => {
        ctx.setResult(await syncOnePieceData());
      },
    },
    {
      name: 'daily-price-update',
      kind: 'ingestion',
      description:
        'Daily price ingest, then image backfill, canonical prices and smart alerts.',
      schedules: [daily('02:00')],
      catchUp: NIGHTLY_CATCH_UP,
      run: async (ctx) => {
        const failures: string[] = [];
        await ctx.step('price-update', async () => {
          const result = await updatePriceData();
          if (result.skipped) {
            throw new JobSkipped((result as { reason?: string }).reason ?? 'nothing to ingest');
          }
          ctx.setResult(result);
          const seen = numberField(result, 'totalPricesProcessed');
          if (seen != null) ctx.count({ seen });
        });
        await ctx.step('image-backfill', async () => {
          const images = await backfillCardMappingImages();
          logger.info('Post-price-update image backfill completed', images);
        });
        await softStep(ctx, failures, 'canonical-prices', async () => {
          const { materializeCanonicalPrices } = await import('./services/canonicalPriceService');
          const canonical = await materializeCanonicalPrices();
          ctx.count({ changed: canonical.upserted });
        });
        await softStep(ctx, failures, 'smart-alerts', () => evaluateSmartAlerts(ctx, alertService));
        failIfAny(failures);
      },
    },
    {
      name: 'price-catch-up',
      kind: 'ingestion',
      description: 'Fills any missing price days, then image backfill and smart alerts.',
      schedules: [
        { kind: 'interval', everyMs: 10 * MINUTE, initialDelayMs: MINUTE },
        daily('16:00'),
      ],
      catchUp: NO_CATCH_UP,
      run: async (ctx) => {
        const failures: string[] = [];
        const result = await recoverMissedPriceUpdates();
        if (result.skipped) {
          throw new JobSkipped((result as { reason?: string }).reason ?? 'nothing to catch up');
        }
        ctx.setResult(result);
        const images = await backfillCardMappingImages();
        logger.info('Post-catch-up image backfill completed', images);
        await softStep(ctx, failures, 'smart-alerts', () => evaluateSmartAlerts(ctx, alertService));
        failIfAny(failures);
      },
    },
    {
      name: 'graded-refresh',
      kind: 'ingestion',
      description: 'Graded price snapshot, the long graded refresh, snapshot again, cache backfill.',
      schedules: [daily('02:30')],
      // Up to six hours of scraping: never started late into the day.
      catchUp: NO_CATCH_UP,
      run: async (ctx) => {
        const { snapshotAllGradedPricesToHistory, backfillGradedHistoryFromCache } = await import(
          './services/gradedPriceService'
        );
        const { runAllCardsRefresh } = await import('./services/gradedRefreshService');
        await ctx.step('snapshot-before', async () => {
          logger.info('Graded history daily snapshot completed', {
            ...(await snapshotAllGradedPricesToHistory()),
          });
        });
        await ctx.step('refresh', async () => {
          ctx.setResult(await runAllCardsRefresh({ maxDurationMs: 6 * HOUR, delayMs: 750 }));
        });
        await ctx.step('snapshot-after', async () => {
          logger.info('Graded history post-scrape snapshot completed', {
            ...(await snapshotAllGradedPricesToHistory()),
          });
        });
        await ctx.step('cache-backfill', async () => {
          logger.info('Graded history cache backfill completed', {
            ...(await backfillGradedHistoryFromCache()),
          });
        });
      },
    },
    {
      name: 'graded-history-catch-up',
      kind: 'ingestion',
      description: 'Graded history backfill from cache and snapshot.',
      schedules: [
        { kind: 'interval', everyMs: 6 * HOUR, initialDelayMs: MINUTE },
        daily('12:00', '18:00'),
      ],
      catchUp: NO_CATCH_UP,
      run: async (ctx) => {
        const { snapshotAllGradedPricesToHistory, backfillGradedHistoryFromCache } = await import(
          './services/gradedPriceService'
        );
        const { withDbJobLock, isSkippedDbJob } = await import('./utils/dbJobLock');
        const result = await withDbJobLock(
          'graded-history-snapshot',
          async () => {
            await backfillGradedHistoryFromCache();
            return snapshotAllGradedPricesToHistory();
          },
          { skipIfBusy: true }
        );
        if (isSkippedDbJob(result)) throw new JobSkipped(result.reason);
        ctx.setResult(result);
      },
    },
    {
      name: 'predictions',
      kind: 'scoring',
      description: 'Card and slab forecasts, then scoring of earlier forecasts against outcomes.',
      schedules: [daily('03:00')],
      catchUp: NIGHTLY_CATCH_UP,
      run: async (ctx) => {
        const { runPredictions } = await import('./services/predictionEngine');
        const { updateActualResults } = await import('./services/forwardTestTracker');
        const { runSlabPredictions } = await import('./services/slabPredictionEngine');
        const { updateSlabActualResults } = await import('./services/slabForwardTest');
        await ctx.step('card-predictions', async () => {
          await runPredictions();
        });
        await ctx.step('card-outcomes', async () => {
          await updateActualResults();
        });
        await ctx.step('slab-predictions', async () => {
          await runSlabPredictions();
        });
        await ctx.step('slab-outcomes', async () => {
          await updateSlabActualResults();
        });
      },
    },
    {
      name: 'quality-and-retention',
      kind: 'report',
      description: 'Data quality report and retention of operational records.',
      schedules: [daily('03:30')],
      catchUp: NIGHTLY_CATCH_UP,
      run: async (ctx) => {
        const { runDataQualityChecks } = await import('./services/dataQualityService');
        const { runRetentionPolicies } = await import('./services/retentionService');
        const quality = await runDataQualityChecks();
        const retention = await runRetentionPolicies();
        ctx.count({
          seen: quality.passed + quality.warned + quality.failed,
          rejected: quality.failed,
          changed: retention.deletedDataQualityRows,
        });
        ctx.setResult({
          passed: quality.passed,
          warned: quality.warned,
          failed: quality.failed,
          ...retention,
        });
      },
    },
    {
      name: 'signal-scrape',
      kind: 'ingestion',
      description: 'External market signal scrape (daily, social sources every six hours, weekly).',
      schedules: [
        daily('04:00'),
        daily('00:30', '06:30', '12:30', '18:30'),
        { kind: 'wallClock', timeZone: TIME_ZONE, times: ['05:00'], weekdays: [0] },
      ],
      catchUp: NO_CATCH_UP,
      run: runSignalScrape,
    },
  ];
}

const TICK_MS = 30 * 1000;
// Give the server time to open the database and answer its first requests
// before any late work from the night is replayed.
const FIRST_TICK_DELAY_MS = 60 * 1000;

const ledgerLog = (
  level: 'info' | 'warn' | 'error',
  message: string,
  meta?: Record<string, unknown>
): void => {
  logger[level](message, meta);
};

export interface RunningJobs {
  scheduler: JobScheduler;
  stop: () => void;
}

/** Start ticking. The only place a job is ever started from. */
export function startJobs(alertService: AlertService, clock: Clock = systemClock): RunningJobs {
  const scheduler = createScheduler({
    db: getDb(),
    clock,
    workerId: newWorkerId(),
    jobs: buildJobDefinitions(alertService),
    log: ledgerLog,
  });
  setActiveScheduler(scheduler);

  const tick = () =>
    void scheduler.tick().catch((error) => {
      logger.error('Job scheduler tick failed', { error: (error as Error).message });
    });
  let stopTicking: (() => void) | null = null;
  const firstTick = setTimeout(() => {
    tick();
    stopTicking = clock.every(TICK_MS, tick);
  }, FIRST_TICK_DELAY_MS);

  // The deal watcher emails listings, so it follows the same rule as every
  // other notification: real time only.
  const notifications = realNotificationsAllowed(clock);
  if (notifications.allowed) {
    void import('./services/dealWatcher')
      .then(({ startDealWatcher }) => startDealWatcher())
      .catch((error) => logger.warn('Deal watcher failed to start', { error: error.message }));
  } else {
    logger.info('Deal watcher not started', { reason: notifications.reason });
  }

  return {
    scheduler,
    stop: () => {
      clearTimeout(firstTick);
      stopTicking?.();
      setActiveScheduler(null);
    },
  };
}

/**
 * Called by the API bootstrap. Schedules jobs in this process unless a
 * separate worker owns them.
 */
export function setupScheduledJobs(alertService: AlertService): void {
  const role = readJobsRole();
  if (role === 'serve') {
    logger.info('Scheduled jobs are not run by this process (TCG_JOBS_ROLE=serve)');
    return;
  }
  startJobs(alertService);
  logger.info('Scheduled jobs started', { role });
}
