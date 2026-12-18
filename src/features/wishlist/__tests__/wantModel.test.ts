import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WishlistItem } from '../../../services/cardWishlistService';
import {
  buildWantRow,
  filterWantRows,
  formatMinor,
  matchingWants,
  parseTargetCents,
  sortWantRows,
  summarizeWants,
  targetFor,
  toWant,
  wantStatus,
  type Want,
  type WantQuote,
} from '../wantModel';

vi.mock('../../../services/watchlistSyncService', () => ({
  syncLocalListsToServer: vi.fn(async () => undefined),
  syncListTypeWipe: vi.fn(async () => undefined),
}));
// Load the service's module graph while collecting, outside any test's 5 s budget;
// the tests below import it again (from the module cache) after clearing storage.
import '../../../services/cardWishlistService';


const card = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    name: id.toUpperCase(),
    number: '1',
    set: { id: 's', name: 'Set' },
    ...extra,
  }) as WishlistItem['card'];

const stored = (id: string, extra: Partial<WishlistItem> = {}): WishlistItem => ({
  id: `w-${id}`,
  card: card(extra.card?.id ?? id),
  addedAt: '2026-10-01T00:00:00Z',
  priority: 'medium',
  game: 'pokemon',
  ...extra,
});

const usd = (cents: number | null, basis = 'Market, Dec 17'): WantQuote => ({
  cents,
  currency: 'USD',
  basis,
  observedDay: '2026-12-17',
});

describe('toWant: legacy entries stay readable', () => {
  it('reads a pre-model entry: dollar target to cents, finish unstated, card-record price as price when added', () => {
    const legacy = {
      id: 'wish-1',
      card: card('swsh7-215', { tcgplayer: { updatedAt: '2026/09/30' } }),
      addedAt: '2026-10-01T12:00:00Z',
      targetPrice: 41.1,
      priority: 'high',
      notes: 'Alt art',
      game: 'pokemon',
    } as WishlistItem;
    const want = toWant(legacy, 4999);
    expect(want).toMatchObject({
      id: 'wish-1',
      cardId: 'swsh7-215',
      finish: null,
      condition: null,
      priority: 'high',
      target: { cents: 4110, currency: 'USD' },
      priceWhenAdded: { cents: 4999, currency: 'USD', basis: 'card-record', asOf: '2026/09/30' },
      acquired: null,
      notes: 'Alt art',
    });
    // Nothing about the stored item is lost: the original rides along untouched.
    expect(want.item).toBe(legacy);
  });

  it('prefers the cents target and the recorded price over legacy fields', () => {
    const want = toWant(
      stored('a', {
        targetPrice: 10,
        targetCents: 1234,
        targetCurrency: 'USD',
        priceWhenAdded: {
          cents: 2000,
          currency: 'USD',
          asOf: '2026-11-01T00:00:00Z',
          basis: 'quote',
        },
      }),
      9999
    );
    expect(want.target).toEqual({ cents: 1234, currency: 'USD' });
    expect(want.priceWhenAdded?.cents).toBe(2000);
  });

  it('a missing or non-positive legacy target is no target, and no snapshot price is no history', () => {
    expect(toWant(stored('a', { targetPrice: 0 }), null).target).toBeNull();
    expect(toWant(stored('a'), 0).priceWhenAdded).toBeNull();
  });
});

