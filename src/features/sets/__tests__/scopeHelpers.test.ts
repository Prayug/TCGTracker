import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../services/vaultSyncService', () => ({ syncVaultToServer: vi.fn() }));

import type { VaultCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import type { SetTrackerCard } from '../../../services/setTrackerService';
import { sortSetRows } from '../../../utils/setCardSort';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  completionMilestones,
  customScope,
  stableBasketHistory,
  summarizeScope,
  totalsOf,
  type ScopeSlot,
} from '../scope/setScope';
import { basketNote, historyNotes } from '../scope/historyNotes';
import { lotFinish, lotsFromVault } from '../scope/holdings';
import {
  buildOnePieceSlotViews,
  buildPokemonSlotViews,
  isOnePieceVariant,
  wishKey,
} from '../scope/setView';
import { centsText, scopeExportFilename, scopeExportRows } from '../scope/scopeExport';
import {
  binderDraftForScope,
  missingLine,
  moneyText,
  scopeHandoffNote,
  slotCard,
  wantedLine,
} from '../scope/handoff';

const SET = { id: 'tst', name: 'Test Harbor', releaseDate: '2026/01/01', total: 3 };

const pokemonCards = (): SetTrackerCard[] => [
  {
    id: 'tst-1',
    name: 'Gull',
    number: '1',
    rarity: 'Common',
    images: { small: 'gull.png', large: 'gull.png' },
    set: SET,
    marketPrice: 0.1,
    finishes: [
      {
        slotId: 'tst-1::primary',
        role: 'primary',
        finish: 'normal',
        catalogKey: 'normal',
        label: 'Normal',
        price: 0.1,
        priceDate: null,
        priceSource: 'market_sync',
      },
      {
        slotId: 'tst-1::reverse',
        role: 'reverse',
        finish: 'reverseholofoil',
        catalogKey: 'reverseHolofoil',
        label: 'Reverse holo',
        price: 0.25,
        priceDate: null,
        priceSource: 'market_sync',
      },
    ],
  },
  {
    id: 'tst-2',
    name: 'Lighthouse',
    number: '2',
    rarity: 'Rare Holo',
    images: { small: 'light.png', large: 'light.png' },
    set: SET,
    marketPrice: 2.5,
    finishes: [
      {
        slotId: 'tst-2::primary',
        role: 'primary',
        finish: 'holofoil',
        catalogKey: 'holofoil',
        label: 'Holofoil',
        price: 2.5,
        priceDate: null,
        priceSource: 'market_sync',
      },
      {
        slotId: 'tst-2::reverse',
        role: 'reverse',
        finish: 'reverseholofoil',
        catalogKey: 'reverseHolofoil',
        label: 'Reverse holo',
        price: null,
        priceDate: null,
        priceSource: null,
      },
    ],
  },
  {
    id: 'tst-3',
    name: 'Captain',
    number: '3',
    rarity: 'Rare Ultra',
    images: { small: 'cap.png', large: 'cap.png' },
    set: SET,
    marketPrice: 40,
    finishes: [
      {
        slotId: 'tst-3::primary',
        role: 'primary',
        finish: 'holofoil',
        catalogKey: 'holofoil',
        label: 'Holofoil',
        price: 40,
        priceDate: null,
        priceSource: 'tcgplayer_catalog',
      },
    ],
  },
];

const entry = (card: Partial<VaultCard['card']>, extra: Partial<VaultCard> = {}): VaultCard => ({
  id: `v-${card.id}-${card.preferredVariant ?? 'x'}`,
  card: {
    name: 'x',
    number: '',
    images: { small: '', large: '' },
    set: SET,
    ...card,
  } as VaultCard['card'],
  purchasePrice: 0,
  purchaseDate: '2026-03-02T09:00:00.000Z',
  quantity: 1,
  condition: 'raw',
  ...extra,
});

