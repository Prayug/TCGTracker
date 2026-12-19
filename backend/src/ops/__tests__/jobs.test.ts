/**
 * The real job list from jobs.ts, with every provider module replaced: the
 * schedules must be valid, starting the jobs on a simulated clock or in the
 * test environment must never start the deal watcher (it emails people), and
 * the nightly retention must keep the original forecast decisions.
 */
import type sqlite3 from 'sqlite3';
import type { AlertService } from '../../services/alertService';
import { FakeClock, systemClock } from '../clock';
import type { JobContext } from '../jobRunner';
import { createScheduler } from '../scheduler';
import { closeDb, openOpsTestDb } from '../testSupport';

let db: sqlite3.Database;
const mockStartDealWatcher = jest.fn();
const mockRunRetentionPolicies = jest.fn(async (_options?: unknown) => ({
  deletedPredictionRuns: 0,
  deletedDataQualityRows: 2,
  priceHistoryPruned: 0,
}));
const mockRunDataQualityChecks = jest.fn(async () => ({ passed: 3, warned: 1, failed: 1 }));

jest.mock('../../db/database', () => ({ getDb: () => db }));
jest.mock('../../services/dataFetcher', () => ({
  updatePriceData: jest.fn(),
  recoverMissedPriceUpdates: jest.fn(),
}));
jest.mock('../../services/catalogSync', () => ({ syncCatalogData: jest.fn() }));
jest.mock('../../services/onePieceSync', () => ({ syncOnePieceData: jest.fn() }));
jest.mock('../../services/cardImageBackfillService', () => ({
  backfillCardMappingImages: jest.fn(),
}));
jest.mock('../../services/dealWatcher', () => ({
  startDealWatcher: () => mockStartDealWatcher(),
}));
jest.mock('../../services/retentionService', () => ({
  runRetentionPolicies: (options?: unknown) => mockRunRetentionPolicies(options),
}));
jest.mock('../../services/dataQualityService', () => ({
  runDataQualityChecks: () => mockRunDataQualityChecks(),
}));

import { buildJobDefinitions, startJobs } from '../../jobs';

const alertService = {
  evaluateAllSmartAlertsFromPrices: jest.fn(),
} as unknown as AlertService;

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('scheduled job list', () => {
  beforeEach(async () => {
    db = await openOpsTestDb();
    jest.clearAllMocks();
  });
  afterEach(async () => {
    await closeDb(db);
  });

  it('names every job once and gives each a valid schedule', () => {
    const jobs = buildJobDefinitions(alertService);
    const scheduler = createScheduler({
      db,
      clock: new FakeClock('2026-12-18T12:00:00Z'),
      workerId: 'test-worker',
      jobs,
    });
    expect(jobs.map((job) => job.name)).toEqual([
      'catalog-sync',
      'onepiece-sync',
      'daily-price-update',
      'price-catch-up',
      'graded-refresh',
      'graded-history-catch-up',
      'predictions',
      'quality-and-retention',
      'signal-scrape',
    ]);
    expect(new Set(scheduler.describe().map((entry) => entry.job)).size).toBe(jobs.length);
  });

  it('never starts the deal watcher on a simulated clock', async () => {
    const running = startJobs(alertService, new FakeClock('2026-12-18T12:00:00Z'));
    running.stop();
    await flush();
    expect(mockStartDealWatcher).not.toHaveBeenCalled();
  });

  it('never starts the deal watcher in the test environment, even on real time', async () => {
    expect(process.env.NODE_ENV).toBe('test');
    const running = startJobs(alertService, systemClock);
    running.stop();
    await flush();
    expect(mockStartDealWatcher).not.toHaveBeenCalled();
  });

  it('runs the nightly retention without pruning forecast decisions', async () => {
    const job = buildJobDefinitions(alertService).find((j) => j.name === 'quality-and-retention');
    const count = jest.fn();
    const setResult = jest.fn();
    const ctx = {
      count,
      setResult,
      step: async (_name: string, fn: () => Promise<void>) => {
        await fn();
        return true;
      },
      throwIfCancelled: () => undefined,
    } as unknown as JobContext;
    await job!.run(ctx);
    expect(mockRunRetentionPolicies).toHaveBeenCalledTimes(1);
    const options = mockRunRetentionPolicies.mock.calls[0][0] as
      | { prunePredictionRuns?: boolean; prunePriceHistory?: boolean }
      | undefined;
    expect(options?.prunePredictionRuns).toBeFalsy();
    expect(options?.prunePriceHistory).toBeFalsy();
    expect(count).toHaveBeenCalledWith({ seen: 5, rejected: 1, changed: 2 });
  });
});
