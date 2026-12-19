import { describe, expect, it } from 'vitest';
import type { AnyCard } from '../../../utils/cardPrice';
import { resultQuote, shortDay } from '../resultQuote';

const base = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  number: '215',
  set: { id: 'swsh7', name: 'Evolving Skies', releaseDate: '2021/08/27' },
  images: { small: '', large: '' },
};

const card = (over: Record<string, unknown>) => ({ ...base, ...over }) as unknown as AnyCard;

const mark = (over: Record<string, unknown> = {}) => ({
  price: 1482.5,
  variantKey: 'holofoil',
  kind: 'market_mark',
  feed: 'tcgcsv',
  freshness: 'fresh',
  observedDay: '2026-12-17',
  traceRef: 'qt-swsh7-215-20261217',
  ...over,
});

describe('resultQuote', () => {
  it('shows the mark, its basis and its receipt reference', () => {
    const quote = resultQuote(card({ marketPrice: 1482.5, marketQuote: mark() }));
    expect(quote).toEqual({
      price: 1482.5,
      basis: 'Holofoil · NM · Dec 17',
      traceRef: 'qt-swsh7-215-20261217',
      stale: false,
    });
  });

  it('names the edition when the record lists one for the same print, as the card page does', () => {
    const prices = {
      holofoil: { market: 486 },
      unlimitedHolofoil: { market: 486 },
      '1stEditionHolofoil': { market: 5200 },
    };
    const charizard = (variantKey: string) =>
      resultQuote(card({ tcgplayer: { prices }, marketQuote: mark({ variantKey }) }));
    expect(charizard('holofoil').basis).toBe('Unlimited holo · NM · Dec 17');
    expect(charizard('1stEditionHolofoil').basis).toBe('1st Edition holo · NM · Dec 17');
    // No edition sibling: the finish alone.
    expect(
      resultQuote(card({ tcgplayer: { prices: { holofoil: {} } }, marketQuote: mark() })).basis
    ).toBe('Holofoil · NM · Dec 17');
  });

  it('keeps an unknown mark unknown even when the record holds an older figure', () => {
    const quote = resultQuote(
      card({ marketPrice: 12, marketQuote: mark({ price: null, observedDay: null }) })
    );
    expect(quote.price).toBeNull();
    expect(quote.traceRef).toBe('qt-swsh7-215-20261217');
  });

  it('says when the newest observation is old', () => {
    const quote = resultQuote(
      card({ marketQuote: mark({ freshness: 'stale', observedDay: '2026-10-02' }) })
    );
    expect(quote.basis).toBe('Holofoil · NM · Oct 2, old');
    expect(quote.stale).toBe(true);
  });

  it('falls back to the record reading when no mark came with the result', () => {
    const quote = resultQuote(
      card({
        marketPrice: 3,
        preferredVariant: 'normal',
        tcgplayer: { prices: { normal: { market: 3 } } },
      })
    );
    expect(quote.price).toBe(3);
    expect(quote.traceRef).toBeNull();
    expect(quote.basis).toMatch(/^Normal · NM · /);
  });

  it('never turns a missing price into zero', () => {
    expect(resultQuote(card({})).price).toBeNull();
    expect(resultQuote(card({ marketQuote: mark({ price: 0 }) })).price).toBeNull();
  });

  it('formats market days and rejects anything else', () => {
    expect(shortDay('2026-01-05')).toBe('Jan 5');
    expect(shortDay('yesterday')).toBeNull();
    expect(shortDay(null)).toBeNull();
  });
});
