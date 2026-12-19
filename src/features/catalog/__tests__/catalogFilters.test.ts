import { describe, expect, it } from 'vitest';
import type { PokemonCard } from '../../../types/pokemon';
import {
  type CatalogCard,
  DEFAULT_CATALOG_STATE,
  activeFacetCount,
  applyCatalogFilters,
  cardMove,
  facetOptions,
  hasActiveFilters,
  inPriceBand,
  matchesQuick,
  parseCatalogState,
  writeCatalogState,
} from '../catalogFilters';
import { rarityTier, sortCards } from '../../../utils/sorting';
import { finishOf } from '../../../components/collectible/finish';

function card(id: string, over: Partial<PokemonCard> = {}): PokemonCard {
  return {
    id,
    name: `Card ${id}`,
    images: { small: '', large: '' },
    set: { id: 's1', name: 'Base Set', releaseDate: '1999-01-09', total: 102 },
    number: '1',
    rarity: 'Rare Holo',
    types: ['Fire'],
    tcgplayer: { url: '', updatedAt: '', prices: {} },
    ...over,
  } as PokemonCard;
}

describe('catalog URL state', () => {
  it('round-trips and omits defaults', () => {
    const params = writeCatalogState(new URLSearchParams(), {
      q: 'charizard',
      sort: 'price-high',
      view: 'list',
      price: '10-50',
      set: '',
    });
    expect(params.toString()).toBe('q=charizard&view=list&price=10-50');
    expect(parseCatalogState(params)).toEqual({
      ...DEFAULT_CATALOG_STATE,
      q: 'charizard',
      view: 'list',
      price: '10-50',
    });
  });

  it('ignores unknown values instead of trusting them', () => {
    const s = parseCatalogState(new URLSearchParams('sort=hack&quick=low-pop&price=free'));
    expect(s.sort).toBe('price-high');
    expect(s.quick).toBe('all');
    expect(s.price).toBe('all');
  });
});

describe('price bands', () => {
  it('never puts an unpriced card in the cheapest band', () => {
    expect(inPriceBand(null, 'under-10')).toBe(false);
    expect(inPriceBand(null, 'all')).toBe(true);
    expect(inPriceBand(9.99, 'under-10')).toBe(true);
    expect(inPriceBand(10, '10-50')).toBe(true);
  });

  it('filters by band using the known market price', () => {
    const cards = [card('a', { marketPrice: 5 }), card('b'), card('c', { marketPrice: 200 })];
    const out = applyCatalogFilters(cards, { ...DEFAULT_CATALOG_STATE, price: 'under-10' });
    expect(out.map((c) => c.id)).toEqual(['a']);
  });
});

describe('quick filters', () => {
  const withTrend = (trend: number, avg7: number, avg30: number) =>
    card('t', {
      cardmarket: {
        url: '',
        updatedAt: '',
        prices: { trendPrice: trend, avg7, avg30 },
      },
    } as Partial<PokemonCard>);

  it('rising and falling use the observed 7-day comparison', () => {
    expect(matchesQuick(withTrend(110, 100, 100), 'rising')).toBe(true);
    expect(matchesQuick(withTrend(94, 100, 100), 'falling')).toBe(true);
    expect(matchesQuick(withTrend(101, 100, 100), 'rising')).toBe(false);
  });

  it('cards without movement data never match a movement filter', () => {
    expect(matchesQuick(card('x', { marketPrice: 20 }), 'rising')).toBe(false);
    expect(matchesQuick(card('x', { marketPrice: 20 }), 'below-avg')).toBe(false);
    expect(matchesQuick(card('x', { marketPrice: 20 }), 'priced')).toBe(true);
    expect(matchesQuick(card('x'), 'priced')).toBe(false);
  });
});

describe('facets', () => {
  it('counts options from the result set, most common first', () => {
    const f = facetOptions([
      card('a', { rarity: 'Common' }),
      card('b', { rarity: 'Common' }),
      card('c', { rarity: 'Rare' }),
    ]);
    expect(f.rarities).toEqual([
      { value: 'Common', count: 2 },
      { value: 'Rare', count: 1 },
    ]);
    expect(activeFacetCount({ ...DEFAULT_CATALOG_STATE, set: 'x', price: '10-50' })).toBe(2);
  });
});

describe('price sorting', () => {
  it('keeps unpriced cards last in both directions', () => {
    const cards = [
      card('none'),
      card('cheap', { marketPrice: 2 }),
      card('dear', { marketPrice: 90 }),
    ];
    expect(sortCards(cards, 'price-low').map((c) => c.id)).toEqual(['cheap', 'dear', 'none']);
    expect(sortCards(cards, 'price-high').map((c) => c.id)).toEqual(['dear', 'cheap', 'none']);
  });
});

