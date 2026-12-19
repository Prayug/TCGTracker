/**
 * Frozen regression figures for Evolving Skies as the set page once showed
 * them: 0 of 237 owned, "set value" $8,028.98 including 132 reverse holos,
 * "cost to complete" $7,984.99. The cards are synthetic; only the totals are
 * the observed ones. Never use these as live constants.
 */
export const FROZEN_EVOLVING_SKIES = {
  setId: 'swsh7',
  setName: 'Evolving Skies',
  cardCount: 237,
  reverseCount: 132,
  primaryCents: 798_499,
  reverseCents: 4_399,
  masterCents: 802_898,
} as const;

export interface FrozenCard {
  id: string;
  name: string;
  number: string;
  rarity: string;
  /** Dollars, as the API sends them. */
  marketPrice: number;
  reverseMarketPrice: number;
}

/** 237 synthetic cards whose prices add up to the frozen totals exactly. */
export function frozenEvolvingSkiesCards(): FrozenCard[] {
  const { cardCount, reverseCount, primaryCents, reverseCents } = FROZEN_EVOLVING_SKIES;
  const primaryEach = 3_383;
  const reverseEach = 33;
  const cards: FrozenCard[] = [];
  for (let i = 1; i <= cardCount; i++) {
    const primary = i < cardCount ? primaryEach : primaryCents - primaryEach * (cardCount - 1);
    const hasReverse = i <= reverseCount;
    const reverse = !hasReverse
      ? 0
      : i < reverseCount
        ? reverseEach
        : reverseCents - reverseEach * (reverseCount - 1);
    cards.push({
      id: `swsh7-${i}`,
      name: `Frozen card ${i}`,
      number: String(i),
      rarity: hasReverse ? 'Common' : 'Rare Ultra',
      marketPrice: primary / 100,
      reverseMarketPrice: reverse / 100,
    });
  }
  return cards;
}

const FROZEN_SET = {
  id: 'swsh7',
  name: 'Evolving Skies',
  releaseDate: '2021/08/27',
  total: 237,
};

/** The frozen cards as the set API sends them today, with catalog-defined slots. */
export function frozenEvolvingSkiesPayload() {
  return frozenEvolvingSkiesCards().map((c) => {
    const hasReverse = c.reverseMarketPrice > 0;
    const quote = { priceDate: '2026-12-17', priceSource: 'market_sync' as const };
    return {
      ...c,
      hasPriceData: true,
      priceSource: 'market_sync' as const,
      priceDate: '2026-12-17',
      images: { small: '', large: '' },
      set: FROZEN_SET,
      finishes: [
        {
          slotId: `${c.id}::primary`,
          role: 'primary' as const,
          finish: hasReverse ? 'normal' : 'holofoil',
          catalogKey: hasReverse ? 'normal' : 'holofoil',
          label: hasReverse ? 'Normal' : 'Holofoil',
          price: c.marketPrice,
          ...quote,
        },
        ...(hasReverse
          ? [
              {
                slotId: `${c.id}::reverse`,
                role: 'reverse' as const,
                finish: 'reverseholofoil',
                catalogKey: 'reverseHolofoil',
                label: 'Reverse holo',
                price: c.reverseMarketPrice,
                ...quote,
              },
            ]
          : []),
      ],
    };
  });
}
