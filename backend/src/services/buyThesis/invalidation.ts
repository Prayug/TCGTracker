/**
 * Programmatic invalidation — collector-facing "what would change my mind?"
 *
 * Thresholds come from features measured at the analysis cutoff, and the one
 * dated condition (quotes going stale) counts from the last known quote, so the
 * list reads the same whenever the analysis is re-run for that cutoff.
 */

import { formatDay, toDayNumber } from './clock';
import { percentile, round2 } from './stats';
import type { BuyThesisFeatures } from './features';
import type { BuyCategory, BuyThesisScores, InvalidationCondition } from './types';

/** Matches the staleness line the signals draw: older than this is stale. */
const STALE_AFTER_DAYS = 14;
/** Same gap rule as the 14-day spike: a jump across a longer silence is a re-quote. */
const MAX_SPIKE_GAP_DAYS = 7;

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function buildInvalidationConditions(input: {
  features: BuyThesisFeatures;
  scores: BuyThesisScores;
  category: BuyCategory;
}): InvalidationCondition[] {
  const { features: f, scores, category } = input;
  const conditions: InvalidationCondition[] = [];
  const price = f.currentPrice;
  const prices = f.priceHistory.map((p) => p.marketPrice ?? p.price).filter((p) => p > 0);

  if (price != null && price > 0 && f.trimmedFairValue != null) {
    const upsideBreak = round2(f.trimmedFairValue * 1.08);
    const downsideBreak = round2(f.trimmedFairValue * 0.92);
    if (category === 'strong_buy' || category === 'buy' || category === 'watch') {
      conditions.push({
        id: 'price_above_fair_band',
        description: `If it runs past about ${money(upsideBreak)}, it's less of a deal — I'd wait for a dip.`,
        metric: 'currentPrice',
        currentValue: price,
        threshold: upsideBreak,
        direction: 'above',
      });
    }
    if (category === 'avoid' || category === 'high_risk' || category === 'hold_fair_value') {
      conditions.push({
        id: 'price_below_fair_band',
        description: `If it comes down under about ${money(downsideBreak)}, I'd look again.`,
        metric: 'currentPrice',
        currentValue: price,
        threshold: downsideBreak,
        direction: 'below',
      });
    }
  }

  const moves: number[] = [];
  for (let i = 1; i < f.priceHistory.length; i++) {
    const prev = f.priceHistory[i - 1];
    const curr = f.priceHistory[i];
    const gap = (toDayNumber(curr.date) as number) - (toDayNumber(prev.date) as number);
    if (gap > MAX_SPIKE_GAP_DAYS) continue;
    const prevPrice = prev.marketPrice ?? prev.price;
    const currPrice = curr.marketPrice ?? curr.price;
    if (prevPrice > 0 && currPrice > 0) {
      moves.push(Math.abs(((currPrice - prevPrice) / prevPrice) * 100));
    }
  }
  const p90Move = percentile(moves, 0.9);
  if (p90Move != null && (category === 'strong_buy' || category === 'buy')) {
    // A price that sits still has no usual jump to compare against: "beyond ~0%"
    // would be true of any change at all, so say that instead.
    const still = p90Move < 0.05;
    const neverMoved = moves.every((m) => m === 0);
    conditions.push({
      id: 'volatility_break',
      description: still
        ? `It ${neverMoved ? "hasn't" : 'has barely'} moved between quotes so far, so any sudden jump would make me look again.`
        : `A single jump beyond ~${p90Move.toFixed(p90Move < 1 ? 1 : 0)}% between quotes would make me treat this as a chase.`,
      metric: 'absDayMovePct',
      currentValue: f.maxSpike14d,
      threshold: round2(p90Move),
      direction: 'above',
    });
  }

  if (f.movingAverages.ma30 != null && price != null) {
    const ma30 = f.movingAverages.ma30;
    if (category === 'strong_buy' || category === 'buy' || category === 'watch') {
      conditions.push({
        id: 'lose_ma30',
        description: `If it slips under about ${money(ma30)} (its average over the last 30 days), I'd stop adding.`,
        metric: 'priceVsMa30',
        currentValue: price,
        threshold: round2(ma30),
        direction: 'below',
      });
    } else if (category === 'avoid' || category === 'high_risk') {
      conditions.push({
        id: 'reclaim_ma30',
        description: `If it climbs back over about ${money(ma30)} (its average over the last 30 days), the chart starts looking healthier.`,
        metric: 'priceVsMa30',
        currentValue: price,
        threshold: round2(ma30),
        direction: 'above',
      });
    }
  }

  if (scores.liquidity < 45 && f.avgVolume30d != null) {
    const need = round2(Math.max(5, f.avgVolume30d * 2));
    conditions.push({
      id: 'liquidity_improve',
      description: `More regular sales (busier than ~${need} lately) would make the market easier to trust.`,
      metric: 'avgVolume30d',
      currentValue: f.avgVolume30d,
      threshold: need,
      direction: 'above',
    });
  }

  if (prices.length >= 20) {
    const p10 = percentile(prices, 0.1);
    const p90 = percentile(prices, 0.9);
    if (p10 != null && p90 != null && price != null) {
      // The band has collapsed when both ends are the same price to the cent:
      // the history is one price repeated, not a range, and is described as such.
      const collapsed = Math.round(p10 * 100) === Math.round(p90 * 100);
      const lowest = Math.min(...prices);
      const highest = Math.max(...prices);
      const description = !collapsed
        ? `Leaving its usual ${money(p10)}–${money(p90)} neighborhood would change this advice.`
        : Math.round(lowest * 100) === Math.round(highest * 100)
          ? `All ${prices.length} prices on record are ${money(p10)}, so any move away from that would change this advice.`
          : `Nearly every price on record is ${money(p10)} (the rest run from ${money(lowest)} to ${money(highest)}), so a lasting move away from it would change this advice.`;
      conditions.push({
        id: 'leave_history_band',
        description,
        metric: 'currentPrice',
        currentValue: price,
        threshold: collapsed ? round2(p10) : price < (p10 + p90) / 2 ? p10 : p90,
        direction: 'outside',
      });
    }
  }

  if (
    f.lastDate != null &&
    f.daysSinceLastQuote != null &&
    f.daysSinceLastQuote <= STALE_AFTER_DAYS
  ) {
    const staleDay = (toDayNumber(f.lastDate) as number) + STALE_AFTER_DAYS + 1;
    conditions.push({
      id: 'quotes_go_stale',
      description: `If no new price shows up by ${formatDay(staleDay)}, this read is out of date.`,
      metric: 'daysSinceLastQuote',
      currentValue: f.daysSinceLastQuote,
      threshold: STALE_AFTER_DAYS,
      direction: 'above',
    });
  }

  return conditions.slice(0, 6);
}
