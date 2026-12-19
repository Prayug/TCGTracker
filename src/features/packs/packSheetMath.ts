import { formatCurrency } from '../../utils/cardDisplay';
import { bracketChance } from './packPresentation';
import type { CatalogBracket, ResolvedPull } from './types';

/** Where a bracket sits against the pack price: every card above it, some, or none. */
export type BracketStanding = 'above' | 'straddles' | 'below';

export function bracketStanding(bracket: CatalogBracket, priceCents: number): BracketStanding {
  // Brackets are [min, max): a card priced exactly at the pack price does not beat it.
  if (bracket.minCents > priceCents) return 'above';
  if (bracket.maxCents <= priceCents + 1) return 'below';
  return 'straddles';
}

/** The share of the rule a bracket gets: 0 when it is switched off. */
export function bracketShare(bracket: CatalogBracket): number {
  if (bracket.available === false) return 0;
  return Math.max(0, bracketChance(bracket));
}

/** The signed play-money result of one pull against its pack price, never vault P/L. */
export function versusPrice(pull: Pick<ResolvedPull, 'valueCents' | 'pack'>): {
  cents: number;
  label: string;
  tone: 'gain' | 'loss' | 'even';
} {
  const cents = pull.valueCents - pull.pack.priceCents;
  const tone = cents > 0 ? 'gain' : cents < 0 ? 'loss' : 'even';
  const arrow = tone === 'gain' ? '▲ ' : tone === 'loss' ? '▼ ' : '';
  return {
    cents,
    tone,
    label: `${arrow}${formatCurrency(cents / 100, { signed: true })}`,
  };
}
