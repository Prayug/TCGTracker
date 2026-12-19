/**
 * Play-money bracket packs: the exact configuration every draw and every
 * displayed chance is computed from. Money is integer cents; chances are
 * integer weights out of ODDS_SCALE, so nothing here is rounded.
 */

export type PackGame = 'pokemon' | 'onepiece';
export type PackMode = 'normal' | 'boosted';
export type PackTier = 'starter' | 'bronze' | 'silver' | 'gold' | 'platinum';

/** One weight unit is 0.1%. Every pack's brackets sum to exactly this. */
export const ODDS_SCALE = 1000;

export interface PackBracket {
  minCents: number;
  maxCents: number;
  /** Chance of this bracket in units of 0.1%. */
  weight: number;
}

export interface PackDefinition {
  id: string;
  name: string;
  tier: PackTier;
  priceCents: number;
  cardsPerPack: 1;
  description: string;
  brackets: Record<PackMode, PackBracket[]>;
}

/** Dollar brackets with percentage chances, converted once to exact integers. */
function brackets(rows: Array<[minDollars: number, maxDollars: number, percent: number]>) {
  return rows.map(([min, max, percent]) => ({
    minCents: Math.round(min * 100),
    maxCents: Math.round(max * 100),
    weight: Math.round(percent * 10),
  }));
}

export const PACK_DEFINITIONS: readonly PackDefinition[] = [
  {
    id: 'starter-25',
    name: 'Starter Pack',
    tier: 'starter',
    priceCents: 2500,
    cardsPerPack: 1,
    description: 'Perfect for beginners',
    brackets: {
      normal: brackets([
        [12, 19, 40.6],
        [19, 25, 30.6],
        [25, 50, 25.4],
        [50, 100, 3],
        [100, 250, 0.3],
        [250, 500, 0.1],
      ]),
      boosted: brackets([
        [0.5, 5, 42],
        [5, 25, 18],
        [25, 75, 15],
        [75, 150, 10],
        [150, 350, 8],
        [350, 500, 5],
        [500, 1250, 2],
      ]),
    },
  },
  {
    id: 'bronze-50',
    name: 'Bronze Pack',
    tier: 'bronze',
    priceCents: 5000,
    cardsPerPack: 1,
    description: 'Step up your collection',
    brackets: {
      normal: brackets([
        [25, 38, 40],
        [38, 50, 30],
        [50, 100, 25],
        [100, 200, 4],
        [200, 500, 0.8],
        [500, 1000, 0.2],
      ]),
      // The first bracket was listed at 40% while the rows summed to 99%; the
      // leftover 1% always landed here, so 41% is what was really being rolled.
      boosted: brackets([
        [1, 10, 41],
        [10, 50, 18],
        [50, 125, 15],
        [125, 250, 10],
        [250, 500, 8],
        [500, 1000, 5],
        [1000, 2500, 3],
      ]),
    },
  },
  {
    id: 'silver-100',
    name: 'Silver Pack',
    tier: 'silver',
    priceCents: 10000,
    cardsPerPack: 1,
    description: 'Premium cards await',
    brackets: {
      normal: brackets([
        [50, 75, 38],
        [75, 100, 32],
        [100, 200, 25],
        [200, 400, 4],
        [400, 1000, 0.8],
        [1000, 2000, 0.2],
      ]),
      boosted: brackets([
        [3, 20, 38],
        [20, 75, 18],
        [75, 200, 15],
        [200, 400, 10],
        [400, 800, 8],
        [800, 1500, 6],
        [1500, 5000, 5],
      ]),
    },
  },
  {
    id: 'gold-500',
    name: 'Gold Pack',
    tier: 'gold',
    priceCents: 50000,
    cardsPerPack: 1,
    description: 'High-value pulls',
    brackets: {
      normal: brackets([
        [250, 375, 35],
        [375, 500, 35],
        [500, 1000, 25],
        [1000, 2000, 4],
        [2000, 5000, 0.8],
        [5000, 10000, 0.2],
      ]),
      boosted: brackets([
        [10, 100, 35],
        [100, 375, 18],
        [375, 750, 15],
        [750, 1500, 10],
        [1500, 3500, 9],
        [3500, 7500, 8],
        [7500, 25000, 5],
      ]),
    },
  },
  {
    id: 'platinum-1000',
    name: 'Platinum Pack',
    tier: 'platinum',
    priceCents: 100000,
    cardsPerPack: 1,
    description: 'The widest range and the biggest top pulls',
    brackets: {
      normal: brackets([
        [400, 600, 35],
        [600, 800, 35],
        [800, 1000, 20],
        [1000, 1500, 8],
        [1500, 2500, 1.5],
        [2500, 5000, 0.5],
      ]),
      boosted: brackets([
        [25, 200, 30],
        [200, 600, 18],
        [600, 1200, 14],
        [1200, 2500, 12],
        [2500, 5000, 10],
        [5000, 10000, 8],
        [10000, 50000, 8],
      ]),
    },
  },
];

export function findPack(packId: string): PackDefinition | undefined {
  return PACK_DEFINITIONS.find((pack) => pack.id === packId);
}

/** Problems that would make displayed chances differ from rolled chances. */
export function validatePackDefinition(pack: PackDefinition): string[] {
  const problems: string[] = [];
  for (const mode of ['normal', 'boosted'] as const) {
    const rows = pack.brackets[mode];
    if (rows.length === 0) problems.push(`${pack.id} ${mode}: no brackets`);
    const total = rows.reduce((sum, row) => sum + row.weight, 0);
    if (total !== ODDS_SCALE) {
      problems.push(`${pack.id} ${mode}: chances sum to ${total / 10}%, not 100%`);
    }
    rows.forEach((row, index) => {
      if (!Number.isInteger(row.weight) || row.weight <= 0) {
        problems.push(`${pack.id} ${mode} bracket ${index}: chance must be a positive 0.1% step`);
      }
      if (!Number.isInteger(row.minCents) || !Number.isInteger(row.maxCents)) {
        problems.push(`${pack.id} ${mode} bracket ${index}: bounds must be whole cents`);
      }
      if (row.maxCents <= row.minCents) {
        problems.push(`${pack.id} ${mode} bracket ${index}: empty price range`);
      }
      if (index > 0 && rows[index - 1].maxCents !== row.minCents) {
        problems.push(`${pack.id} ${mode} bracket ${index}: gap or overlap with the one below`);
      }
    });
  }
  return problems;
}