describe('lotsFromVault', () => {
  const cards = pokemonCards();

  it('matches by catalog id and carries the finish, quantity and purchase date', () => {
    const lots = lotsFromVault(
      [entry({ id: 'tst-1', preferredVariant: 'reverseHolofoil' }, { quantity: 3 })],
      cards,
      SET
    );
    expect(lots).toEqual([
      {
        cardId: 'tst-1',
        finish: 'reverseholofoil',
        quantity: 3,
        acquiredOn: '2026-03-02T09:00:00.000Z',
      },
    ]);
  });

  it('matches an imported copy by set and number, and reads a finish written in the name', () => {
    const lots = lotsFromVault(
      [
        entry({
          id: 'collectr-991',
          number: '002/003',
          name: 'Lighthouse (Reverse Holofoil)',
          set: { ...SET, id: 'test-harbor' },
        }),
        entry({
          id: 'other-1',
          number: '1',
          set: { id: 'zzz', name: 'Another Set', releaseDate: '', total: 1 },
        }),
      ],
      cards,
      SET
    );
    expect(lots.map((l) => [l.cardId, l.finish])).toEqual([['tst-2', 'reverseholofoil']]);
    expect(lotFinish({ name: 'Gull' })).toBeNull();
    expect(lotFinish({ name: 'Gull', preferredVariant: 'Holofoil' })).toBe('holofoil');
  });

  it('a One Piece copy known only by number lands on the base print, not on every parallel', () => {
    const prints = [
      { id: 'OP-91::OP91-001_p1::Captain (Parallel)', number: 'OP91-001' },
      { id: 'OP-91::OP91-001::Captain', number: 'OP91-001' },
    ];
    const opSet = { id: 'OP-91', name: 'Test Voyage' };
    const lots = lotsFromVault(
      [
        entry({
          id: 'legacy-id',
          number: 'OP91-001',
          set: { ...SET, id: 'OP-91', name: 'Test Voyage' },
        }),
      ],
      prints,
      opSet,
      new Set(['OP-91::OP91-001::Captain'])
    );
    expect(lots.map((l) => l.cardId)).toEqual(['OP-91::OP91-001::Captain']);
  });
});

describe('slot views', () => {
  it('Pokémon: one view per catalog slot, tagged when it is not the numbered card', () => {
    const { views, basis } = buildPokemonSlotViews(pokemonCards());
    expect(basis).toBe('catalog');
    expect(views.map((v) => [v.slot.slotId, v.tag, v.variantKey, v.slot.priceCents])).toEqual([
      ['tst-1::primary', null, 'normal', 10],
      ['tst-1::reverse', 'Reverse holo', 'reverseHolofoil', 25],
      ['tst-2::primary', null, 'holofoil', 250],
      ['tst-2::reverse', 'Reverse holo', 'reverseHolofoil', null],
      ['tst-3::primary', null, 'holofoil', 4000],
    ]);
    expect(wishKey(views[0].slot)).toBe('tst-1');
    expect(wishKey(views[1].slot)).toBe('tst-1::reverse');
  });

  it('says so when an older payload has no slot list', () => {
    const legacy = pokemonCards().map(({ finishes: _finishes, ...c }) => ({
      ...c,
      reverseMarketPrice: 0.3,
    }));
    const { views, basis } = buildPokemonSlotViews(legacy);
    expect(basis).toBe('prices');
    expect(views).toHaveLength(6);
  });

  it('One Piece: base print first, parallels tagged by what the catalog calls them', () => {
    const op = (
      id: string,
      number: string,
      name: string,
      cardImageId: string,
      marketPrice?: number
    ): OnePieceCard => ({
      id,
      number,
      name,
      cardImageId,
      marketPrice,
      rarity: 'SR',
      images: { small: '', large: '' },
      set: { id: 'OP-91', name: 'Test Voyage' },
    });
    const { views } = buildOnePieceSlotViews([
      op(
        'OP-91::OP91-001_p1::Captain (001) (Parallel)',
        'OP91-001',
        'Captain (001) (Parallel)',
        'OP91-001_p1',
        60
      ),
      op('OP-91::OP91-001::Captain (001)', 'OP91-001', 'Captain (001)', 'OP91-001', 1.5),
      op('OP-91::OP91-002_p2::Navigator (Manga)', 'OP91-002', 'Navigator (Manga)', 'OP91-002_p2'),
      op('OP-91::OP91-002::Navigator', 'OP91-002', 'Navigator', 'OP91-002', 4),
    ]);
    expect(views.map((v) => [v.slot.role, v.slot.pocket, v.tag, v.slot.priceCents])).toEqual([
      ['primary', 'OP91-001', null, 150],
      ['parallel', 'OP91-001', 'Parallel', 6000],
      ['primary', 'OP91-002', null, 400],
      ['parallel', 'OP91-002', 'Manga', null],
    ]);
    expect(isOnePieceVariant({ number: 'OP91-001', cardImageId: '', name: 'Captain (001)' })).toBe(
      false
    );
    expect(
      isOnePieceVariant({ number: 'OP91-001', cardImageId: '', name: 'Captain (Alternate Art)' })
    ).toBe(true);
  });
});

