/**
 * Confidence = evidence reliability, NOT bullishness.
 * Strong Buy + Low Confidence is a valid combination.
 *
 * Reasons are written for collectors: they name what was (or was not) observed,
 * measured to the analysis cutoff.
 */

import { clamp, round2 } from './stats';
import type { BuyThesisFeatures } from './features';
import type { BuyThesisSignal, ConfidenceTier, FakeOpportunityFlag } from './types';

/** Graded prices older than this at the cutoff count against confidence. */
const GRADED_PRICE_REFRESH_DAYS = 30;

/** Critical flags in words. Flags already explained by another reason map to null. */
const CRITICAL_FLAG_REASONS: Record<string, string | null> = {
  buyout_looking: 'a sudden run-up in the last two weeks',
  stale_data: null,
  source_inconsistency: null,
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function computeConfidence(input: {
  features: BuyThesisFeatures;
  signals: BuyThesisSignal[];
  flags: FakeOpportunityFlag[];
  predictionConfidence?: number | null;
  /** Age of the graded prices at the cutoff, when they were dated and used. */
  gradedPriceAgeDays?: number | null;
}): { tier: ConfidenceTier; score: number; reasons: string[] } {
  const { features: f, flags } = input;
  const reasons: string[] = [];
  let score = 45;

  const quotes = `${plural(f.historyLength, 'quote', 'quotes')} over ${plural(f.spanDays, 'day', 'days')}`;
  if (f.historyLength >= 90) {
    score += 18;
    reasons.push(quotes);
  } else if (f.historyLength >= 30) {
    score += 12;
    reasons.push(quotes);
  } else if (f.historyLength >= 14) {
    score += 5;
    reasons.push(`sparse history: ${quotes}`);
  } else if (f.historyLength >= 2) {
    score -= 15;
    reasons.push(`very sparse history: ${quotes}`);
  } else {
    score -= 35;
    reasons.push(f.historyLength === 1 ? 'a single quote' : 'no price history');
  }

  if (f.spanDays >= 180) {
    score += 8;
  } else if (f.spanDays < 30 && f.historyLength > 0) {
    score -= 10;
    if (f.historyLength >= 30)
      reasons.push(`all of it within ${plural(f.spanDays, 'day', 'days')}`);
  }

  // A price repeated day after day is availability, not fresh evidence.
  const w = f.window90;
  if (w.observations >= 14 && w.independentObservations <= 2) {
    score -= 8;
    reasons.push(
      `${w.observations} quotes in the last ${w.windowDays} days but only ` +
        plural(w.independentObservations, 'separate price', 'separate prices')
    );
  }

  if (f.daysSinceLastQuote != null) {
    if (f.daysSinceLastQuote <= 3) score += 8;
    else if (f.daysSinceLastQuote <= 7) score += 4;
    else if (f.daysSinceLastQuote > 30) {
      score -= 25;
      reasons.push(`last quote ${f.daysSinceLastQuote} days before this read`);
    } else if (f.daysSinceLastQuote > 14) {
      score -= 12;
      reasons.push(`last quote ${f.daysSinceLastQuote} days before this read`);
    }
  }

  if (f.avgVolume30d != null && f.avgVolume30d >= 20) {
    score += 6;
  } else if (f.avgVolume30d != null && f.avgVolume30d < 3) {
    score -= 10;
    reasons.push('very few recorded sales in the last 30 days');
  }

  if (f.sourceSpreadPct != null && f.sourceSpreadPct > 20) {
    score -= 12;
    reasons.push(`price sources ${Math.round(f.sourceSpreadPct)}% apart`);
  }

  if (input.gradedPriceAgeDays != null && input.gradedPriceAgeDays > GRADED_PRICE_REFRESH_DAYS) {
    score -= 4;
    reasons.push(`graded prices ${input.gradedPriceAgeDays} days old`);
  }

  const dq = input.signals.find((s) => s.id === 'data_quality');
  if (dq && dq.evidence.dataQualityProxy != null) {
    const proxy = Number(dq.evidence.dataQualityProxy);
    score += clamp((proxy - 50) / 5, -10, 10);
  }

  // Prediction confidence informs reliability of the forecast signal only —
  // it should not inflate overall confidence when other evidence is weak.
  if (input.predictionConfidence != null) {
    const blend = clamp((input.predictionConfidence - 50) / 10, -5, 5);
    score += blend * 0.5;
  }

  for (const flag of flags) {
    if (flag.severity === 'critical') {
      score -= 15;
      const reason =
        flag.id in CRITICAL_FLAG_REASONS
          ? CRITICAL_FLAG_REASONS[flag.id]
          : flag.message.replace(/[.!?]+$/, '');
      if (reason) reasons.push(reason);
    } else if (flag.severity === 'warn') {
      score -= 6;
    }
  }

  score = round2(clamp(score, 5, 95));
  const tier: ConfidenceTier = score >= 70 ? 'high' : score >= 45 ? 'medium' : 'low';

  if (reasons.length === 0) {
    reasons.push(tier === 'high' ? 'dense recent market data' : 'limited corroborating evidence');
  }

  return { tier, score, reasons: reasons.slice(0, 6) };
}
