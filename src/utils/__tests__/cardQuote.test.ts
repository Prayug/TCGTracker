import { describe, expect, it } from 'vitest';
import {
  defaultFinishKey,
  getCardPrice,
  getCardQuote,
  orderedFinishKeys,
  sameFinish,
} from '../cardPrice';
import type { PokemonCard } from '../../types/pokemon';
import type { OnePieceCard } from '../../types/onepiece';

function card(overrides: Partial<PokemonCard> = {}): PokemonCard {
  return {
    id: 'swsh7-95',
    name: 'Umbreon V',
    images: { small: '', large: '' },
    set: { id: 'swsh7', name: 'Evolving Skies', releaseDate: '2021-08-27', total: 203 },
    number: '95',
    types: ['Darkness'],
    ...overrides,
  };
}

const twoFinishes = {
  updatedAt: '2026/12/17',
  prices: {
    reverseHolofoil: { market: 31.5, low: 28, mid: 33, high: 60 },
    holofoil: { market: 12.34, low: 10, mid: 13, high: 25 },
  },
};

describe('getCardQuote: one card, one finish, one number', () => {
  it('reads an explicitly requested finish from that finish, not from marketPrice', () => {
    // marketPrice is the snapshot of the default finish (holofoil here).
    const c = card({ marketPrice: 12.5, preferredVariant: 'holofoil', tcgplayer: twoFinishes });
    expect(getCardPrice(c, 'reverseHolofoil')).toBe(31.5);
    expect(getCardQuote(c, 'reverseHolofoil').basis?.finish).toBe('reverseHolofoil');
    // The default finish still uses the snapshot.
    expect(getCardPrice(c)).toBe(12.5);
    expect(getCardPrice(c, 'holofoil')).toBe(12.5);
  });

  it('never returns another finish when the requested finish has no price', () => {
    const c = card({ marketPrice: 12.5, preferredVariant: 'holofoil', tcgplayer: twoFinishes });
    const q = getCardQuote(c, '1stEditionHolofoil');
    expect(q.value).toBeNull();
    expect(getCardPrice(c, '1stEditionHolofoil')).toBe(0);
  });

  it('does not pick the most expensive finish as the default', () => {
    const c = card({ tcgplayer: twoFinishes });
    expect(defaultFinishKey(c)).toBe('holofoil');
    expect(getCardQuote(c).value).toBe(12.34);
    expect(getCardQuote(c).finishDefaulted).toBe(true);
    // Swapping which finish is dearer changes nothing about the default.
    const flipped = card({
      tcgplayer: {
        updatedAt: '2026/12/17',
        prices: { reverseHolofoil: { market: 5 }, holofoil: { market: 90 } },
      },
    });
    expect(defaultFinishKey(flipped)).toBe('holofoil');
  });

  it('orders finishes the way the quote endpoint does', () => {
    const c = card({
      tcgplayer: {
        prices: {
          reverseHolofoil: { market: 1 },
          '1stEditionHolofoil': { market: 900 },
          normal: { market: 2 },
          holofoil: { market: 3 },
        },
      },
    });
    expect(orderedFinishKeys(c)).toEqual([
      'holofoil',
      'normal',
      'reverseHolofoil',
      '1stEditionHolofoil',
    ]);
  });

  it('honours the preferred variant whatever its spelling', () => {
    const c = card({ preferredVariant: 'reverseHolofoil', tcgplayer: twoFinishes });
    expect(defaultFinishKey(c)).toBe('reverseHolofoil');
    expect(sameFinish('Reverse Holofoil', 'reverseHolofoil')).toBe(true);
    expect(sameFinish('holofoil', '1stEditionHolofoil')).toBe(false);
  });

  it('agrees to the cent between a list read and a detail read of the same finish', () => {
    const c = card({ tcgplayer: twoFinishes });
    const list = getCardQuote(c); // search result / set checklist / Home lookup
    const detail = getCardQuote(c, defaultFinishKey(c)); // card detail default finish
    expect(list.cents).toBe(1234);
    expect(detail.cents).toBe(list.cents);
    expect(detail.basis).toEqual(list.basis);
  });

  it('carries a shared-contract receipt when the record is dated', () => {
    const c = card({ tcgplayer: twoFinishes });
    const q = getCardQuote(c, 'reverseHolofoil', { now: new Date('2026-12-18T15:00:00Z') });
    expect(q.receipt?.line.day).toBe('2026-12-17');
    expect(q.receipt?.line.date).toBe('Dec 17, 2026');
    expect(q.receipt?.line.amount).toBe('$31.50');
    expect(q.quote?.amount?.minor).toBe(3150);
    expect(q.basis).toEqual({
      kind: 'market_mark',
      marketplace: 'tcgplayer',
      finish: 'reverseHolofoil',
      condition: 'near_mint',
      day: '2026-12-17',
    });
    // Same inputs, same trace reference.
    const again = getCardQuote(c, 'reverseHolofoil', { now: new Date('2026-12-18T15:00:00Z') });
    expect(again.quote?.traceRef).toBe(q.quote?.traceRef);
  });

  it('labels an asking-price fallback as a listing, not a market mark', () => {
    const c = card({ tcgplayer: { prices: { normal: { mid: 4.25, low: 4 } } } });
    const q = getCardQuote(c);
    expect(q.value).toBe(4.25);
    expect(q.basis?.kind).toBe('listing_mid');
    expect(q.receipt).toBeNull();
  });

  it('keeps unknown distinct from zero', () => {
    expect(getCardQuote(card()).value).toBeNull();
    expect(getCardQuote(card({ marketPrice: 0 })).value).toBeNull();
    const op = {
      id: 'OP01-001',
      name: 'Zoro',
      images: { small: '', large: '' },
      set: { id: 'OP01', name: 'Romance Dawn' },
      cardColor: 'Red',
    } as unknown as OnePieceCard;
    expect(getCardQuote(op).value).toBeNull();
    expect(getCardQuote({ ...op, marketPrice: 3.2 } as OnePieceCard).cents).toBe(320);
  });
});
