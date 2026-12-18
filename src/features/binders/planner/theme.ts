import type { PlanResult } from './types';

export interface FeaturedShare {
  /** Filled pockets showing a character the person asked for. */
  featured: number;
  filled: number;
  names: string[];
}

/**
 * How much of a planned page shows the characters the person named, matched
 * the way the planner scores them (the catalog character, or a name that
 * contains it). Characters steer the choice rather than filter it, so a tight
 * budget can fill the rest with other prints; the review says so. Null when no
 * character was asked for.
 */
export function featuredShare(
  plan: Pick<PlanResult, 'constraints' | 'pockets'>
): FeaturedShare | null {
  const names = plan.constraints.characters;
  if (!names.length) return null;
  const wanted = names.map((n) => n.toLowerCase());
  const filled = plan.pockets.filter((p) => p.kind !== 'empty' && p.cardId);
  const featured = filled.filter((p) => {
    const own = (p.character ?? '').toLowerCase();
    const name = (p.name ?? '').toLowerCase();
    return wanted.some((c) => own === c || name.includes(c));
  }).length;
  return { featured, filled: filled.length, names };
}

/** "Umbreon", "Umbreon or Sylveon", "Umbreon, Sylveon or Espeon". */
export function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}
