/**
 * Research command: run the raw or slab backtest on a seeded sample and score
 * the same forecasts twice, once with the shared label policy and once with
 * the outcome rule the engine used before it. Predictions are held fixed, so
 * every difference in the output is the label policy.
 *
 * It only runs against a private database under an `.isolated` directory and
 * never records a run or a calibration sample.
 *
 *   DATABASE_PATH=/abs/.isolated/run/NAME/tcg.db \
 *     npx ts-node --transpile-only src/research/labels/compareLabelPolicies.ts \
 *     --asset raw --cutoffs 2026-08-15,2026-09-15 --windows 30,90 \
 *     --sample 300 --seed 20261218 --now 2026-12-17 --out /abs/out.json
 */
import fs from 'fs';
import path from 'path';
import { getDb, getDatabasePath } from '../../db/database';
import { BacktestCardResult, BacktestResult, runBacktest } from '../../services/backtestEngine';
import { runSlabBacktest } from '../../services/slabBacktestEngine';
import { computeValidationMetrics } from '../../services/validationMetrics';
import { labelMigrations } from './migrations';
import { legacyRawOutcome, legacySlabOutcome } from './legacyLabels';
import { LabelCoverage, daysBetween, targetDateFor } from './policy';

type Asset = 'raw' | 'psa10';

export interface PolicyScore {
  /** Cards with an outcome under this rule. */
  scored: number;
  meanReturn: number | null;
  medianReturn: number | null;
  /** Share of outcomes that are exactly 0%. */
  zeroReturnShare: number | null;
  upShare: number | null;
  modelMae: number | null;
  flatMae: number | null;
  beatsFlat: boolean | null;
  directionalAccuracy: number | null;
  rankIC: number | null;
  /** Mean / worst distance in days between the quote used and the target date. */
  meanAbsLagDays: number | null;
  maxAbsLagDays: number | null;
}

