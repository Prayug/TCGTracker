import { OpRarity } from '../types';

export const OP_RARITY_LABELS: Record<OpRarity, string> = {
  C: 'Common',
  UC: 'Uncommon',
  R: 'Rare',
  L: 'Leader',
  SR: 'Super Rare',
  SEC: 'Secret Rare',
  AA: 'Alternate Art',
  LAA: 'Leader Alternate Art',
  SP: 'Special Rare',
  TR: 'Treasure Rare',
  MANGA: 'Manga Rare',
  SAA: 'Red Super Alt Art',
  DON: 'DON!!',
};

export const OP_RARITY_SHORT: Record<OpRarity, string> = {
  C: 'C',
  UC: 'UC',
  R: 'R',
  L: 'L',
  SR: 'SR',
  SEC: 'SEC',
  AA: 'AA',
  LAA: 'LAA',
  SP: 'SP',
  TR: 'TR',
  MANGA: 'Manga',
  SAA: 'SAA',
  DON: 'DON',
};

interface RarityStyle {
  badge: string;
  border: string;
  glow: string;
  text: string;
  bar: string;
}

/** Rarities a collector chases: they get a stronger rule, never a colour of their own. */
const CHASE_RARITIES: ReadonlySet<OpRarity> = new Set<OpRarity>([
  'SAA',
  'MANGA',
  'TR',
  'SP',
  'SEC',
  'LAA',
  'AA',
]);

/**
 * How a rarity is marked. The interface is ink on paper and colour comes
 * only from card art, so rarity is told by its name and a heavier rule for
 * chase rarities: no tinted pills, no glows.
 */
export function opRarityStyle(rarity: OpRarity): RarityStyle {
  const chase = CHASE_RARITIES.has(rarity);
  return chase
    ? {
        badge: 'border-border-strong bg-surface-raised text-ink-primary',
        border: 'border-border-strong',
        glow: '',
        text: 'text-ink-primary',
        bar: 'bg-ink-primary',
      }
    : {
        badge: 'border-border bg-surface-raised text-ink-secondary',
        border: 'border-border',
        glow: '',
        text: 'text-ink-secondary',
        bar: 'bg-ink-muted',
      };
}