describe('target status with unknown prices', () => {
  const want = (target: number | null, currency: 'USD' | 'JPY' = 'USD'): Want =>
    toWant(
      stored('a', target != null ? { targetCents: target, targetCurrency: currency } : {}),
      null
    );

  it('a missing price is never at target', () => {
    expect(wantStatus(want(5000), null)).toBe('no-price');
    expect(wantStatus(want(5000), usd(null))).toBe('no-price');
    expect(buildWantRow(want(5000), usd(null)).gapCents).toBeNull();
  });

  it('compares in integer cents, at target inclusive', () => {
    expect(wantStatus(want(5000), usd(5000))).toBe('at-target');
    expect(wantStatus(want(5000), usd(5001))).toBe('above');
    expect(buildWantRow(want(5000), usd(4750)).gapCents).toBe(-250);
  });

  it('a yen target is not compared with a dollar price', () => {
    expect(wantStatus(want(8000, 'JPY'), usd(100))).toBe('no-price');
  });

  it('no target, and acquired wants, carry no target status', () => {
    expect(wantStatus(want(null), usd(100))).toBe('no-target');
    const got = toWant(
      stored('a', { targetCents: 100, acquired: { at: 'x', via: 'vault' } }),
      null
    );
    expect(wantStatus(got, usd(50))).toBe('acquired');
  });

  it('change since added needs both prices', () => {
    const w = toWant(
      stored('a', {
        priceWhenAdded: { cents: 4000, currency: 'USD', asOf: '2026-10-01', basis: 'quote' },
      }),
      null
    );
    expect(buildWantRow(w, usd(5000)).sinceAdded).toEqual({ deltaCents: 1000, pct: 25 });
    expect(buildWantRow(w, usd(null)).sinceAdded).toBeNull();
    expect(buildWantRow(toWant(stored('b'), null), usd(5000)).sinceAdded).toBeNull();
  });
});

describe('sorting, filtering and the estimate', () => {
  const rows = [
    buildWantRow(toWant(stored('cheap', { targetCents: 1000 }), null), usd(900)),
    buildWantRow(toWant(stored('unknown', { targetCents: 1000 }), null), usd(null)),
    buildWantRow(toWant(stored('dear', { targetCents: 1000, priority: 'high' }), null), usd(3000)),
    buildWantRow(
      toWant(stored('got', { acquired: { at: '2026-12-01', via: 'vault' } }), null),
      usd(700)
    ),
  ];

  it('unknown sorts last under every price sort', () => {
    for (const sort of ['gap', 'price', 'since'] as const) {
      const out = sortWantRows(rows, sort).filter((r) => !r.want.acquired);
      expect(out[out.length - 1].want.cardId).toBe('unknown');
    }
  });

  it('estimate counts open, priced wants only and says how many are unpriced', () => {
    expect(summarizeWants(rows)).toEqual({
      open: 3,
      acquired: 1,
      priced: 2,
      unpriced: 1,
      knownCostCents: 3900,
      withTarget: 3,
      atTarget: 1,
      atTargetCostCents: 900,
    });
  });

  it('acquired wants show only under the acquired filter', () => {
    expect(filterWantRows(rows, 'open').map((r) => r.want.cardId)).toEqual([
      'cheap',
      'unknown',
      'dear',
    ]);
    expect(filterWantRows(rows, 'acquired').map((r) => r.want.cardId)).toEqual(['got']);
    expect(filterWantRows(rows, 'at-target').map((r) => r.want.cardId)).toEqual(['cheap']);
  });

  it('parses targets to minor units and formats them back', () => {
    expect(parseTargetCents('$1,234.5')).toBe(123450);
    expect(parseTargetCents('')).toBeNull();
    expect(parseTargetCents('0')).toBeUndefined();
    expect(parseTargetCents('abc')).toBeUndefined();
    expect(parseTargetCents('8000', 'JPY')).toBe(8000);
    expect(formatMinor(123450)).toBe('$1,234.50');
    expect(formatMinor(-250)).toBe('-$2.50');
    expect(formatMinor(8000, 'JPY')).toBe('¥8,000');
  });
});

