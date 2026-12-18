import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PokemonCard } from '../../../../types/pokemon';
import type { OnePieceCard } from '../../../../types/onepiece';
import { GameProvider } from '../../../../contexts/GameContext';

// Frozen, invented catalogue: no real print carries these ids or prices.
const DAY = 86_400_000;
const daily = (start: string, prices: number[], source = 'tcgcsv') =>
  prices.map((price, i) => ({
    date: new Date(Date.parse(`${start}T12:00:00Z`) + i * DAY).toISOString().slice(0, 10),
    price,
    source,
  }));

const pokemon = (over: Partial<PokemonCard> & { id: string; name: string }): PokemonCard => ({
  number: '12',
  rarity: 'Rare Holo',
  images: { small: '', large: '' },
  set: { id: 'tst1', name: 'Test Harbour', releaseDate: '2021/05/01', total: 100 },
  ...over,
});

const cards: Record<string, PokemonCard> = {
  'tst1-12': pokemon({
    id: 'tst1-12',
    name: 'Lantern Whale',
    preferredVariant: 'holofoil',
    marketPrice: 100,
    tcgplayer: {
      productId: '900001',
      prices: { holofoil: { market: 100, low: 88, mid: 104, high: 900 } },
    },
  }),
  'tst1-13': pokemon({ id: 'tst1-13', name: 'Lantern Whale', number: '13', marketPrice: 7.5 }),
  'tst1-40': pokemon({ id: 'tst1-40', name: 'Quiet Moth', number: '40' }),
  'tst1-41': pokemon({
    id: 'tst1-41',
    name: 'Still Pond Heron',
    number: '41',
    marketPrice: 9,
    tcgplayer: { prices: { normal: { market: 9 } } },
  }),
};

type FeedRow = { date: string; price: number; source?: string; carriedForward?: boolean };
const histories: Record<string, FeedRow[]> = {
  'tst1-12': daily('2026-11-20', [90, 92, 92, 95, 100]),
  'tst1-41': daily('2026-11-20', [9, 9, 9, 9]),
  // Observed for three days, then the feed repeated the last price under three new dates.
  'tst1-13': [
    ...daily('2026-11-16', [7, 7.25, 7.5]),
    ...daily('2026-11-19', [7.5, 7.5, 7.5]).map((row) => ({ ...row, carriedForward: true })),
  ],
};

const opPrints: OnePieceCard[] = [
  {
    id: 'TS-01::TS01-007_p1::Captain Brine (007) (Alternate Art)',
    name: 'Captain Brine (007) (Alternate Art)',
    images: { small: '', large: '' },
    set: { id: 'TS-01', name: 'Tidal Start' },
    number: 'TS01-007',
    rarity: 'SR',
    marketPrice: 60,
    cardImageId: 'TS01-007_p1',
  },
  {
    id: 'TS-01::TS01-007::Captain Brine (007)',
    name: 'Captain Brine (007)',
    images: { small: '', large: '' },
    set: { id: 'TS-01', name: 'Tidal Start' },
    number: 'TS01-007',
    rarity: 'SR',
    marketPrice: 3,
    cardImageId: 'TS01-007',
  },
];

type MoverFixture = { gainers: unknown[]; losers: unknown[]; date?: string; market?: unknown };
const movers: {
  /** Keyed `${game}:${days}`. Anything absent answers with an empty list. */
  byQuery: Record<string, MoverFixture>;
  /** When set, every movers request fails with this status. */
  status: number | null;
  asked: string[];
} = { byQuery: {}, status: null, asked: [] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// The only network the pages may touch: the history and movers endpoints, answered from fixtures.
const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/prices/history') {
    return json({ priceHistory: histories[url.searchParams.get('cardId') ?? ''] ?? [] });
  }
  if (url.pathname === '/api/prices/top-movers') {
    const key = `${url.searchParams.get('game')}:${url.searchParams.get('days')}`;
    movers.asked.push(key);
    if (movers.status) return json({ error: 'unavailable' }, movers.status);
    return json({
      date: '2026-12-01',
      days: Number(url.searchParams.get('days')),
      gainers: [],
      losers: [],
      ...movers.byQuery[key],
    });
  }
  throw new Error(`unexpected request: ${url.pathname}`);
});

vi.mock('../../../../services/pokemonApi', () => ({
  pokemonApi: {
    getCardById: vi.fn(async (id: string) => cards[id] ?? null),
    searchCards: vi.fn(async (query: string) =>
      Object.values(cards).filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
    ),
    extractCardPrice: () => 0,
  },
}));

