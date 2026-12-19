import type { IdentifyCandidate } from '../../services/cardScannerApi';

/** Recognition confidence in words, with the number for reference. */
export function confidenceLabel(value: number): { text: string; tone: 'good' | 'check' | 'weak' } {
  const pct = Math.round(value * 100);
  if (pct >= 80) return { text: `Confident match · ${pct}%`, tone: 'good' };
  if (pct >= 50)
    return { text: `Possible match · ${pct}%. Check the set and number.`, tone: 'check' };
  return { text: `Weak match · ${pct}%. This may be a different card.`, tone: 'weak' };
}

/** Match strength for a candidate. A missing score is said to be missing, not shown as 0%. */
export function matchStrength(score: number | null): string {
  if (score == null) return 'Match strength not given';
  return confidenceLabel(Math.max(0, Math.min(1, score))).text;
}

/** Set, number, language and rarity on one line: the details that tell prints apart. */
export function candidateLine(
  candidate: Pick<
    IdentifyCandidate,
    'setName' | 'setCode' | 'number' | 'denominator' | 'language' | 'rarity'
  >
): string {
  const set = candidate.setName ?? candidate.setCode;
  const number = candidate.number
    ? `#${candidate.number}${candidate.denominator ? `/${candidate.denominator}` : ''}`
    : null;
  const language =
    candidate.language && candidate.language.toLowerCase() !== 'en'
      ? candidate.language.toUpperCase()
      : null;
  const parts = [set, number, language, candidate.rarity].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Set and number not given';
}