describe('export and hand-offs carry the scope', () => {
  const { views } = buildPokemonSlotViews(pokemonCards());
  const slots = views.map((v) => v.slot);
  const viewBySlot = new Map(views.map((v) => [v.slot.slotId, v]));
  const lots = [{ cardId: 'tst-1', finish: 'reverseholofoil', quantity: 2 }];
  const master = summarizeScope(slots, lots, MASTER_SCOPE);

  it('formats cents without float drift', () => {
    expect(centsText(802898)).toBe('8028.98');
    expect(centsText(5)).toBe('0.05');
    expect(moneyText(802898)).toBe('$8,028.98');
    expect(moneyText(0)).toBe('$0.00');
  });

  it('writes one row per slot and the scope totals under them', () => {
    const rows = scopeExportRows({
      summary: master,
      statuses: master.statuses,
      viewBySlot,
      wished: new Set(['tst-2::reverse']),
    });
    expect(rows[0][3]).toBe('Slot');
    expect(rows.slice(1, 6)).toEqual([
      ['1', 'Gull', 'Common', 'Numbered card', 'no', '0', 'no', '0.10'],
      ['1', 'Gull', 'Common', 'Reverse holo', 'yes', '2', 'no', '0.25'],
      ['2', 'Lighthouse', 'Rare Holo', 'Numbered card', 'no', '0', 'no', '2.50'],
      ['2', 'Lighthouse', 'Rare Holo', 'Reverse holo', 'no', '0', 'yes', ''],
      ['3', 'Captain', 'Rare Ultra', 'Numbered card', 'no', '0', 'no', '40.00'],
    ]);
    expect(rows.slice(6)).toEqual([
      [],
      [
        'Scope',
        'Master set',
        'Every numbered card plus every other finish and parallel the catalog lists',
      ],
      ['Slots', '5', '3 numbered cards + 2 reverse holos'],
      ['Owned', '1'],
      ['Missing', '4'],
      ['Set value', '42.85', '4 of 5 slots priced'],
      ['Your part', '0.25'],
      ['Cost to complete', '42.60', '1 missing with no price, not included'],
    ]);
    expect(scopeExportFilename('Test Harbor', MASTER_SCOPE, true)).toBe(
      'test-harbor-master-set-missing.csv'
    );
    expect(scopeExportFilename('Test Harbor', NUMBERED_SCOPE, false)).toBe(
      'test-harbor-numbered-checklist-checklist.csv'
    );
  });

  it('describes what is missing with count, cost and coverage', () => {
    expect(missingLine(master)).toBe('4 missing · at least $42.60 to complete · 3 of 4 priced');
    const numbered = summarizeScope(slots, lots, NUMBERED_SCOPE);
    expect(missingLine(numbered)).toBe('2 missing · $42.50 to complete · 2 of 2 priced');
    expect(scopeHandoffNote(numbered)).toBe(
      'Numbered checklist (3 numbered cards): 1 of 3 owned · 2 missing · $42.50 to complete · 2 of 2 priced'
    );
    const unpricedOnly = summarizeScope(slots, [], customScope(['reverse'], ['Rare Holo']));
    expect(missingLine(unpricedOnly)).toBe('1 missing · no price for any of them · 0 of 1 priced');
    const done = summarizeScope(
      slots,
      [{ cardId: 'tst-3', finish: null, quantity: 1 }],
      customScope(['primary'], ['Rare Ultra'])
    );
    expect(missingLine(done)).toBe('Complete: all 1 slots owned');
  });

  it('the set wishlist carries count, cost and coverage under the same scope', () => {
    const wished = new Set(['tst-1', 'tst-2::reverse', 'tst-3']);
    const wanted = master.statuses.filter((s) => wished.has(wishKey(s.slot)));
    const totals = totalsOf(wanted);
    expect(totals).toMatchObject({
      required: 3,
      owned: 0,
      missing: 3,
      missingCostCents: 10 + 4000,
      missingPricedCount: 2,
      missingUnpricedCount: 1,
    });
    expect(wantedLine('Master set', totals)).toBe(
      'Master set: 3 wanted · 0 owned · 3 missing · at least $40.10 to buy · 2 of 3 priced'
    );
    expect(wantedLine('Master set', totalsOf([]))).toBe('Master set: nothing wanted');
  });

  it('a binder gets one pocket per slot, the reverse beside its numbered card', () => {
    const draft = binderDraftForScope({
      setName: 'Test Harbor',
      game: 'pokemon',
      summary: master,
      statuses: master.statuses,
      viewBySlot,
    });
    expect(draft.name).toBe('Test Harbor: master set');
    expect(draft.themeDescription).toContain(
      'Master set (3 numbered cards + 2 reverse holos): 1 of 5 owned'
    );
    expect(draft.budgetCents).toBe(4260);
    expect(draft.slots.map((s) => [s.slotPosition, s.cardId, s.marketPriceCents])).toEqual([
      [0, 'tst-1', 10],
      [1, 'tst-1', 25],
      [2, 'tst-2', 250],
      [3, 'tst-2', undefined],
      [4, 'tst-3', 4000],
    ]);
    expect(JSON.parse(draft.slots[1].cardSnapshot)).toMatchObject({
      cardName: 'Gull (Reverse holo)',
      marketPrice: 0.25,
      owned: true,
    });
    expect(JSON.parse(draft.slots[3].cardSnapshot).marketPrice).toBeNull();
  });

  it('a card added from a slot carries that slot’s finish and price', () => {
    const reverse = slotCard(views[1]);
    expect(reverse.preferredVariant).toBe('reverseHolofoil');
    expect(reverse.marketPrice).toBe(0.25);
    expect(slotCard(views[3]).marketPrice).toBeUndefined();
    // Saved to the vault, it fills the reverse pocket only.
    const lot = lotsFromVault([entry(reverse)], pokemonCards(), SET);
    const after = summarizeScope(slots, lot, MASTER_SCOPE);
    expect(after.byRole.reverse?.owned).toBe(1);
    expect(after.byRole.primary?.owned).toBe(0);
  });

  it('prices the cheapest way to each completion target', () => {
    expect(completionMilestones(master, [40, 80, 100])).toEqual([
      { targetPct: 40, slotsNeeded: 1, costCents: 10 },
      { targetPct: 80, slotsNeeded: 3, costCents: 10 + 250 + 4000 },
      // The last slot has no price: the cost of a complete master set is unknown.
      { targetPct: 100, slotsNeeded: 4, costCents: null },
    ]);
    expect(completionMilestones(master, [20])).toEqual([
      { targetPct: 20, slotsNeeded: 0, costCents: 0 },
    ]);
  });

  it('sorts slots with unpriced ones last in both price directions', () => {
    const cardOf = (s: (typeof master.statuses)[number]) => viewBySlot.get(s.slot.slotId)!.card;
    const price = (s: (typeof master.statuses)[number]) => s.slot.priceCents;
    const ids = (sort: 'price-high' | 'price-low' | 'number') =>
      sortSetRows(master.statuses, sort, cardOf, price).map((s) => s.slot.slotId);
    expect(ids('price-high')).toEqual([
      'tst-3::primary',
      'tst-2::primary',
      'tst-1::reverse',
      'tst-1::primary',
      'tst-2::reverse',
    ]);
    expect(ids('price-low')).toEqual([
      'tst-1::primary',
      'tst-1::reverse',
      'tst-2::primary',
      'tst-3::primary',
      'tst-2::reverse',
    ]);
    expect(ids('number')).toEqual([
      'tst-1::primary',
      'tst-1::reverse',
      'tst-2::primary',
      'tst-2::reverse',
      'tst-3::primary',
    ]);
  });
});