vi.mock('../../../../services/onepieceApi', () => ({
  onePieceApi: {
    getCardById: vi.fn(async () => null),
    searchCards: vi.fn(async (query: string) =>
      opPrints.filter(
        (c) =>
          c.number === query.toUpperCase() || c.name.toLowerCase().includes(query.toLowerCase())
      )
    ),
    getPriceHistory: vi.fn(async () => daily('2026-10-01', [55, 58, 60], 'optcg')),
    extractCardPrice: (c: OnePieceCard) => c.marketPrice ?? 0,
  },
}));

vi.mock('../../../../services/priceHistoryApi', () => ({
  PriceHistoryApi: {
    // One row per day already; the real formatter's per-day source choice is not under test here.
    formatPriceHistory: (rows: FeedRow[]) =>
      rows.map(({ date, price, source }) => ({ date, price, source })),
  },
}));

vi.mock('../../../../services/gradedPricesApi', () => ({
  fetchGradedPrices: vi.fn(async (p: { cardId: string }) =>
    p.cardId === 'tst1-12'
      ? {
          cardId: p.cardId,
          cardName: 'Lantern Whale',
          setName: 'Test Harbour',
          fetchedAt: '2026-11-30T00:00:00Z',
          cached: true,
          prices: [
            { grader: 'ungraded', grade: 'ungraded', price: 64, soldListings: 12 },
            { grader: 'psa', grade: '10', price: 310, soldListings: 4 },
          ],
        }
      : null
  ),
}));

import { clearMoversCacheForTests } from '../../../../services/moversApi';
import Card from '../Card';
import Home from '../Home';

/** Text of a whole element, for captions set as several inline parts. */
const withText = (text: string) => (_: string, el: Element | null) =>
  el?.tagName === 'P' && el.textContent === text;

function CardAt() {
  const { id } = useParams();
  return <Card cardId={id} />;
}

function renderCard(path: string) {
  return render(
    <GameProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/dev/compose/a/card/:id" element={<CardAt />} />
          <Route path="/dev/compose/a/home" element={<p>home</p>} />
        </Routes>
      </MemoryRouter>
    </GameProvider>
  );
}

