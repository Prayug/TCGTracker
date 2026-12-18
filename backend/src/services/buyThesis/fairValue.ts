/**
 * Fair value range with a plain-language account of the evidence behind it.
 *
 * The range is the 10th to 90th percentile of the quotes in the 90 calendar
 * days to the cutoff, around a trimmed mean. When that band collapses to one
 * price the explanation says so: a price repeated across forty daily quotes is
 * one observation, not forty.
 */

import { formatDay, toDayNumber } from './clock';
import type { BuyThesisFeatures } from './features';
import type { FairValueRange } from './types';

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function buildFairValue(f: BuyThesisFeatures): FairValueRange | null {
  const w = f.window90;
  if (f.trimmedFairValue == null || f.p10Price == null || f.p90Price == null) return null;
  if (w.observations === 0) return null;

  const until = formatDay(toDayNumber(f.asOfDate) as number);
  const span = `the ${w.windowDays} days to ${until}`;
  let method: string;

  if (w.observations === 1) {
    method = `Only one quote in ${span} (${money(f.trimmedFairValue)}), so there is no range to show yet.`;
  } else if (w.concentrated && w.distinctPrices === 1) {
    method =
      `All ${w.observations} quotes in ${span} are the same price (${money(f.trimmedFairValue)}). ` +
      `That is one repeated price rather than ${w.observations} separate readings, so the range is a single point.`;
  } else if (w.concentrated && w.dispersion && w.modalPrice != null && w.modalShare != null) {
    method =
      `${Math.round(w.modalShare * 100)}% of the ${w.observations} quotes in ${span} sit at ` +
      `${money(w.modalPrice)}, so the range collapses to that price. The quotes moved between ` +
      `${plural(w.independentObservations, 'price level', 'separate price levels')} in all, from ` +
      `${money(w.dispersion.min)} to ${money(w.dispersion.max)}.`;
  } else {
    method =
      `Typical price across ${w.observations} quotes in ${span}, ignoring the highest and lowest tenth. ` +
      `The range covers the middle 80% of those quotes, which moved between ` +
      `${plural(w.independentObservations, 'price level', 'separate price levels')}.`;
  }

  return {
    low: f.p10Price,
    mid: f.trimmedFairValue,
    high: f.p90Price,
    method,
    windowDays: w.windowDays,
    observations: w.observations,
    independentObservations: w.independentObservations,
    concentrated: w.concentrated,
    dispersion: w.dispersion,
  };
}
