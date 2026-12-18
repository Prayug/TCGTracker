import { describe, expect, it } from 'vitest';
import type { AnyCard } from '../cardPrice';
import { sortCards } from '../sorting';

const op = (imageId: string, price: number, exact: boolean) =>
  ({
    id: `OP-05::${imageId}::Monkey.D.Luffy`,
    name: 'Monkey.D.Luffy',
    number: 'OP05-119',
    cardImageId: imageId,
    set: { id: 'OP-05', name: 'Awakening of the New Era' },
    images: { small: '', large: '' },
    marketPrice: price,
    searchMatch: { exact, score: exact ? 900 : 200 },
  }) as unknown as AnyCard;

describe('sortCards with search matches', () => {
  it('keeps the prints a code named ahead of dearer namesakes under every sort', () => {
    const cards = [
      op('OP05-099', 500, false),
      op('OP05-119_p1', 90, true),
      op('OP05-119', 30, true),
    ];
    for (const sort of ['price-high', 'price-low', 'name-asc', 'rarity'] as const) {
      const ids = sortCards(cards, sort, 'onepiece').map(
        (c) => (c as { cardImageId: string }).cardImageId
      );
      expect(ids.slice(0, 2).sort()).toEqual(['OP05-119', 'OP05-119_p1']);
      expect(ids[2]).toBe('OP05-099');
    }
    const high = sortCards(cards, 'price-high', 'onepiece');
    expect((high[0] as { cardImageId: string }).cardImageId).toBe('OP05-119_p1');
  });

  it('leaves the order alone when nothing was named exactly', () => {
    const cards = [op('OP05-001', 1, false), op('OP05-002', 5, false)];
    expect(sortCards(cards, 'price-high', 'onepiece').map((c) => c.id)).toEqual([
      'OP-05::OP05-002::Monkey.D.Luffy',
      'OP-05::OP05-001::Monkey.D.Luffy',
    ]);
  });
});
