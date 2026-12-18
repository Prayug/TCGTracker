/**
 * A backtest at one cutoff scores every card over the same window: its returns
 * are a cross-section, not a sequence of periods. Headline numbers must not
 * depend on the order the cards were listed in, and time-series statistics
 * (an annualized Sharpe ratio, a compounded drawdown) are not defined for it.
 */
import { BacktestCardResult, summarizeBacktest } from '../../../services/backtestEngine';
import { DEFAULT_LABEL_POLICY } from '../policy';

const card = (i: number, actual: number | null): BacktestCardResult => ({
  cardId: `card-${String(i).padStart(2, '0')}`,
  cardName: `Card ${i}`,
  currentPrice: 20 + i,
  predictedReturn: ((i % 7) - 3) / 100,
  actualReturn: actual,
  error: null,
  directionCorrect: actual == null ? null : actual > 0 === (i % 7) - 3 > 0,
  category: i % 5 === 0 ? 'strong_buy' : i % 5 === 1 ? 'avoid' : 'stagnant',
  liquidityScore: 50,
  dataQualityScore: 50,
  riskScore: 50,
  labelStatus: actual == null ? 'missing' : 'resolved',
  labelReason: actual == null ? 'outside_tolerance' : 'in_window',
  basis: 'raw:tcgcsv',
  entryDate: '2026-03-01',
  exitDate: actual == null ? null : '2026-03-31',
  realizedLagDays: actual == null ? null : 0,
});

const cards = Array.from({ length: 24 }, (_, i) =>
  card(i, i % 6 === 5 ? null : Math.round(Math.sin(i * 1.7) * 3000) / 10000)
);

const summarize = (cardResults: BacktestCardResult[]) =>
  summarizeBacktest({
    backtestDate: '2026-03-01',
    windowDays: 30,
    cardResults,
    labels: [],
    benchmark: { medianReturn: 0.01, returnStdDev: 0.1, sampleSize: 24 },
    asset: 'raw',
    purpose: 'research',
    evaluatedAsOf: '2026-06-01',
    policy: DEFAULT_LABEL_POLICY,
    sample: { seed: null, requested: null, candidates: null, drawn: cardResults.length },
    calibration: {
      models: undefined,
      basis: 'none',
      asset: 'raw',
      eligibleLabelCutoff: null,
      rejectedLookAheadHorizons: [],
    },
    presentDayInputs: [],
  });

/** Rounds away summation-order noise (1e-17) so only real differences show. */
const settle = (value: unknown): unknown =>
  typeof value === 'number'
    ? Math.round(value * 1e12) / 1e12
    : Array.isArray(value)
      ? value.map(settle)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, settle(v)]))
        : value;

/** Headline numbers only: the card list itself is reported in input order. */
const headline = (r: ReturnType<typeof summarize>) => {
  const { cardResults: _cards, categoryPerformance, ...rest } = r;
  return settle({
    ...rest,
    categoryPerformance: [...categoryPerformance].sort((a, b) =>
      String(a.category).localeCompare(String(b.category))
    ),
  });
};

describe('one-cutoff backtest summary', () => {
  it('does not depend on the order the cards were listed in', () => {
    const forward = summarize(cards);
    const reversed = summarize([...cards].reverse());
    const shuffled = summarize(cards.map((_, i) => cards[(i * 7) % cards.length]));
    expect(headline(reversed)).toEqual(headline(forward));
    expect(headline(shuffled)).toEqual(headline(forward));
  });

  it('reports no Sharpe ratio or drawdown for a single cross-section of outcomes', () => {
    const result = summarize(cards);
    expect(result.winRate).not.toBeNull();
    expect(result.sharpeRatio).toBeNull();
    expect(result.maxDrawdown).toBeNull();
  });
});