function renderHome() {
  return render(
    <GameProvider>
      <MemoryRouter initialEntries={['/dev/compose/a/home']}>
        <Routes>
          <Route path="/dev/compose/a/home" element={<Home />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </GameProvider>
  );
}

// Each screen settles through several awaited requests; allow for a busy machine.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 40_000 });

beforeEach(() => {
  // The pages read the clock once; pin it the day after the fixtures' last observation.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 25, 10, 0, 0) });
  window.localStorage.clear();
  clearMoversCacheForTests();
  movers.byQuery = {};
  movers.status = null;
  movers.asked = [];
  fetchStub.mockClear();
  vi.stubGlobal('fetch', fetchStub);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Card research plate', () => {
  it('shows the print, its quote and a receipt that opens to its sources', async () => {
    renderCard('/dev/compose/a/card/tst1-12');
    expect(await screen.findByRole('heading', { level: 1, name: 'Lantern Whale' })).toBeVisible();
    // Latest dated observation wins over the undated listing figure.
    await waitFor(() =>
      expect(screen.getAllByText('Holofoil · NM · Nov 24').length).toBeGreaterThan(0)
    );
    expect(
      screen.getByText(withText('Test Harbour · No. 12 · Holofoil · English, 2021'))
    ).toBeVisible();

    const opener = screen.getByRole('button', { name: /Where this price comes from/ });
    expect(opener).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(opener);
    expect(opener).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Left out')).toBeVisible();
    expect(screen.getByText(/Highest listing/).closest('li')).toHaveTextContent(
      'Highest listing $900.00: an asking price, not a sale'
    );
    expect(screen.getByText('Coverage').nextElementSibling).toHaveTextContent(
      '5 observations across 5 days. TCGplayer daily file 5.'
    );
    // The any-condition guide is reconciled with the quote, not blended into it.
    await waitFor(() =>
      expect(screen.getByText('Against the other guide').nextElementSibling).toHaveTextContent(
        '$64.00, $36.00 below this quote'
      )
    );
    expect(screen.getByRole('slider', { name: /Observed price of Lantern Whale/ })).toBeVisible();
    // Other prints of the same name become a thumbnail switcher.
    const prints = await screen.findByText('2 prints of Lantern Whale');
    const list = prints.nextElementSibling as HTMLElement;
    expect(within(list).getAllByRole('link')).toHaveLength(2);
    expect(within(list).getByRole('link', { current: 'page' })).toHaveAttribute(
      'href',
      '/dev/compose/a/card/tst1-12'
    );
  });

  it('answers the seller question from the address, in cents', async () => {
    renderCard('/dev/compose/a/card/tst1-12?ask=85&ship=4.99&paid=70');
    expect(
      await screen.findByText(
        'Good for a Near Mint copy: $89.99 all in is $10.01 (10.0%) under the estimate.'
      )
    ).toBeVisible();
    expect(screen.getByText('$85.00 + $4.99 shipping = $89.99 all in')).toBeVisible();
    expect(screen.getByRole('button', { name: 'You paid: $70.00' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Seller, all in: $89.99' })).toBeVisible();

    fireEvent.change(screen.getByLabelText('Condition of this copy'), { target: { value: 'LP' } });
    expect(await screen.findByText(/^No call: \$89\.99 all in is \$10\.01/)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByText(/Ungraded copies in any condition have sold for \$64\.00/)
      ).toBeVisible()
    );
  });

  it('says a missing price is unknown and never prints a zero', async () => {
    const { container } = renderCard('/dev/compose/a/card/tst1-40?ask=40');
    expect(await screen.findByRole('heading', { level: 1, name: 'Quiet Moth' })).toBeVisible();
    await waitFor(() => expect(screen.getAllByText('Price unknown').length).toBeGreaterThan(0));
    expect(
      screen.getByText(
        'No market price is on file for this print, so $40.00 all in cannot be judged here.'
      )
    ).toBeVisible();
    expect(screen.getByText(/No dated observations are on file/)).toBeVisible();
    expect(container.textContent).not.toMatch(/\$0(\.00)?(?!\d)/);
  });

  it('describes a flat record as observed and collapses the range to one value', async () => {
    renderCard('/dev/compose/a/card/tst1-41');
    expect(
      await screen.findByText(/The price did not move: \$9\.00 on each of 4 observations/)
    ).toBeVisible();
    expect(
      screen.getByText(/is the only value on file, unchanged across 4 observations/)
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /Observed low/ })).toBeNull();

    // A second figure opens the scale again.
    fireEvent.change(screen.getByLabelText('You paid'), { target: { value: '12' } });
    expect(await screen.findByRole('button', { name: 'You paid: $12.00' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Current estimate: $9.00' })).toBeVisible();
  });

  it('sets carried-forward rows aside: they are not observations', async () => {
    renderCard('/dev/compose/a/card/tst1-13');
    // The quote is dated by the last day a feed actually observed, not the last row.
    await waitFor(() =>
      expect(screen.getAllByText('Normal · NM · Nov 18').length).toBeGreaterThan(0)
    );
    fireEvent.click(screen.getByRole('button', { name: /Where this price comes from/ }));
    expect(screen.getByText('Coverage').nextElementSibling).toHaveTextContent(
      '3 observations across 3 days. TCGplayer daily file 3.'
    );
    expect(screen.getByText(/3 carried-forward rows/).closest('li')).toHaveTextContent(
      '3 carried-forward rows: a feed repeating an earlier day’s price under a new date, not a new observation; 3 days had nothing else and count as unobserved'
    );
    // The open print's thumbnail repeats the page's quote, not a second figure.
    const prints = await screen.findByText('2 prints of Lantern Whale');
    const open = within(prints.nextElementSibling as HTMLElement).getByRole('link', {
      current: 'page',
    });
    expect(open).toHaveTextContent('$7.50');
  });

  it('stands a lettered plate in for art that is not on file', async () => {
    renderCard('/dev/compose/a/card/tst1-12?art=missing');
    const plate = await screen.findByRole('img', {
      name: 'Lantern Whale, number 12: artwork not on file',
    });
    expect(plate).toHaveTextContent('TST1');
    expect(plate).toHaveTextContent('No. 12');
    expect(plate).toHaveTextContent('Lantern Whale');
  });

  it('loads a One Piece print by number and lists the prints that share it', async () => {
    renderCard(
      `/dev/compose/a/card/${encodeURIComponent('TS-01::TS01-007_p1::Captain Brine (007) (Alternate Art)')}`
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Captain Brine' })).toBeVisible();
    expect(
      screen.getByText(withText('Tidal Start · TS01-007 · Alternate Art · Rarity SR'))
    ).toBeVisible();
    expect(await screen.findByText('2 prints share TS01-007')).toBeVisible();
    await waitFor(() =>
      expect(screen.getAllByText(/Alternate Art · stale, last Oct 3/).length).toBeGreaterThan(0)
    );
  });

  it('says so when no print matches', async () => {
    renderCard('/dev/compose/a/card/tst9-999');
    expect(await screen.findByText('No print matches this address')).toBeVisible();
  });
});

describe('Home plate', () => {
  it('leads with one question, one search line and Scan, and features a print', async () => {
    renderHome();
    expect(
      screen.getByRole('heading', { level: 1, name: 'What is the card in your hand worth?' })
    ).toBeVisible();
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Scan' })).toHaveAttribute('href', '/scanner');
    // None of the shelf ids exist in this invented catalogue: the plate says so instead of inventing one.
    expect(
      await screen.findByText(/This print could not be loaded from the catalog/)
    ).toBeVisible();
    expect(
      await screen.findByText(/No Pokémon moves over \$2 were recorded in the latest snapshot/)
    ).toBeVisible();
  });

  it('sets a chosen search result on the plate and keeps it across a reload', async () => {
    const first = renderHome();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'whale' } });
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(2);
    fireEvent.click(within(options[0]).getByRole('button'));

    const plate = screen.getByRole('region', { name: 'Featured print' });
    expect(await within(plate).findByRole('heading', { name: 'Lantern Whale' })).toBeVisible();
    expect(within(plate).getByText(/You chose this print from search/)).toBeVisible();
    await waitFor(() =>
      expect(within(plate).getByText(/Observed \$90\.00 to \$100\.00/)).toBeVisible()
    );
    expect(within(plate).getByRole('link', { name: /Open research/ })).toHaveAttribute(
      'href',
      '/dev/compose/a/card/tst1-12'
    );
    expect(screen.getByRole('combobox')).toHaveValue('');

    first.unmount();
    renderHome();
    const again = screen.getByRole('region', { name: 'Featured print' });
    expect(await within(again).findByRole('heading', { name: 'Lantern Whale' })).toBeVisible();
  });

  const whaleMove = {
    productName: 'Lantern Whale',
    currentPrice: 100,
    previousPrice: 80,
    changePercent: 25,
    imageSmall: 'https://images.example.invalid/whale.png',
    imageLarge: null,
    cardId: 'tst1-12',
    setId: 'tst1',
    setName: 'Test Harbour',
    cardNumber: '12',
    rarity: null,
    tcgplayerProductId: null,
    tcgplayerPrices: null,
    productId: 1,
    subTypeName: 'holofoil',
  };

  it('prints the month when the week has no moves, and says which it is', async () => {
    movers.byQuery['pokemon:30'] = {
      gainers: [whaleMove],
      losers: [],
      market: {
        // The server compared 29 days, not the 30 asked for, on a snapshot 24 days old.
        window: { requestedDays: 30, baselineDate: '2026-11-02', elapsedDays: 29 },
        freshness: { state: 'stale', asOfDate: '2026-12-01', ageDays: 24 },
      },
    };
    renderHome();
    expect(await screen.findByText('The largest move in dollars')).toBeVisible();
    const basis = screen.getByText(/cards over \$2, 29 days/);
    expect(basis).toHaveTextContent(
      'Raw Near Mint price, cards over $2, 29 days from Nov 2 to Dec 1, 2026. Nothing moved in the 7-day window. The latest market snapshot is 24 days old.'
    );
    expect(screen.getByText('over 29 days')).toBeVisible();
    // The lead is the only riser, so the list says there are no others rather than "none".
    expect(screen.getByText('No other risers over $2 in 29 days.')).toBeVisible();
    expect(screen.getByText('No fallers over $2 in 29 days.')).toBeVisible();
  });

  it('asks for the chosen game’s movers and never shows the other game’s', async () => {
    movers.byQuery['pokemon:7'] = { gainers: [whaleMove], losers: [] };
    movers.byQuery['onepiece:7'] = {
      gainers: [],
      losers: [
        {
          ...whaleMove,
          productName: 'Captain Brine (007) (Alternate Art)',
          currentPrice: 60,
          previousPrice: 75,
          changePercent: -20,
          cardId: 'TS-01::TS01-007_p1::Captain Brine (007) (Alternate Art)',
          setName: 'Tidal Start',
          cardNumber: 'TS01-007',
          subTypeName: null,
        },
      ],
    };
    window.localStorage.setItem('tcgtracker_game', 'onepiece');
    renderHome();
    expect(screen.getByPlaceholderText('Name or number, e.g. OP05-119')).toBeVisible();
    expect(
      await screen.findByRole('heading', { name: 'Captain Brine (007) (Alternate Art)' })
    ).toBeVisible();
    expect(screen.getByText('$75.00')).toBeVisible();
    expect(screen.queryByText('Lantern Whale')).toBeNull();
    expect(movers.asked.every((key) => key.startsWith('onepiece:'))).toBe(true);
  });

  it('keeps the plate and search working when the market pages fail', async () => {
    movers.status = 503;
    renderHome();
    expect(
      await screen.findByText(
        /The price service could not be reached, so there is no market spread/
      )
    ).toBeVisible();
    expect(screen.getByRole('combobox')).toBeEnabled();
    movers.status = null;
    movers.byQuery['pokemon:7'] = { gainers: [whaleMove], losers: [] };
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('The largest move in dollars')).toBeVisible();
  });
});
