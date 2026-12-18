import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
const post = vi.fn();
vi.mock('../../../config/apiClient', () => ({
  axios: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) },
}));

import {
  compareFigures,
  fetchCardQuote,
  fetchCardQuotes,
  isAmbiguousQuote,
  listFigure,
  resolveQuote,
} from '../quote';
import { getCardQuote } from '../../../utils/cardPrice';
import { PriceHistoryApi } from '../../../services/priceHistoryApi';
import type { PokemonCard } from '../../../types/pokemon';

/**
 * Frozen regression fixture: the figures one card showed on different screens
 * in the owner's report. They are fixture values only; nothing in production
 * code knows them or the card.
 */
const SEARCH_AND_CHECKLIST = 2145.1;
const DETAIL_HOLOFOIL = 2264.7;
const LOWEST_LISTING = 1699.99;
const ANALYSIS_REFERENCE = 1876.17;

const record: PokemonCard = {
  id: 'fix1-215',
  name: 'Fixture VMAX',
  images: { small: '', large: '' },
  set: { id: 'fix1', name: 'Fixture Skies', releaseDate: '2021-08-27', total: 203 },
  number: '215',
  types: ['Darkness'],
  marketPrice: SEARCH_AND_CHECKLIST,
  preferredVariant: 'holofoil',
  tcgplayer: {
    prices: {
      holofoil: {
        market: DETAIL_HOLOFOIL,
        low: LOWEST_LISTING,
        mid: DETAIL_HOLOFOIL,
        high: 24381.45,
      },
    },
  },
} as PokemonCard;

describe('one card on every screen (frozen fixture)', () => {
  it('search, set checklist and Home lookup read the same cents for the same finish', () => {
    const search = getCardQuote(record);
    const checklist = getCardQuote(record, 'holofoil');
    const lookup = getCardQuote(record, 'Holofoil');
    expect(search.cents).toBe(214510);
    expect(checklist.cents).toBe(214510);
    expect(lookup.cents).toBe(214510);
    expect(checklist.basis).toEqual(search.basis);
  });

  it('the detail fallback does not present the listing-derived figure as agreeing with the list price', () => {
    // No server quote and no series: the page falls back to the finish's own market field.
    const detail = resolveQuote({
      history: [],
      finishMarket: DETAIL_HOLOFOIL,
      catalogPrice: SEARCH_AND_CHECKLIST,
      finishLabel: 'Holofoil',
      finishKey: 'holofoil',
      isOnePiece: false,
      now: new Date('2026-12-18T15:00:00Z'),
    });
    expect(detail.value).toBe(DETAIL_HOLOFOIL);
    const comparison = compareFigures(listFigure('Search', getCardQuote(record)), detail.basis);
    // Both say "TCGplayer market, Holofoil, Near Mint, undated": same stated basis,
    // different cents. That is reported as a disagreement, never as agreement.
    expect(comparison.deltaCents).toBe(226470 - 214510);
    expect(comparison.sameBasis).toBe(true);
    expect(comparison.sameBasisDisagreement).toBe(true);
  });

  it('an asking price and the analysis reference are different bases, whatever the gap', () => {
    const page = listFigure('This page', getCardQuote(record));
    const ask = {
      ...page,
      label: 'Lowest listing',
      value: LOWEST_LISTING,
      kind: 'listing_low' as const,
    };
    const cmp = compareFigures(page, ask);
    expect(cmp.sameBasis).toBe(false);
    expect(cmp.differences.map((d) => d.code)).toEqual(['kind']);
    const analysis = {
      ...page,
      label: 'The analysis',
      value: ANALYSIS_REFERENCE,
      kind: 'sold_guide' as const,
      marketplace: 'pricecharting' as const,
      condition: 'Mixed conditions',
      day: '2026-09-24',
    };
    const second = compareFigures(page, analysis);
    expect(second.sameBasisDisagreement).toBe(false);
    expect(second.differences.map((d) => d.code)).toEqual([
      'kind',
      'marketplace',
      'condition',
      'observed_day',
    ]);
  });

  it('an unknown list price is not a figure of zero', () => {
    const unknown = getCardQuote({ ...record, marketPrice: undefined, tcgplayer: undefined });
    expect(unknown.value).toBeNull();
    const figure = listFigure('Search', unknown);
    expect(figure.value).toBeNull();
    expect(compareFigures(figure, figure).comparable).toBe(false);
  });
});

