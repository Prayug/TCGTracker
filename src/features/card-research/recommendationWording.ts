import { formatCurrency } from '../../utils/cardDisplay';

/** A price range in words. Identical ends are one figure, never "$x – $x". */
export interface RangeWording {
  collapsed: boolean;
  /** "$1,500.00 – $1,876.17", or the single figure when the band collapsed. */
  text: string;
  /** Said under a collapsed band. */
  note: string | null;
}

export function rangeWording(low: number | null, high: number | null): RangeWording | null {
  if (low == null || high == null || !Number.isFinite(low) || !Number.isFinite(high)) return null;
  const lo = Math.round(Math.min(low, high) * 100);
  const hi = Math.round(Math.max(low, high) * 100);
  if (lo === hi) {
    return {
      collapsed: true,
      text: formatCurrency(lo / 100),
      note: 'Evidence is concentrated: the low and high are the same price, so there is no band to show.',
    };
  }
  return {
    collapsed: false,
    text: `${formatCurrency(lo / 100)} – ${formatCurrency(hi / 100)}`,
    note: null,
  };
}

/** Internal method identifiers the analysis service has sent, in plain words. */
const METHOD_WORDS: Record<string, string> = {
  trimmed_mean_90d_with_percentile_band:
    'Typical price over the last 90 days, ignoring the highest and lowest tenth; the range covers the middle 80% of quotes.',
  trimmed_mean_90d:
    'Typical price over the last 90 days, ignoring the highest and lowest tenth of quotes.',
  median_90d: 'Middle price of the quotes in the last 90 days.',
  last_observation: 'The most recent observed price.',
};

/** An identifier rather than a sentence: no spaces and at least one underscore or camel hump. */
function isIdentifier(text: string): boolean {
  return !/\s/.test(text) && (/_/.test(text) || /[a-z][A-Z]/.test(text));
}

/**
 * How the range was worked out, for people. The service writes sentences
 * now; an identifier from an older analysis is translated or replaced, never
 * printed raw.
 */
export function methodWords(method: string | null | undefined): string | null {
  const text = method?.trim();
  if (!text) return null;
  if (METHOD_WORDS[text]) return METHOD_WORDS[text];
  if (isIdentifier(text)) return 'Worked out from the observed prices for this print.';
  return text;
}

const TIER_WORDS: Record<string, string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
};

/**
 * The stated confidence, matched to the evidence: a collapsed band or a
 * single observation never reads as high confidence, whatever the score.
 */
export function confidenceWords(input: {
  tier: string;
  score: number;
  collapsed: boolean;
  observations?: number | null;
}): { label: string; note: string | null } {
  const thin = input.observations != null && input.observations <= 1;
  if (input.collapsed || thin) {
    return {
      label: 'Low confidence',
      note: thin
        ? 'One observation only. The analysis score is not evidence on its own.'
        : `Evidence is concentrated on one price, so the analysis score (${Math.round(input.score)}/100) overstates what is known.`,
    };
  }
  return {
    label: `${TIER_WORDS[input.tier] ?? 'Confidence not stated'} · score ${Math.round(input.score)}/100`,
    note: null,
  };
}