describe('exact prints: which wants a purchase resolves and which target applies', () => {
  const wants = [
    toWant(stored('holo', { card: card('sv1-1'), finish: 'holofoil', targetCents: 500 }), null),
    toWant(
      stored('rev', { card: card('sv1-1'), finish: 'reverseHolofoil', targetCents: 300 }),
      null
    ),
    toWant(stored('any', { card: card('sv1-1'), targetCents: 900 }), null),
    toWant(stored('other', { card: card('sv1-2'), finish: 'holofoil' }), null),
    toWant(
      stored('done', {
        card: card('sv1-1'),
        finish: 'holofoil',
        acquired: { at: '2026-11-01', via: 'vault' },
      }),
      null
    ),
    toWant(stored('op', { card: card('sv1-1'), game: 'onepiece' }), null),
  ];

  it('a purchase of one finish matches that finish and finish-less wants only', () => {
    const ids = matchingWants(wants, { cardId: 'sv1-1', game: 'pokemon', finish: 'holofoil' }).map(
      (w) => w.id
    );
    expect(ids).toEqual(['w-holo', 'w-any']);
  });

  it('an unknown bought finish matches only wants that never named one', () => {
    const ids = matchingWants(wants, { cardId: 'sv1-1', game: 'pokemon', finish: null }).map(
      (w) => w.id
    );
    expect(ids).toEqual(['w-any']);
  });

  it('the exact finish target wins; otherwise the finish-less one applies', () => {
    expect(
      targetFor(wants, { cardId: 'sv1-1', game: 'pokemon', finish: 'reverseHolofoil' })?.id
    ).toBe('w-rev');
    expect(
      targetFor(wants, { cardId: 'sv1-1', game: 'pokemon', finish: '1stEditionHolofoil' })?.id
    ).toBe('w-any');
    expect(targetFor(wants, { cardId: 'sv1-9', game: 'pokemon' })).toBeNull();
  });
});

describe('cardWishlistService: storage, migration and the acquired action', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('reads entries written before the want model and keeps every field when edited', async () => {
    const { cardWishlistService } = await import('../../../services/cardWishlistService');
    const legacy = [
      {
        id: 'wish-old',
        card: { id: 'base1-4', name: 'Charizard', set: { name: 'Base' } },
        addedAt: '2025-01-02T00:00:00Z',
        targetPrice: 250,
        priority: 'high',
        notes: 'shadowless',
        game: 'pokemon',
        someFieldFromAnOlderBuild: 7,
      },
    ];
    localStorage.setItem('tcg_card_wishlist_pokemon', JSON.stringify(legacy));
    expect(cardWishlistService.isWishlisted('base1-4', 'pokemon')).toBe(true);
    cardWishlistService.update('wish-old', { condition: 'LP' }, 'pokemon');
    const after = JSON.parse(localStorage.getItem('tcg_card_wishlist_pokemon') ?? '[]')[0];
    expect(after).toMatchObject({
      id: 'wish-old',
      targetPrice: 250,
      notes: 'shadowless',
      someFieldFromAnOlderBuild: 7,
      condition: 'LP',
    });
  });

  it('one want per exact print: two finishes of a card are two wants, a repeat add is a no-op', async () => {
    const { cardWishlistService } = await import('../../../services/cardWishlistService');
    const c = card('sv1-1') as never;
    const now = new Date('2026-12-18T10:00:00Z');
    const a = cardWishlistService.add(c, { finish: 'holofoil', priceWhenAddedCents: 1200, now });
    const b = cardWishlistService.add(c, {
      finish: 'reverseHolofoil',
      priceWhenAddedCents: null,
      now,
    });
    const again = cardWishlistService.add(c, { finish: 'holofoil', now });
    expect(again.id).toBe(a.id);
    expect(b.id).not.toBe(a.id);
    expect(a.priceWhenAdded).toEqual({
      cents: 1200,
      currency: 'USD',
      asOf: '2026-12-18T10:00:00.000Z',
      basis: 'quote',
    });
    // An unknown quote is recorded as no price, never $0.
    expect(b.priceWhenAdded).toBeNull();
  });

  it('a USD cents target keeps the legacy dollar field in step; a yen target clears it', async () => {
    const { cardWishlistService } = await import('../../../services/cardWishlistService');
    const w = cardWishlistService.add(card('sv1-3') as never, { priceWhenAddedCents: null });
    cardWishlistService.update(w.id, { targetCents: 4110, targetCurrency: 'USD' }, 'pokemon');
    expect(cardWishlistService.getItems('pokemon')[0]).toMatchObject({
      targetCents: 4110,
      targetPrice: 41.1,
    });
    cardWishlistService.update(w.id, { targetCents: 8000, targetCurrency: 'JPY' }, 'pokemon');
    const yen = cardWishlistService.getItems('pokemon')[0];
    expect(yen.targetPrice).toBeUndefined();
    // A legacy caller writing dollars keeps the cents field in step.
    cardWishlistService.update(w.id, { targetPrice: 12.34 }, 'pokemon');
    expect(cardWishlistService.getItems('pokemon')[0]).toMatchObject({
      targetCents: 1234,
      targetCurrency: 'USD',
    });
  });

  it('marks only the named wants acquired and keeps them as history', async () => {
    const { cardWishlistService } = await import('../../../services/cardWishlistService');
    const c = card('sv1-1') as never;
    const holo = cardWishlistService.add(c, { finish: 'holofoil', priceWhenAddedCents: null });
    const rev = cardWishlistService.add(c, {
      finish: 'reverseHolofoil',
      priceWhenAddedCents: null,
    });
    const n = cardWishlistService.markAcquired([holo.id], 'pokemon', {
      via: 'vault',
      at: '2026-12-18T11:00:00Z',
    });
    expect(n).toBe(1);
    const items = cardWishlistService.getItems('pokemon');
    expect(items.find((i) => i.id === holo.id)?.acquired).toEqual({
      via: 'vault',
      at: '2026-12-18T11:00:00Z',
    });
    expect(items.find((i) => i.id === rev.id)?.acquired ?? null).toBeNull();
    // Removing the card from the wishlist drops open wants and keeps the history.
    cardWishlistService.remove('sv1-1', 'pokemon');
    expect(cardWishlistService.getItems('pokemon').map((i) => i.id)).toEqual([holo.id]);
    expect(cardWishlistService.isWishlisted('sv1-1', 'pokemon')).toBe(false);
  });
});