describe('a copied-forward chart point is not a fresh observation', () => {
  const base = {
    finishMarket: null,
    catalogPrice: null,
    finishLabel: 'Holofoil',
    finishKey: 'holofoil',
    isOnePiece: false,
    now: new Date('2026-12-18T20:00:00Z'),
  };

  it('dates the fallback headline by the day the figure was read', () => {
    const quote = resolveQuote({
      ...base,
      history: [
        { date: '2026-12-05', price: 2069.14 },
        { date: '2026-12-17', price: 2069.14, carriedForward: true, observedDay: '2026-12-05' },
        { date: '2026-12-18', price: 2069.14, carriedForward: true, observedDay: '2026-12-05' },
      ],
    });
    expect(quote.value).toBe(2069.14);
    expect(quote.asOf).toBe('2026-12-05');
    expect(quote.asOfLabel).toBe('Dec 5, 2026');
    expect(quote.basis.day).toBe('2026-12-05');
    expect(quote.stale).toBe(false);
  });

  it('calls a figure stale by its real read, however recent the copy', () => {
    const quote = resolveQuote({
      ...base,
      history: [
        { date: '2026-11-29', price: 1876.17 },
        { date: '2026-12-18', price: 1876.17, carriedForward: true, observedDay: '2026-11-29' },
      ],
    });
    expect(quote.asOfLabel).toBe('Nov 29, 2026');
    expect(quote.stale).toBe(true);
  });

  it('formatPriceHistory keeps the real read day on restated rows only', () => {
    const rows = [
      { date: '2026-12-05', price: 10, source: 'tcgdex', subTypeName: 'holofoil' },
      {
        date: '2026-12-06T00:00:00.000Z',
        price: 10,
        source: 'tcgdex',
        subTypeName: 'holofoil',
        carriedForward: true,
        observedDay: '2026-12-05',
      },
      { date: '2026-12-07', price: 0, source: 'tcgdex', subTypeName: 'holofoil' },
    ];
    expect(PriceHistoryApi.formatPriceHistory(rows, 'holofoil')).toEqual([
      { date: '2026-12-05', price: 10, source: 'tcgdex' },
      {
        date: '2026-12-06',
        price: 10,
        source: 'tcgdex',
        carriedForward: true,
        observedDay: '2026-12-05',
      },
    ]);
  });
});

describe('fetchCardQuote / fetchCardQuotes', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
  });

  it('asks for the named finish and game', async () => {
    get.mockResolvedValue({ status: 200, data: { data: { cardId: 'a-1' } } });
    const result = await fetchCardQuote('a-1', { game: 'pokemon', finish: 'reverseHolofoil' });
    expect(result).toEqual({ cardId: 'a-1' });
    const url = String(get.mock.calls[0][0]);
    expect(url).toContain('/api/quotes/card/a-1?');
    expect(url).toContain('game=pokemon');
    expect(url).toContain('finish=reverseHolofoil');
  });

  it('escapes a One Piece catalog id', async () => {
    get.mockResolvedValue({ status: 404, data: { error: 'Card not found.' } });
    const result = await fetchCardQuote('TS-01::TS01-120::Harbor Captain (Parallel)', {
      game: 'onepiece',
    });
    expect(result).toBeNull();
    expect(String(get.mock.calls[0][0])).toContain(
      encodeURIComponent('TS-01::TS01-120::Harbor Captain (Parallel)')
    );
  });

  it('returns a shared id as an ambiguity, never as a price', async () => {
    get.mockResolvedValue({
      status: 409,
      data: {
        ambiguous: true,
        cardId: 'TS01-120',
        candidates: [{ catalogId: 'x' }, { catalogId: 'y' }],
      },
    });
    const result = await fetchCardQuote('TS01-120', { game: 'onepiece' });
    expect(isAmbiguousQuote(result)).toBe(true);
    expect(result && 'quote' in result).toBe(false);
  });

  it('lets a server failure reject instead of reading as "no quote"', async () => {
    get.mockRejectedValue(new Error('Request failed with status code 500'));
    await expect(fetchCardQuote('a-1', { game: 'pokemon' })).rejects.toThrow('500');
    post.mockRejectedValue(new Error('Network Error'));
    await expect(fetchCardQuotes([{ cardId: 'a-1', game: 'pokemon' }])).rejects.toThrow('Network');
  });

  it('sends nothing for an empty list and keeps per-item finishes', async () => {
    expect(await fetchCardQuotes([])).toEqual([]);
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValue({ data: { data: [{ cardId: 'a-1', found: true }] } });
    await fetchCardQuotes(
      [
        { cardId: 'a-1', game: 'pokemon', finish: 'holofoil' },
        { cardId: 'b-2', game: 'onepiece' },
      ],
      { purpose: 'market_mark' }
    );
    expect(post.mock.calls[0][1]).toEqual({
      items: [
        { cardId: 'a-1', game: 'pokemon', finish: 'holofoil', purpose: 'market_mark' },
        { cardId: 'b-2', game: 'onepiece', purpose: 'market_mark' },
      ],
      detail: false,
    });
  });
});

describe('the server has no price for this finish', () => {
  const unknownFor = (finish: string) =>
    ({
      quote: {
        status: 'unknown',
        amount: null,
        basis: null,
        freshness: null,
        identity: { finish, printing: { edition: 'unlimited' } },
        unknownReason: 'no_observations',
        traceRef: 'q-unknown-1',
      },
      receipt: null,
    }) as never;

  it('shows no price, like every list, instead of the catalog record figure', () => {
    const quote = resolveQuote({
      history: [],
      finishMarket: null,
      catalogPrice: 51,
      finishLabel: 'Normal',
      isOnePiece: false,
      finishKey: 'normal',
      server: unknownFor('normal'),
    });
    expect(quote.value).toBeNull();
    expect(quote.traceRef).toBe('q-unknown-1');
  });

  it('an unknown answer for another finish does not blank this one', () => {
    const quote = resolveQuote({
      history: [],
      finishMarket: 12.5,
      catalogPrice: 51,
      finishLabel: 'Reverse Holofoil',
      isOnePiece: false,
      finishKey: 'reverseHolofoil',
      server: unknownFor('normal'),
    });
    expect(quote.value).toBe(12.5);
  });
});