describe('filter panel in the URL', () => {
  it('round-trips the open panel and drops it when closed', () => {
    const open = writeCatalogState(new URLSearchParams('q=mew'), { panel: 'filters' });
    expect(open.toString()).toBe('q=mew&panel=filters');
    expect(parseCatalogState(open).panel).toBe('filters');
    expect(writeCatalogState(open, { panel: '' }).toString()).toBe('q=mew');
    expect(parseCatalogState(new URLSearchParams('panel=sidebar')).panel).toBe('');
  });

  it('counts quick movement chips as an active filter', () => {
    expect(hasActiveFilters(DEFAULT_CATALOG_STATE)).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_CATALOG_STATE, panel: 'filters', q: 'mew' })).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_CATALOG_STATE, quick: 'rising' })).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_CATALOG_STATE, finish: 'gold' })).toBe(true);
  });
});

describe('measured movement', () => {
  const measured = (change7dPct: number | null, change30dPct: number | null) =>
    ({
      ...card('m', { marketPrice: 20 }),
      browseMove: { change7dPct, change30dPct, asOf: '2026-03-19', source: 'tcgcsv' },
    }) as CatalogCard;

  it('prefers the change the catalog query measured', () => {
    expect(cardMove(measured(12, -9), '7d')).toBe(12);
    expect(cardMove(measured(12, -9), '30d')).toBe(-9);
    expect(matchesQuick(measured(12, -9), 'rising')).toBe(true);
    expect(matchesQuick(measured(-6, 0), 'falling')).toBe(true);
    expect(matchesQuick(measured(0, -9), 'below-avg')).toBe(true);
  });

  it('keeps an unknown change unknown instead of reading it as flat', () => {
    expect(cardMove(measured(null, null), '7d')).toBeNull();
    expect(matchesQuick(measured(null, null), 'rising')).toBe(false);
    expect(matchesQuick(measured(null, null), 'falling')).toBe(false);
    expect(cardMove(card('plain'), '7d')).toBeNull();
  });
});

describe('finish', () => {
  // The same cases are asserted against the catalog query's browseFinish in the backend suite.
  it.each([
    ['Special Illustration Rare', null, 'illustration'],
    ['Hyper Rare', null, 'rainbow'],
    ['Rare Holo Star', null, 'gold'],
    ['Rare Ultra', null, 'textured'],
    ['Double Rare', null, 'textured'],
    ['Rare Holo', null, 'holo'],
    ['Common', 'reverseHolofoil', 'reverse'],
    ['Common', 'holofoil', 'holo'],
    ['Common', 'normal', 'none'],
    [null, null, 'none'],
  ] as const)('reads %s / %s as %s', (rarity, preferredVariant, finish) => {
    expect(finishOf({ rarity, preferredVariant })).toBe(finish);
  });

  it('offers finishes as a facet with counts', () => {
    const f = facetOptions([
      card('a', { rarity: 'Rare Holo' }),
      card('b', { rarity: 'Rare Holo' }),
      card('c', { rarity: 'Common' }),
    ]);
    expect(f.finishes).toEqual([
      { value: 'holo', count: 2 },
      { value: 'none', count: 1 },
    ]);
  });
});

describe('sorting a complete result set', () => {
  const dated = (id: string, releaseDate: string, over: Partial<PokemonCard> = {}) =>
    card(id, {
      set: { id: 's', name: 'Set', releaseDate, total: 1 },
      ...over,
    } as Partial<PokemonCard>);

  it('puts a missing release date last, newest first or oldest first', () => {
    const cards = [dated('undated', ''), dated('old', '1999/01/09'), dated('new', '2024-03-01')];
    expect(sortCards(cards, 'date-new').map((c) => c.id)).toEqual(['new', 'old', 'undated']);
    expect(sortCards(cards, 'date-old').map((c) => c.id)).toEqual(['old', 'new', 'undated']);
  });

  it('puts labels that are not a rarity last, not lowest', () => {
    const cards = [
      card('promo', { rarity: 'Promo' }),
      card('common', { rarity: 'Common' }),
      card('sir', { rarity: 'Special Illustration Rare' }),
      card('blank', { rarity: undefined }),
    ];
    expect(sortCards(cards, 'rarity').map((c) => c.id)).toEqual([
      'sir',
      'common',
      'blank',
      'promo',
    ]);
  });

  it('ranks rarity the way the catalog query does', () => {
    // Same ladder as the backend rarityTier test.
    const order = ['Common', 'Uncommon', 'Rare', 'Rare Holo', 'Double Rare', 'Illustration Rare'];
    const tiers = order.map((r) => rarityTier(r, 'pokemon') as number);
    expect([...tiers].sort((a, b) => a - b)).toEqual(tiers);
    expect(new Set(tiers).size).toBe(tiers.length);
    expect(rarityTier('Promo', 'pokemon')).toBeNull();
    expect(rarityTier('SEC', 'onepiece')).toBeGreaterThan(rarityTier('C', 'onepiece') as number);
    expect(rarityTier('Promo', 'onepiece')).toBeNull();
  });

  it('breaks ties by name then id so the order never depends on input order', () => {
    const a = card('b-2', { name: 'Twin', marketPrice: 5 });
    const b = card('a-1', { name: 'Twin', marketPrice: 5 });
    expect(sortCards([a, b], 'price-high').map((c) => c.id)).toEqual(['a-1', 'b-2']);
    expect(sortCards([b, a], 'price-high').map((c) => c.id)).toEqual(['a-1', 'b-2']);
  });
});
