import { PackPull, PackTier } from '../../types/pokemon';
import { formatCurrency } from '../../utils/cardDisplay';
import type { CatalogBracket, CatalogMode } from './types';

export type PullVisualKind = 'raw' | 'psa' | 'cgc' | 'bgs';

export interface PullTheme {
  kind: PullVisualKind;
  label: string;
  hitLabel: string;
  resultEyebrow: string;
  accent: string;
  badge: string;
  glow: string;
  glowRgb: string;
  bar: string;
  border: string;
  modalRing: string;
}

export interface PackTierTheme {
  text: string;
  bar: string;
  gradient: string;
  soft: string;
}

const PULL_THEMES: Record<PullVisualKind, PullTheme> = {
  raw: {
    kind: 'raw',
    label: 'Raw',
    hitLabel: 'Pulled',
    resultEyebrow: 'Pull',
    accent: 'text-foil',
    badge: 'border-foil/40 bg-foil/10 text-foil',
    glow: 'bg-[radial-gradient(circle_at_50%_42%,rgba(91,196,212,0.22),transparent_62%)]',
    glowRgb: '91,196,212',
    bar: 'bg-foil/30',
    border: 'border-foil/35',
    modalRing: 'ring-1 ring-foil/25',
  },
  psa: {
    kind: 'psa',
    label: 'PSA 10',
    hitLabel: 'PSA 10',
    resultEyebrow: 'PSA 10',
    accent: 'text-amber-300',
    badge: 'border-amber-400/45 bg-amber-500/12 text-amber-300',
    glow: 'bg-[radial-gradient(circle_at_50%_42%,rgba(251,191,36,0.22),transparent_62%)]',
    glowRgb: '251,191,36',
    bar: 'bg-amber-400/35',
    border: 'border-amber-400/40',
    modalRing: 'ring-1 ring-amber-400/30',
  },
  cgc: {
    kind: 'cgc',
    label: 'CGC 10',
    hitLabel: 'CGC 10',
    resultEyebrow: 'CGC 10',
    accent: 'text-cyan-300',
    badge: 'border-cyan-400/45 bg-cyan-500/12 text-cyan-300',
    glow: 'bg-[radial-gradient(circle_at_50%_42%,rgba(34,211,238,0.22),transparent_62%)]',
    glowRgb: '34,211,238',
    bar: 'bg-cyan-400/35',
    border: 'border-cyan-400/40',
    modalRing: 'ring-1 ring-cyan-400/30',
  },
  bgs: {
    kind: 'bgs',
    label: 'BGS 10',
    hitLabel: 'BGS 10',
    resultEyebrow: 'BGS 10',
    accent: 'text-stage-brass',
    badge: 'border-stage-brass/45 bg-stage-brass/12 text-stage-brass',
    glow: 'bg-[radial-gradient(circle_at_50%_42%,rgba(212,180,131,0.24),transparent_62%)]',
    glowRgb: '212,180,131',
    bar: 'bg-stage-brass/35',
    border: 'border-stage-brass/40',
    modalRing: 'ring-1 ring-stage-brass/30',
  },
};

export function packTierTheme(tier: PackTier | string): PackTierTheme {
  switch (tier) {
    case 'bronze':
      return {
        text: 'text-orange-300',
        bar: 'bg-orange-400/40',
        gradient: 'from-orange-400 to-orange-600',
        soft: 'from-stage-raised to-stage',
      };
    case 'silver':
      return {
        text: 'text-slate-200',
        bar: 'bg-slate-300/40',
        gradient: 'from-slate-300 to-slate-500',
        soft: 'from-stage-teal/10 to-stage',
      };
    case 'gold':
      return {
        text: 'text-amber-300',
        bar: 'bg-amber-400/40',
        gradient: 'from-amber-400 to-yellow-600',
        soft: 'from-stage-gold/10 via-stage-raised to-stage',
      };
    case 'platinum':
      return {
        text: 'text-violet-300',
        bar: 'bg-violet-400/40',
        gradient: 'from-violet-400 to-purple-600',
        soft: 'from-stage-cobalt/15 via-stage to-stage',
      };
    default:
      return {
        text: 'text-ink-secondary',
        bar: 'bg-white/25',
        gradient: 'from-slate-400 to-slate-600',
        soft: 'from-surface-overlay to-surface-raised',
      };
  }
}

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
  return {
    ...theme,
    label: `${grader} ${grade}`,
    hitLabel: `${grader} ${grade}`,
    resultEyebrow: `${grader} ${grade}`,
  };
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
  if (!Number.isFinite(percent)) return '—';
  if (percent === 0) return '0%';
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
