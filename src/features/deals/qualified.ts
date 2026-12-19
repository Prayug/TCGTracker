/**
 * One plain sentence saying why a listing counts as this exact print: what the
 * listing states, what was assumed and what it leaves out. Pure.
 */
import type { Deal, MatchCheckField, MatchEvidenceCode } from './types';

const FIELD_WORDS: Record<MatchCheckField, string> = {
  single_card: 'single card',
  language: 'language',
  name: 'name',
  number: 'number',
  set: 'set',
  print: 'print',
  grade: 'grade',
  condition: 'condition',
};

const EVIDENCE_WORDS: Record<MatchEvidenceCode, string> = {
  exact_card_number: 'number',
  set_match: 'set',
  name_match: 'name',
  language_match: 'language',
  grade_match: 'grade',
  grading_company_match: 'grading company',
  variant_finish_match: 'finish',
};

/** "a", "a and b", "a, b and c". */
export function joinWords(words: string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

export function qualifiedBecause(deal: Pick<Deal, 'matchChecks' | 'matchEvidence'>): string | null {
  const checks = deal.matchChecks ?? [];
  if (checks.length > 0) {
    const of = (status: string) =>
      checks.filter((check) => check.status === status).map((check) => FIELD_WORDS[check.field]);
    const stated = of('confirmed');
    const assumed = of('assumed');
    const missing = of('not_stated');
    const parts = [
      stated.length ? `stated in the listing: ${joinWords(stated)}` : null,
      assumed.length ? `assumed: ${joinWords(assumed)}` : null,
      missing.length ? `not stated: ${joinWords(missing)}` : null,
    ].filter((part): part is string => part != null);
    if (parts.length === 0) return null;
    const sentence = parts.join('; ');
    return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
  }
  const evidence = Array.from(new Set(deal.matchEvidence.map((code) => EVIDENCE_WORDS[code])));
  return evidence.length ? `Matched on the ${joinWords(evidence)}.` : null;
}
