import { PackPull } from '../../types/pokemon';
import { formatCurrency } from '../../utils/cardDisplay';
import type { CatalogBracket, CatalogMode } from './types';

export type PullVisualKind = 'raw' | 'psa' | 'cgc' | 'bgs';

export interface PullTheme {
  kind: PullVisualKind;
  label: string;
  hitLabel: string;
}

const PULL_THEMES: Record<PullVisualKind, PullTheme> = {
  raw: { kind: 'raw', label: 'Raw', hitLabel: 'Pulled' },
  psa: { kind: 'psa', label: 'PSA 10', hitLabel: 'PSA 10' },
  cgc: { kind: 'cgc', label: 'CGC 10', hitLabel: 'CGC 10' },
  bgs: { kind: 'bgs', label: 'BGS 10', hitLabel: 'BGS 10' },
};

export function pullVisualKind(
  pull: Pick<PackPull, 'pullKind' | 'grader' | 'grade'>
): PullVisualKind {
  if (pull.pullKind !== 'slab') return 'raw';
  const grader = (pull.grader || 'PSA').toUpperCase();
  if (grader === 'CGC') return 'cgc';
  if (grader === 'BGS' || grader === 'BECKETT') return 'bgs';
  return 'psa';
}

export function getPullTheme(pull: Pick<PackPull, 'pullKind' | 'grader' | 'grade'>): PullTheme {
  const kind = pullVisualKind(pull);
  const theme = PULL_THEMES[kind];
  const grade = pull.grade || (kind === 'raw' ? '' : '10');
  if (kind === 'raw' || !grade || grade === '10') return theme;
  const grader = (pull.grader || 'PSA').toUpperCase();
  return { ...theme, label: `${grader} ${grade}`, hitLabel: `${grader} ${grade}` };
}

/** "$12–19", "$0.50–5": a bracket's price range from whole cents. */
export function formatBracketRange(minCents: number, maxCents: number): string {
  const compact = (cents: number) =>
    formatCurrency(cents / 100)
      .replace(/\.00$/, '')
      .replace(/^\$/, '');
  return `$${compact(minCents)}–${compact(maxCents)}`;
}

/** A chance as the odds tables print it: no trailing zero, small chances kept visible. */
export function formatChance(percent: number): string {
  if (!Number.isFinite(percent) || percent < 0) return '—';
  if (percent === 0) return '0%';
  if (percent >= 100) return '100%';
  // Rounding never turns a possible pull into an impossible or a certain one.
  if (percent < 0.01) return '<0.01%';
  if (percent > 99.9) return '>99.9%';
  if (percent < 0.1) return `${Number(percent.toFixed(2))}%`;
  return `${Number(percent.toFixed(1))}%`;
}

/** The chance a bracket is really rolled: the pool's when known, else the listed one. */
export function bracketChance(bracket: CatalogBracket): number {
  return bracket.effectivePercent ?? bracket.configuredPercent;
}

export interface PackModeSummary {
  /** Lowest and highest value a pull can have, from the brackets that can be rolled. */
  floorCents: number;
  topCents: number;
  /** Brackets with no card in the pool right now; they are switched off. */
  emptyBrackets: number;
  /** False while the pool is still loading, when availability is not known. */
  poolKnown: boolean;
}

export function packModeSummary(mode: CatalogMode): PackModeSummary {
  const poolKnown = mode.available != null;
  const live = mode.brackets.filter((bracket) => bracket.available !== false);
  const rows = live.length > 0 ? live : mode.brackets;
  return {
    floorCents: rows[0]?.minCents ?? 0,
    topCents: rows[rows.length - 1]?.maxCents ?? 0,
    emptyBrackets: mode.brackets.filter((bracket) => bracket.available === false).length,
    poolKnown,
  };
}

export function formatGradePremium(gradedValue: number, rawPrice: number): string | null {
  if (!(rawPrice > 0) || !(gradedValue > 0)) return null;
  const ratio = gradedValue / rawPrice;
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  const digits = ratio >= 10 ? 0 : 1;
  return `${ratio.toFixed(digits)}× raw`;
}