export interface ComparisonRun {
  asset: Asset;
  cutoff: string;
  windowDays: number;
  evaluatedAsOf: string;
  sample: BacktestResult['sample'];
  cardsScored: number;
  labelCoverage: LabelCoverage;
  basisCounts: Record<string, number>;
  entryDates: { first: string | null; last: string | null };
  exitDates: { first: string | null; last: string | null };
  oldPolicy: PolicyScore;
  newPolicy: PolicyScore;
  /** Cards the old rule scored that the new policy calls missing or immature. */
  oldOnly: number;
  /** Cards only the new policy can score. */
  newOnly: number;
  /** Old outcomes that were the entry quote itself (start-only histories). */
  oldUsedEntryQuote: number;
  seconds: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function scorePolicy(
  pairs: Array<{ predicted: number; actual: number; lagDays: number | null }>
): PolicyScore {
  const actuals = pairs.map((p) => p.actual);
  const metrics = computeValidationMetrics(pairs);
  const directional = pairs.filter((p) => p.predicted !== 0 && p.actual !== 0);
  const flatMae = mean(actuals.map((a) => Math.abs(a)));
  const lags = pairs.filter((p) => p.lagDays !== null).map((p) => Math.abs(p.lagDays as number));
  return {
    scored: pairs.length,
    meanReturn: mean(actuals),
    medianReturn: median(actuals),
    zeroReturnShare: pairs.length ? actuals.filter((a) => a === 0).length / pairs.length : null,
    upShare: pairs.length ? actuals.filter((a) => a > 0).length / pairs.length : null,
    modelMae: metrics.mae,
    flatMae,
    beatsFlat: metrics.mae !== null && flatMae !== null ? metrics.mae < flatMae : null,
    directionalAccuracy: directional.length
      ? directional.filter((p) => p.predicted > 0 === p.actual > 0).length / directional.length
      : null,
    rankIC: metrics.rankIC,
    meanAbsLagDays: mean(lags),
    maxAbsLagDays: lags.length ? Math.max(...lags) : null,
  };
}

async function compareRun(
  asset: Asset,
  cutoff: string,
  windowDays: number,
  sampleSize: number,
  seed: number,
  now: string
): Promise<ComparisonRun> {
  const started = process.hrtime();
  const options = { now, seed, persist: false } as const;
  const result =
    asset === 'raw'
      ? await runBacktest(cutoff, windowDays, undefined, undefined, sampleSize, undefined, options)
      : await runSlabBacktest(cutoff, windowDays, undefined, undefined, { ...options, sampleSize });

  const target = targetDateFor(cutoff, windowDays);
  const oldPairs: Array<{ predicted: number; actual: number; lagDays: number | null }> = [];
  const newPairs: typeof oldPairs = [];
  const basisCounts: Record<string, number> = {};
  let oldOnly = 0;
  let newOnly = 0;
  let oldUsedEntryQuote = 0;
  const entryDates: string[] = [];
  const exitDates: string[] = [];

  for (const card of result.cardResults as BacktestCardResult[]) {
    if (card.basis) basisCounts[card.basis] = (basisCounts[card.basis] ?? 0) + 1;
    if (card.entryDate) entryDates.push(card.entryDate);
    if (card.exitDate) exitDates.push(card.exitDate);

    const legacy =
      asset === 'raw'
        ? await legacyRawOutcome(card.uniqueIdentifier ?? '', cutoff, windowDays)
        : await legacySlabOutcome(card.cardId, cutoff, windowDays);
    const oldActual =
      legacy.price && legacy.price > 0 && card.currentPrice > 0
        ? (legacy.price - card.currentPrice) / card.currentPrice
        : null;
    if (oldActual !== null) {
      if (legacy.date !== null && legacy.date <= cutoff) oldUsedEntryQuote++;
      oldPairs.push({
        predicted: card.predictedReturn,
        actual: oldActual,
        lagDays: legacy.date ? daysBetween(target, legacy.date) : null,
      });
    }
    if (card.actualReturn !== null) {
      newPairs.push({
        predicted: card.predictedReturn,
        actual: card.actualReturn,
        lagDays: card.realizedLagDays,
      });
    }
    if (oldActual !== null && card.actualReturn === null) oldOnly++;
    if (oldActual === null && card.actualReturn !== null) newOnly++;
  }

  entryDates.sort();
  exitDates.sort();
  return {
    asset,
    cutoff,
    windowDays,
    evaluatedAsOf: result.evaluatedAsOf,
    sample: result.sample,
    cardsScored: result.cardResults.length,
    labelCoverage: result.labelCoverage,
    basisCounts,
    entryDates: { first: entryDates[0] ?? null, last: entryDates[entryDates.length - 1] ?? null },
    exitDates: { first: exitDates[0] ?? null, last: exitDates[exitDates.length - 1] ?? null },
    oldPolicy: scorePolicy(oldPairs),
    newPolicy: scorePolicy(newPairs),
    oldOnly,
    newOnly,
    oldUsedEntryQuote,
    seconds: Math.round(process.hrtime(started)[0] * 10 + process.hrtime(started)[1] / 1e8) / 10,
  };
}

function argument(name: string, fallback?: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (value === undefined && fallback === undefined) throw new Error(`Missing --${name}`);
  return value ?? (fallback as string);
}

async function main(): Promise<void> {
  const dbPath = getDatabasePath();
  if (!dbPath.split(path.sep).includes('.isolated')) {
    throw new Error(
      `Refusing to run: ${dbPath} is not under an .isolated directory. ` +
        'Clone the snapshot to a private copy first.'
    );
  }
  const asset = argument('asset') as Asset;
  if (asset !== 'raw' && asset !== 'psa10') throw new Error('--asset must be raw or psa10');
  const cutoffs = argument('cutoffs').split(',');
  const windows = argument('windows').split(',').map(Number);
  const sampleSize = Number(argument('sample', '300'));
  const seed = Number(argument('seed', '20261218'));
  const now = argument('now');
  const out = argument('out');

  // The private copy needs the research columns the engines read.
  for (const migration of labelMigrations) await migration.up(getDb());

  const runs: ComparisonRun[] = [];
  for (const cutoff of cutoffs) {
    for (const windowDays of windows) {
      const run = await compareRun(asset, cutoff, windowDays, sampleSize, seed, now);
      runs.push(run);
      fs.writeFileSync(out, JSON.stringify({ asset, seed, sampleSize, now, runs }, null, 2));
      process.stdout.write(
        `${asset} ${cutoff} ${windowDays}d: scored old ${run.oldPolicy.scored} / new ${run.newPolicy.scored} ` +
          `of ${run.cardsScored} cards in ${run.seconds}s\n`
      );
    }
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
      process.exit(1);
    });
}
