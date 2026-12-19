/**
 * A synthetic market frozen at one cutoff, and the future that arrives after
 * it. Used by the time-travel tests: everything here is invented.
 */
import { dbRun } from '../../db/promisified';
import { addDays } from '../labels/policy';
import { seededRandom } from './seeded';
import {
  Quote,
  addPopulation,
  addRawCard,
  addRawQuotes,
  addSlabCard,
  addSlabQuotes,
  syntheticPath,
} from './syntheticMarket';

export const SCENARIO_CUTOFF = '2026-03-01';
const HISTORY_DAYS = 120;
const FUTURE_DAYS = 45;

export interface Scenario {
  cutoff: string;
  rawCardIds: string[];
  slabCardIds: string[];
  /** Cards whose price explodes after the cutoff. */
  spikedRawCardId: string;
  spikedSlabCardId: string;
  /** Slab whose present-day mark collapses after the cutoff. */
  crashedSlabCardId: string;
  /** Cards that only start trading after the cutoff. */
  futureOnlyRawCardId: string;
  futureOnlySlabCardId: string;
  /** Last pre-cutoff quote per id, to continue each path into the future. */
  lastPrice: Record<string, number>;
}

const pad = (n: number) => String(n).padStart(2, '0');

async function addCalibrationSample(sample: {
  horizon: number;
  cardId: string;
  predictionDate: string;
  signal: number;
  actual: number;
  asset?: 'raw' | 'psa10';
}): Promise<void> {
  const asset = sample.asset ?? 'raw';
  await dbRun(
    `INSERT INTO calibration_samples
       (horizon, card_id, run_id, signal_score, predicted_return, actual_return, source,
        prediction_date, asset, label_observed_on, label_policy_version)
     VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'forecast-label/1')`,
    [
      sample.horizon,
      sample.cardId,
      sample.signal,
      sample.signal * 0.1,
      sample.actual,
      asset === 'raw' ? 'forward_test' : 'slab_forward_test',
      sample.predictionDate,
      asset,
      addDays(sample.predictionDate, sample.horizon),
    ]
  );
}

/**
 * Calibration outcomes for one period. `relation` maps a signal to the return
 * that followed, so a later period can teach the model something different.
 */
export async function addCalibrationPeriod(options: {
  tag: string;
  firstPredictionDate: string;
  count: number;
  relation: (signal: number) => number;
  seed: number;
}): Promise<void> {
  const random = seededRandom(options.seed);
  for (const horizon of [7, 30]) {
    for (let k = 0; k < options.count; k++) {
      const signal = (k / (options.count - 1) - 0.5) * 1.2;
      await addCalibrationSample({
        horizon,
        cardId: `${options.tag}-${pad(k)}`,
        predictionDate: addDays(options.firstPredictionDate, k % 20),
        signal,
        actual: options.relation(signal) + (random() - 0.5) * 0.02,
      });
    }
  }
}

/** Raw cards, PSA 10 slabs, populations and matured calibration labels, all dated on or before the cutoff. */
export async function buildScenario(cutoff = SCENARIO_CUTOFF): Promise<Scenario> {
  const start = addDays(cutoff, -HISTORY_DAYS);
  const lastPrice: Record<string, number> = {};
  const rawCardIds: string[] = [];
  for (let i = 1; i <= 14; i++) {
    const cardId = `tt-raw-${pad(i)}`;
    const uid = await addRawCard({
      cardId,
      cardName: `Raw Card ${pad(i)}`,
      cardNumber: `${i}/100`,
    });
    const quotes = syntheticPath({
      start,
      points: HISTORY_DAYS + 1,
      startPrice: 20 + i * 7,
      drift: ((i % 5) - 2) * 0.0015,
      noise: 0.015,
      seed: i,
    });
    await addRawQuotes(uid, quotes);
    lastPrice[cardId] = quotes[quotes.length - 1][1];
    rawCardIds.push(cardId);
  }

  const slabCardIds: string[] = [];
  for (let i = 1; i <= 8; i++) {
    const cardId = `tt-slab-${pad(i)}`;
    await addRawCard({ cardId, cardName: `Slab Card ${pad(i)}`, cardNumber: `${50 + i}/100` });
    const quotes = syntheticPath({
      start,
      points: HISTORY_DAYS + 1,
      startPrice: 120 + i * 40,
      drift: ((i % 4) - 1.5) * 0.002,
      noise: 0.02,
      seed: 100 + i,
    });
    await addSlabQuotes(cardId, quotes);
    lastPrice[cardId] = quotes[quotes.length - 1][1];
    await addSlabCard({ cardId, cardName: `Slab Card ${pad(i)}`, currentPrice: lastPrice[cardId] });
    await addPopulation(cardId, addDays(cutoff, -30), 500 + i * 10);
    slabCardIds.push(cardId);
  }

  // Labels that had fully matured before the cutoff: higher signal, higher return.
  await addCalibrationPeriod({
    tag: 'tt-known',
    firstPredictionDate: addDays(cutoff, -100),
    count: 48,
    relation: (signal) => 0.02 + signal * 0.25,
    seed: 7,
  });

  return {
    cutoff,
    rawCardIds,
    slabCardIds,
    spikedRawCardId: rawCardIds[2],
    spikedSlabCardId: slabCardIds[1],
    crashedSlabCardId: slabCardIds[4],
    futureOnlyRawCardId: 'tt-raw-winner',
    futureOnlySlabCardId: 'tt-slab-winner',
    lastPrice,
  };
}