describe('history notes', () => {
  const slot = (n: number, priceCents: number | null = 100): ScopeSlot => ({
    slotId: `h-${n}`,
    cardId: `h-${n}`,
    pocket: `h-${n}`,
    role: 'primary',
    finish: null,
    rarity: null,
    priceCents,
  });
  const basket = Array.from({ length: 10 }, (_, i) => slot(i + 1));
  const days = (slotIds: string[], dates: string[]) =>
    slotIds.flatMap((slotId) => dates.map((date) => ({ slotId, date, priceCents: 100 })));
  const all = basket.map((s) => s.slotId);
  const full = stableBasketHistory(basket, days(all, ['2026-11-01', '2026-11-02']));

  it('says which slots a drawn line follows, and what it leaves out', () => {
    expect(basketNote('Set value', full)).toBe(
      'Set value follows the same 10 of 10 slots every day since Nov 1.'
    );
    const nine = stableBasketHistory(basket, days(all.slice(0, 9), ['2026-11-01', '2026-11-02']));
    expect(basketNote("Today's missing slots", nine, true)).toBe(
      "Today's missing slots follow the same 9 of 10 slots every day since Nov 1. 1 left out (1 with no price)."
    );
  });

  it('says why a line is not drawn', () => {
    const sparse = stableBasketHistory(basket, days(all.slice(0, 4), ['2026-11-01']));
    expect(basketNote('Set value', sparse)).toBe(
      'Set value is not drawn: 4 of 10 slots have a price in this window, and a line needs 90%.'
    );
    const oneDay = stableBasketHistory(basket, days(all, ['2026-11-01']));
    expect(basketNote("Today's missing slots", oneDay, true)).toBe(
      "Today's missing slots are not drawn: this window holds one day of prices."
    );
  });

  it('with nothing owned, points the cost to complete at the set value line', () => {
    expect(
      historyNotes({
        value: full,
        completion: null,
        required: 10,
        owned: 0,
        missing: 10,
        game: 'pokemon',
      })
    ).toEqual([
      'Set value follows the same 10 of 10 slots every day since Nov 1.',
      'You own none of this scope yet, so the cost to complete is the set value line.',
    ]);
  });

  it('says so when the price archive knows fewer slots than the page counts', () => {
    const missing = stableBasketHistory(
      basket.slice(0, 6),
      days(all.slice(0, 6), ['2026-11-01', '2026-11-02'])
    );
    const notes = historyNotes({
      value: full,
      completion: missing,
      required: 12,
      owned: 4,
      missing: 8,
      game: 'onepiece',
    });
    expect(notes).toEqual([
      'Set value follows the same 10 of 10 slots every day since Nov 1.',
      "Today's missing slots follow the same 6 of 6 slots every day since Nov 1.",
      'The price archive knows 6 of the 8 missing slots; the others have no history to follow.',
      'The price archive knows 10 of the 12 slots in this scope; the others have no history to follow.',
      'Each print is followed at its daily market price. Days with no price recorded keep the last one.',
    ]);
  });
});
