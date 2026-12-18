import { SetTrackerCard } from '../services/setTrackerService';

export type SetCardSort = 'number' | 'price-high' | 'price-low' | 'name' | 'rarity';

const cardNumberSortKey = (number: string): number => {
  const parsed = parseInt(number, 10);
  return Number.isNaN(parsed) ? 99999 : parsed;
};

const rarityRank = (rarity?: string): number => {
  if (!rarity) return 0;
  const key = rarity.toLowerCase();
  if (key.includes('secret')) return 6;
  if (key.includes('ultra') || key.includes('illustration') || key.includes('special')) return 5;
  if (key.includes('holo')) return 4;
  if (key.includes('rare')) return 3;
  if (key.includes('uncommon')) return 2;
  return 1;
};

type SortableCard = Pick<SetTrackerCard, 'name' | 'number' | 'rarity'>;

/**
 * Sort rows that each show a card at a price (a card, or one slot of a card).
 * `priceOf` returns the row's price or null/0 for no price. Ties keep the
 * rows' incoming order, so a card's finishes stay together.
 */
export function sortSetRows<T>(
  rows: T[],
  sortBy: SetCardSort,
  cardOf: (row: T) => SortableCard,
  priceOf: (row: T) => number | null | undefined
): T[] {
  const price = (row: T) => priceOf(row) ?? 0;
  const name = (row: T) => cardOf(row).name || '';
  const indexed = rows.map((row, i) => ({ row, i }));
  const by = (compare: (a: T, b: T) => number) =>
    indexed.sort((a, b) => compare(a.row, b.row) || a.i - b.i).map((x) => x.row);

  switch (sortBy) {
    // Unpriced rows go last in both directions: no price is not a $0 price.
    case 'price-high':
      return by(
        (a, b) =>
          Number(price(b) > 0) - Number(price(a) > 0) ||
          price(b) - price(a) ||
          name(a).localeCompare(name(b))
      );
    case 'price-low':
      return by(
        (a, b) =>
          Number(price(b) > 0) - Number(price(a) > 0) ||
          price(a) - price(b) ||
          name(a).localeCompare(name(b))
      );
    case 'name':
      return by((a, b) => name(a).localeCompare(name(b)));
    case 'rarity':
      return by(
        (a, b) => rarityRank(cardOf(b).rarity) - rarityRank(cardOf(a).rarity) || price(b) - price(a)
      );
    case 'number':
    default:
      return by(
        (a, b) =>
          cardNumberSortKey(cardOf(a).number || '') - cardNumberSortKey(cardOf(b).number || '') ||
          (cardOf(a).number || '').localeCompare(cardOf(b).number || '') ||
          name(a).localeCompare(name(b))
      );
  }
}

export const sortSetTrackerCards = (
  cards: SetTrackerCard[],
  sortBy: SetCardSort
): SetTrackerCard[] =>
  sortSetRows(
    cards,
    sortBy,
    (c) => c,
    (c) => c.marketPrice
  );