function futurePath(scenario: Scenario, cardId: string, multiple: number, seed: number): Quote[] {
  const drift = Math.pow(multiple, 1 / FUTURE_DAYS) - 1;
  return syntheticPath({
    start: scenario.cutoff,
    points: FUTURE_DAYS + 1,
    startPrice: scenario.lastPrice[cardId],
    drift,
    noise: 0.01,
    seed,
  }).slice(1);
}

/**
 * Everything that happens after the cutoff: ordinary trading, a 25x spike, a
 * collapse, a population jump, cards that only start trading now, and a later
 * batch of calibration outcomes that contradicts the earlier one.
 */
export async function appendFuture(scenario: Scenario): Promise<void> {
  const { cutoff } = scenario;
  for (const [i, cardId] of scenario.rawCardIds.entries()) {
    const multiple = cardId === scenario.spikedRawCardId ? 25 : 1 + ((i % 3) - 1) * 0.1;
    await addRawQuotes(`${cardId}:holofoil`, futurePath(scenario, cardId, multiple, 200 + i));
  }
  for (const [i, cardId] of scenario.slabCardIds.entries()) {
    const multiple =
      cardId === scenario.spikedSlabCardId
        ? 25
        : cardId === scenario.crashedSlabCardId
          ? 0.02
          : 1 + ((i % 3) - 1) * 0.1;
    const quotes = futurePath(scenario, cardId, multiple, 300 + i);
    await addSlabQuotes(cardId, quotes);
    // The present-day table follows the market.
    await addSlabCard({
      cardId,
      cardName: `Slab Card ${cardId.slice(-2)}`,
      currentPrice: quotes[quotes.length - 1][1],
    });
    await addPopulation(cardId, addDays(cutoff, 10), (500 + (i + 1) * 10) * 10);
  }

  const winnerStart = addDays(cutoff, 1);
  const rawWinner = await addRawCard({
    cardId: scenario.futureOnlyRawCardId,
    cardName: 'Future Only Raw',
    cardNumber: '99/100',
  });
  await addRawQuotes(
    rawWinner,
    syntheticPath({
      start: winnerStart,
      points: FUTURE_DAYS,
      startPrice: 30,
      drift: 0.06,
      seed: 401,
    })
  );
  const slabWinner = syntheticPath({
    start: winnerStart,
    points: FUTURE_DAYS,
    startPrice: 200,
    drift: 0.06,
    seed: 402,
  });
  await addRawCard({
    cardId: scenario.futureOnlySlabCardId,
    cardName: 'Future Only Slab',
    cardNumber: '98/100',
  });
  await addSlabQuotes(scenario.futureOnlySlabCardId, slabWinner);
  await addSlabCard({
    cardId: scenario.futureOnlySlabCardId,
    cardName: 'Future Only Slab',
    currentPrice: slabWinner[slabWinner.length - 1][1],
  });
  await addPopulation(scenario.futureOnlySlabCardId, addDays(cutoff, 10), 40);

  // A later training period in which high signals lost money.
  await addCalibrationPeriod({
    tag: 'tt-later',
    firstPredictionDate: addDays(cutoff, 3),
    count: 90,
    relation: (signal) => 0.4 - signal * 0.6,
    seed: 8,
  });
}