describe('a saved target follows the user', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('server items hydrate locally with every want field, and the target reads for the exact print', async () => {
    const { cardWishlistService } = await import('../../../services/cardWishlistService');
    const { getWantTarget, listWants } = await import('../wants');
    cardWishlistService.replaceWishlistFromRemote([
      {
        id: 'w-rev',
        cardId: 'sv1-1',
        cardName: 'Sprigatito',
        game: 'pokemon',
        listType: 'wishlist',
        priority: 'high',
        targetPrice: 1,
        addedAt: '2026-12-01T00:00:00Z',
        card: card('sv1-1'),
        finish: 'reverseHolofoil',
        condition: 'LP',
        targetCents: 100,
        targetCurrency: 'USD',
        origin: { kind: 'binder', id: '3', label: 'Grass page' },
      },
      {
        id: 'w-any',
        cardId: 'sv1-1',
        cardName: 'Sprigatito',
        game: 'pokemon',
        listType: 'wishlist',
        targetPrice: 2,
        card: card('sv1-1'),
      },
      {
        id: 'w-op',
        cardId: 'OP05-119',
        cardName: 'Luffy',
        game: 'onepiece',
        listType: 'wishlist',
        targetCents: 8000,
        targetCurrency: 'JPY',
        card: card('OP05-119'),
      },
    ]);
    expect(getWantTarget({ cardId: 'sv1-1', game: 'pokemon', finish: 'reverseHolofoil' })).toEqual({
      wantId: 'w-rev',
      cents: 100,
      currency: 'USD',
      priority: 'high',
      condition: 'LP',
      finish: 'reverseHolofoil',
    });
    // Another finish falls back to the want that never named one.
    expect(getWantTarget({ cardId: 'sv1-1', game: 'pokemon', finish: 'holofoil' })?.wantId).toBe(
      'w-any'
    );
    expect(getWantTarget({ cardId: 'OP05-119', game: 'onepiece' })).toMatchObject({
      cents: 8000,
      currency: 'JPY',
    });
    expect(getWantTarget({ cardId: 'sv1-9', game: 'pokemon' })).toBeNull();
    expect(listWants().map((w) => w.id)).toEqual(['w-rev', 'w-any', 'w-op']);
    expect(listWants('pokemon')[0].origin).toEqual({
      kind: 'binder',
      id: '3',
      label: 'Grass page',
    });
  });
});
