import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScopeHistory } from '../components/ScopeHistory';
import {
  setTrackerService,
  type SetScopeHistory,
  type SetTrackerCard,
} from '../../../services/setTrackerService';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  stableBasketHistory,
  summarizeScope,
  type BasketHistory,
  type ScopeSlot,
  type SetScope,
  type SlotObservation,
} from '../scope/setScope';
import { buildPokemonSlotViews, scopePriceSource } from '../scope/setView';
import { foldLotFinishes } from '../scope/holdings';
import { FROZEN_EVOLVING_SKIES, frozenEvolvingSkiesPayload } from './evolvingSkiesFrozen';

// The chart has its own tests; here it only says what it was asked to draw.
vi.mock('../../../components/exchange/StepPriceChart', () => ({
  StepPriceChart: ({ title, series }: { title: string; series: { label: string }[] }) => (
    <div data-testid="chart">
      {title} | {series.map((s) => s.label).join(', ')}
    </div>
  ),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const slot = (
  cardId: string,
  role: 'primary' | 'reverse',
  priceCents: number | null
): ScopeSlot => ({
  slotId: `${cardId}::${role}`,
  cardId,
  pocket: cardId,
  role,
  finish: role === 'reverse' ? 'reverseholofoil' : 'normal',
  rarity: 'Common',
  priceCents,
});

const SLOTS: ScopeSlot[] = [
  slot('tst-1', 'primary', 10),
  slot('tst-1', 'reverse', 25),
  slot('tst-2', 'primary', 20),
  slot('tst-2', 'reverse', 30),
];

const basket = (valueCents: number): BasketHistory => ({
  points: [
    { date: '2026-12-17', valueCents },
    { date: '2026-12-18', valueCents },
  ],
  basketCount: 2,
  stableCount: 2,
  observedCount: 2,
  excludedNoHistory: 0,
  excludedLateStart: 0,
  slotCoveragePct: 100,
  valueCoveragePct: 100,
  meetsCoverageRule: true,
  startDate: '2026-12-17',
});

const history = (valueCents: number): SetScopeHistory => ({
  range: '90d',
  requiredCount: 2,
  value: basket(valueCents),
  completion: null,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('price history never draws one scope or set under another', () => {
  it('a scope switch hides the previous scope’s line until its own answer arrives', async () => {
    const numberedAnswer = deferred<SetScopeHistory>();
    const masterAnswer = deferred<SetScopeHistory>();
    const spy = vi
      .spyOn(setTrackerService, 'getScopeHistory')
      .mockImplementation((_set, _range, scope) =>
        scope.kind === 'master' ? masterAnswer.promise : numberedAnswer.promise
      );
    const numbered = summarizeScope(SLOTS, [], NUMBERED_SCOPE);
    const master = summarizeScope(SLOTS, [], MASTER_SCOPE);

    const view = render(
      <ScopeHistory setId="tst" setName="Test Harbor" game="pokemon" summary={numbered} />
    );
    await act(async () => numberedAnswer.resolve(history(30)));
    expect(screen.getByTestId('chart').textContent).toContain('Set value (numbered checklist)');

    view.rerender(
      <ScopeHistory setId="tst" setName="Test Harbor" game="pokemon" summary={master} />
    );
    expect(spy).toHaveBeenCalledTimes(2);
    // The numbered line is not relabelled as the master set while the master set loads.
    expect(screen.queryByTestId('chart')).toBeNull();
    expect(screen.queryByTestId('history-notes')).toBeNull();

    await act(async () => masterAnswer.resolve(history(85)));
    expect(screen.getByTestId('chart').textContent).toContain('Set value (master set)');
  });

  it('an answer for the previous set that arrives while the next set loads is never shown', async () => {
    const firstSet = deferred<SetScopeHistory>();
    const nextSet = deferred<SetScopeHistory>();
    vi.spyOn(setTrackerService, 'getScopeHistory').mockImplementation((setId) =>
      setId === 'one' ? firstSet.promise : nextSet.promise
    );
    const full = summarizeScope(SLOTS, [], NUMBERED_SCOPE);
    const loading = summarizeScope([], [], NUMBERED_SCOPE);

    const view = render(<ScopeHistory setId="one" setName="One" game="pokemon" summary={full} />);
    // The page clears its cards while the next set loads, so the scope asks for nothing.
    view.rerender(<ScopeHistory setId="two" setName="Two" game="pokemon" summary={loading} />);
    await act(async () => firstSet.resolve(history(30)));
    view.rerender(<ScopeHistory setId="two" setName="Two" game="pokemon" summary={full} />);

    expect(screen.queryByTestId('chart')).toBeNull();
    await act(async () => nextSet.resolve(history(44)));
    expect(screen.getByTestId('chart').textContent).toContain('Two price history');
  });

  it('a game switch never shows the other game’s history for the same set id', async () => {
    const pokemonAnswer = deferred<SetScopeHistory>();
    const onePieceAnswer = deferred<SetScopeHistory>();
    vi.spyOn(setTrackerService, 'getScopeHistory').mockImplementation(
      (_set, _range, _scope, _basket, game) =>
        game === 'onepiece' ? onePieceAnswer.promise : pokemonAnswer.promise
    );
    const full = summarizeScope(SLOTS, [], NUMBERED_SCOPE);
    const view = render(<ScopeHistory setId="x" setName="X" game="pokemon" summary={full} />);
    await act(async () => pokemonAnswer.resolve(history(30)));
    expect(screen.getByTestId('chart')).toBeTruthy();

    view.rerender(<ScopeHistory setId="x" setName="X" game="onepiece" summary={full} />);
    expect(screen.queryByTestId('chart')).toBeNull();
  });
});

describe('the set value names its source only when every priced slot has it', () => {
  const card = (
    id: string,
    finishes: { role: 'primary' | 'reverse'; price: number | null; feed?: string | null }[]
  ): SetTrackerCard =>
    ({
      id,
      name: id,
      number: id.split('-')[1],
      rarity: 'Common',
      images: { small: '', large: '' },
      set: { id: 'tst', name: 'Test Harbor' },
      marketPrice: finishes[0].price,
      finishes: finishes.map((f) => ({
        slotId: `${id}::${f.role}`,
        role: f.role,
        finish: f.role === 'reverse' ? 'reverseholofoil' : 'normal',
        catalogKey: f.role === 'reverse' ? 'reverseHolofoil' : 'normal',
        label: f.role === 'reverse' ? 'Reverse holo' : 'Normal',
        price: f.price,
        priceDate: f.price == null ? null : '2026-12-18',
        priceSource: f.price == null ? null : 'market_sync',
        quote:
          f.feed === undefined
            ? undefined
            : {
                traceRef: `t-${id}-${f.role}`,
                status: f.price == null ? 'unknown' : 'resolved',
                kind: f.price == null ? null : 'market_mark',
                feed: f.feed,
                freshness: null,
                observedDay: f.price == null ? null : '2026-12-18',
                line: 'x',
              },
      })),
    }) as unknown as SetTrackerCard;

  const sourceOf = (cards: SetTrackerCard[], scope = MASTER_SCOPE) => {
    const { views } = buildPokemonSlotViews(cards);
    const summary = summarizeScope(
      views.map((v) => v.slot),
      [],
      scope
    );
    return scopePriceSource(summary.statuses, new Map(views.map((v) => [v.slot.slotId, v])));
  };

  it('one feed behind every priced slot is named; an unpriced slot does not count against it', () => {
    expect(
      sourceOf([
        card('tst-1', [
          { role: 'primary', price: 0.1, feed: 'tcgcsv' },
          { role: 'reverse', price: null, feed: null },
        ]),
        card('tst-2', [{ role: 'primary', price: 4, feed: 'tcgcsv' }]),
      ])
    ).toBe('TCGplayer daily export');
  });

  it('a Japanese set priced through another relay is not called TCGplayer', () => {
    expect(sourceOf([card('sv2a-25', [{ role: 'primary', price: 3, feed: 'tcgdex_ja' }])])).toBe(
      'TCGdex relay (Japanese)'
    );
  });

  it('two feeds, or a price with no quote behind it, name no source', () => {
    expect(
      sourceOf([
        card('tst-1', [{ role: 'primary', price: 0.1, feed: 'tcgcsv' }]),
        card('tst-2', [{ role: 'primary', price: 4, feed: 'pricecharting' }]),
      ])
    ).toBeNull();
    expect(
      sourceOf([
        card('tst-1', [{ role: 'primary', price: 0.1, feed: 'tcgcsv' }]),
        card('tst-2', [{ role: 'primary', price: 4 }]),
      ])
    ).toBeNull();
  });

  it('only the slots of the scope decide: a reverse feed does not matter to the numbered checklist', () => {
    expect(
      sourceOf(
        [
          card('tst-1', [
            { role: 'primary', price: 0.1, feed: 'tcgcsv' },
            { role: 'reverse', price: 0.3, feed: 'pricecharting' },
          ]),
        ],
        NUMBERED_SCOPE
      )
    ).toBe('TCGplayer daily export');
  });
});

describe('a finish the catalog lists with no label', () => {
  it('is named as another finish, never as a reverse holo', () => {
    const cards = [
      {
        id: 'base1-44',
        name: 'Bulbasaur',
        number: '44',
        rarity: 'Common',
        images: { small: '', large: '' },
        finishes: [
          {
            slotId: 'base1-44::primary',
            role: 'primary',
            finish: 'unlimited',
            catalogKey: 'unlimited',
            label: 'Unlimited',
            price: 0.5,
            priceDate: null,
            priceSource: null,
          },
          {
            slotId: 'base1-44::x',
            role: 'finish',
            finish: null,
            catalogKey: null,
            label: null,
            price: 3,
            priceDate: null,
            priceSource: null,
          },
        ],
      },
    ] as unknown as SetTrackerCard[];
    const finishView = buildPokemonSlotViews(cards).views.find((v) => v.slot.role === 'finish')!;
    expect(finishView.tag).not.toBe('Reverse holo');
    expect(finishView.tag).toBe('Other finish');
  });
});

describe('a line that follows part of its basket', () => {
  it('names how many slots it follows, so its last point is not read as the set value', async () => {
    const partial: SetScopeHistory = {
      ...history(30),
      value: { ...basket(30), basketCount: 4, stableCount: 3, excludedLateStart: 1 },
    };
    vi.spyOn(setTrackerService, 'getScopeHistory').mockResolvedValue(partial);
    render(
      <ScopeHistory
        setId="tst"
        setName="Test Harbor"
        game="pokemon"
        summary={summarizeScope(SLOTS, [], MASTER_SCOPE)}
      />
    );
    expect((await screen.findByTestId('chart')).textContent).toContain(
      'Set value (master set, 3 of 4 slots)'
    );
  });
});

describe('price history across a change in holdings', () => {
  it('keeps the scope’s line and drops the old missing-slots line until the new basket answers', async () => {
    const before = deferred<SetScopeHistory>();
    const after = deferred<SetScopeHistory>();
    vi.spyOn(setTrackerService, 'getScopeHistory').mockImplementation(
      (_set, _range, _scope, basketSlotIds) =>
        basketSlotIds && basketSlotIds.length === 3 ? before.promise : after.promise
    );
    const withCompletion = (value: number, missing: number): SetScopeHistory => ({
      ...history(value),
      completion: { ...basket(missing), basketCount: 3, stableCount: 3 },
    });
    const one = summarizeScope(
      SLOTS,
      [{ cardId: 'tst-1', finish: 'normal', quantity: 1 }],
      MASTER_SCOPE
    );
    const two = summarizeScope(
      SLOTS,
      [
        { cardId: 'tst-1', finish: 'normal', quantity: 1 },
        { cardId: 'tst-2', finish: 'normal', quantity: 1 },
      ],
      MASTER_SCOPE
    );
    const view = render(<ScopeHistory setId="tst" setName="T" game="pokemon" summary={one} />);
    await act(async () => before.resolve(withCompletion(85, 75)));
    expect(screen.getByTestId('chart').textContent).toContain("Today's missing slots");

    view.rerender(<ScopeHistory setId="tst" setName="T" game="pokemon" summary={two} />);
    const chart = screen.getByTestId('chart').textContent ?? '';
    expect(chart).toContain('Set value (master set)');
    expect(chart).not.toContain("Today's missing slots");

    await act(async () => after.resolve(withCompletion(85, 55)));
    expect(screen.getByTestId('chart').textContent).toContain("Today's missing slots");
  });
});

describe('reproduction 4 in the chart: Evolving Skies, zero owned, full coverage', () => {
  const payload = frozenEvolvingSkiesPayload() as unknown as SetTrackerCard[];
  const slots = buildPokemonSlotViews(payload).views.map((v) => v.slot);
  const cases: [string, SetScope, number][] = [
    ['Numbered checklist', NUMBERED_SCOPE, FROZEN_EVOLVING_SKIES.primaryCents],
    ['Master set', MASTER_SCOPE, FROZEN_EVOLVING_SKIES.masterCents],
  ];

  it.each(cases)(
    '%s: one line, ending on the value and the cost to complete to the cent',
    async (label, scope, cents) => {
      const summary = summarizeScope(slots, [], scope);
      expect(summary.valueCents).toBe(cents);
      expect(summary.missingCostCents).toBe(cents);

      // Every slot priced on both days; today's archive price is today's figure.
      const inScope = summary.statuses.map((st) => st.slot);
      const observations: SlotObservation[] = inScope.flatMap((sl) => [
        { slotId: sl.slotId, date: '2026-12-17', priceCents: sl.priceCents! + 1 },
        { slotId: sl.slotId, date: '2026-12-18', priceCents: sl.priceCents! },
      ]);
      const value = stableBasketHistory(inScope, observations);
      expect(value.stableCount).toBe(summary.required);
      expect(value.points.at(-1)).toEqual({ date: '2026-12-18', valueCents: cents });

      const spy = vi.spyOn(setTrackerService, 'getScopeHistory').mockResolvedValue({
        range: '90d',
        requiredCount: summary.required,
        value,
        completion: null,
      });
      render(
        <ScopeHistory setId="swsh7" setName="Evolving Skies" game="pokemon" summary={summary} />
      );
      const chart = await screen.findByTestId('chart');
      // Nothing owned: the missing basket is the whole scope, so no second line is asked for.
      expect(spy.mock.calls[0][3]).toBeNull();
      expect(chart.textContent).toBe(
        `Evolving Skies price history, ${label} | Set value (${label.toLowerCase()})`
      );
    }
  );
});

describe('a copy recorded under another spelling of its print', () => {
  const at = (cardId: string, role: ScopeSlot['role'], finish: string): ScopeSlot => ({
    slotId: `${cardId}::${finish}`,
    cardId,
    pocket: cardId,
    role,
    finish,
    rarity: 'Common',
    priceCents: 10,
  });
  const slots = [
    at('c1', 'primary', 'normal'),
    at('c1', 'finish', 'holofoil'),
    at('c1', 'reverse', 'reverseholofoil'),
    at('c2', 'primary', 'unlimitedholofoil'),
    at('c2', 'finish', '1steditionholofoil'),
  ];
  const fold = (cardId: string, finish: string | null) =>
    foldLotFinishes([{ cardId, finish, quantity: 1 }], slots)[0].finish;

  it('lands on the slot that names the same print', () => {
    expect(fold('c1', 'unlimitedHolofoil')).toBe('holofoil');
    expect(fold('c1', 'Unlimited Reverse Holofoil')).toBe('reverseholofoil');
    expect(fold('c2', 'holofoil')).toBe('unlimitedholofoil');
    const owned = summarizeScope(
      slots,
      foldLotFinishes([{ cardId: 'c1', finish: 'unlimitedHolofoil', quantity: 1 }], slots),
      MASTER_SCOPE
    ).statuses.filter((st) => st.owned);
    expect(owned.map((st) => st.slot.slotId)).toEqual(['c1::holofoil']);
  });

  it('never moves a copy across editions, and leaves exact or unknown finishes alone', () => {
    expect(fold('c1', '1stEditionHolofoil')).toBe('1stEditionHolofoil');
    expect(fold('c2', '1stEditionHolofoil')).toBe('1stEditionHolofoil');
    expect(fold('c1', 'normal')).toBe('normal');
    expect(fold('c1', null)).toBeNull();
    expect(fold('c9', 'unlimitedHolofoil')).toBe('unlimitedHolofoil');
  });

  it('leaves the copy alone when two slots could be that print', () => {
    const twice = [at('c3', 'primary', 'normal'), at('c3', 'finish', 'unlimited')];
    expect(
      foldLotFinishes([{ cardId: 'c3', finish: 'unlimitednormal', quantity: 1 }], twice)[0].finish
    ).toBe('unlimitednormal');
  });
});
