import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { useCardResearch as UseCardResearch } from '../useCardResearch';

const setFinish = vi.fn();

const card = {
  id: 'base1-4',
  name: 'Charizard',
  number: '4',
  rarity: 'Rare Holo',
  language: 'en',
  set: { id: 'base1', name: 'Base', total: 102, releaseDate: '1999/01/09' },
  images: { small: '', large: '' },
};

const history = [
  { date: '2026-12-01', price: 470 },
  { date: '2026-12-08', price: 480 },
  { date: '2026-12-09', price: 480, carriedForward: true, observedDay: '2026-12-08' },
  { date: '2026-12-18', price: 486 },
];

let research: ReturnType<typeof UseCardResearch>;

function fixture(finish: string): ReturnType<typeof UseCardResearch> {
  return {
    card,
    cardLoading: false,
    cardMissing: false,
    history,
    historyLoading: false,
    graded: null,
    spreads: null,
    gradedLoading: false,
    gradedHistory: null,
    population: null,
    populationLoading: false,
    thesis: {
      cardId: 'base1-4',
      analyzedAt: '2026-12-18T00:00:00Z',
      currentPrice: 486,
      category: 'hold',
      categoryLabel: 'Hold',
      confidence: { tier: 'high', score: 80, reasons: [] },
      scores: { opportunity: 50, risk: 40, liquidity: 60 },
      fairValue: {
        low: 1876.17,
        mid: 1876.17,
        high: 1876.17,
        method: 'trimmed_mean_90d_with_percentile_band',
      },
      signals: [],
      fakeOpportunityFlags: [],
      dataLimitations: [],
      invalidation: [],
      predictionUsed: false,
      reasoning: { headline: 'Holding steady.', whyBuy: [], whyNot: [], disclaimer: 'Not advice.' },
    },
    thesisLoading: false,
    thesisError: null,
    serverQuote: null,
    quoteLoading: false,
    quoteAmbiguous: false,
    quoteCandidates: [],
    cardCandidates: [],
    researchKey: `base1-4|${finish}`,
    isOP: false,
    finishes: [
      { key: '1stEditionHolofoil', label: '1st Edition Holofoil', market: 6804, low: null },
      { key: 'unlimitedHolofoil', label: 'Unlimited Holofoil', market: 486, low: 430 },
    ],
    finish,
    setFinish,
    gradedRows: [],
    ungradedGuide: null,
  } as unknown as ReturnType<typeof UseCardResearch>;
}

vi.mock('../useCardResearch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../useCardResearch')>()),
  useCardResearch: () => research,
}));
vi.mock('../ResearchSheet', () => ({ ResearchSheet: () => <p>Contact sheet</p> }));
vi.mock('../ExtensionSlot', () => ({ ExtensionSlot: () => null }));
vi.mock('../GradingCalculator', () => ({ GradingCalculator: () => <p>Grading calculator</p> }));
vi.mock('../SlabPriceHistory', () => ({ SlabPriceHistory: () => null }));
vi.mock('../useVaultLots', () => ({ useVaultLots: () => [] }));
const vaultCards: unknown[] = [];
vi.mock('../../vault/components/AddToVaultModal', () => ({
  AddToVaultModal: (props: { card: unknown }) => {
    vaultCards.push(props.card);
    return null;
  },
}));
vi.mock('../../../contexts/GameContext', () => ({ useGame: () => ({ game: 'pokemon' }) }));
vi.mock('../../../components/common/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../services/vaultService', () => ({
  vaultService: { getVaultEntriesForCard: () => [] },
}));
vi.mock('../../../services/cardWishlistService', () => ({
  cardWishlistService: { isWishlisted: () => false, toggle: () => true },
}));
const alertTargets: unknown[] = [];
vi.mock('../../alerts/CardAlertControl', () => ({
  CardAlertControl: (props: { card: unknown; referenceCents?: number | null }) => {
    alertTargets.push(props);
    return <p>Alert form</p>;
  },
}));

import { CardResearchPage } from '../CardResearchPage';

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function renderPage(url = '/card/base1-4?finish=unlimitedHolofoil') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route
          path="/card/:id"
          element={
            <>
              <CardResearchPage />
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

describe('CardResearchPage', () => {
  beforeEach(() => {
    setFinish.mockClear();
    research = fixture('unlimitedHolofoil');
  });

  it('opens on the print, its price and the seller check, with sections in reading order', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Charizard' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'On this page' });
    const builtIn = [
      '#sheet',
      '#seller',
      '#history',
      '#grading',
      '#sales',
      '#research',
      '#details',
    ];
    const hrefs = [...nav.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
    // Registered extensions sit between the built-in sections; the built-ins keep their order.
    expect(hrefs.filter((h) => builtIn.includes(h))).toEqual(builtIn);
    for (const id of builtIn) expect(document.querySelector(id)).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Is the seller’s price good for this copy?' })
    ).toBeTruthy();
  });

  it('renders no internal method names, no identical-ended range and no unearned high confidence', () => {
    const { container } = renderPage();
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/);
    expect(text).not.toMatch(/\$1,876\.17\s*–\s*\$1,876\.17/);
    expect(text).not.toMatch(/High confidence/);
  });

  it('switching finish names it in the URL and asks the research hook for it', () => {
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: '1st Edition Holofoil' }));
    expect(setFinish).toHaveBeenCalledWith('1stEditionHolofoil');
    expect(screen.getByTestId('where').textContent).toBe('/card/base1-4?finish=1stEditionHolofoil');
  });

  it('a restated (carried-forward) day is not counted as an observation', () => {
    renderPage();
    // Three observed days: Dec 1, Dec 8 and Dec 18; the restated Dec 9 row is left out.
    expect(screen.getAllByText(/\b3 observations/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/\b4 observations/)).toHaveLength(0);
  });

  it('hands the vault form the same card object across re-renders, so a typed price survives', () => {
    renderPage();
    const first = vaultCards[vaultCards.length - 1];
    vaultCards.length = 0;
    // Any state change re-renders the page; the wishlist toggle is one.
    fireEvent.click(screen.getByRole('button', { name: 'Wishlist' }));
    expect(vaultCards.length).toBeGreaterThan(0);
    expect(vaultCards.every((c) => c === first)).toBe(true);
    expect((first as { preferredVariant?: string }).preferredVariant).toBe('unlimitedHolofoil');
  });

  it('a price alert is set on exactly the print on screen: this card, game and finish', () => {
    renderPage();
    const toggle = screen.getByRole('button', { name: 'Price alert' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Alert form')).toBeTruthy();
    expect(alertTargets[alertTargets.length - 1]).toEqual({
      card: { id: 'base1-4', name: 'Charizard', game: 'pokemon', finish: 'unlimitedHolofoil' },
      referenceCents: 48_600,
    });
  });

  it('the seller check sets raw against graded outcomes for a Near Mint copy at that price', () => {
    research = {
      ...fixture('unlimitedHolofoil'),
      gradedRows: [
        { grader: 'psa', grade: '10', price: 2_200, soldListings: 4 },
        { grader: 'psa', grade: '9', price: 900, soldListings: 7 },
        { grader: 'cgc', grade: '10', price: 1_500, soldListings: 1 },
      ],
    } as unknown as ReturnType<typeof UseCardResearch>;
    renderPage();
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '400' } });
    expect(
      screen.getByRole('heading', { name: 'Raw or graded, bought at this price' })
    ).toBeTruthy();
    expect(screen.getByText('Resell raw')).toBeTruthy();
    expect(screen.getByText('Grade it: PSA 10')).toBeTruthy();
    expect(screen.getByText('Grade it: PSA 9')).toBeTruthy();
    // One grader's ladder, so fees are never mixed across graders.
    expect(screen.queryByText(/Grade it: CGC/)).toBeNull();
    // A worn copy is not a candidate for the top grades: no graded outcomes on a withheld call.
    fireEvent.click(screen.getByLabelText('Lightly Played'));
    expect(
      screen.queryByRole('heading', { name: 'Raw or graded, bought at this price' })
    ).toBeNull();
  });

  it('Back returns to the previous in-app page in one step, even when it passed no route state', () => {
    // The browser router's index for this entry: one in-app page came before it.
    window.history.replaceState({ idx: 1 }, '');
    try {
      render(
        <MemoryRouter
          initialEntries={['/', '/card/base1-4?finish=unlimitedHolofoil']}
          initialIndex={1}
        >
          <Routes>
            <Route path="/" element={<p>Home page</p>} />
            <Route path="/browse" element={<p>Catalog page</p>} />
            <Route path="/card/:id" element={<CardResearchPage />} />
          </Routes>
        </MemoryRouter>
      );
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(screen.getByText('Home page')).toBeTruthy();
    } finally {
      window.history.replaceState(null, '');
    }
  });

  it('a page opened directly goes back to the catalog', () => {
    window.history.replaceState(null, '');
    render(
      <MemoryRouter initialEntries={['/card/base1-4?finish=unlimitedHolofoil']}>
        <Routes>
          <Route path="/browse" element={<p>Catalog page</p>} />
          <Route path="/card/:id" element={<CardResearchPage />} />
        </Routes>
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Catalog' }));
    expect(screen.getByText('Catalog page')).toBeTruthy();
  });

  it('a One Piece number shared by two printings asks which one, instead of "not found"', () => {
    research = {
      ...fixture('unlimitedHolofoil'),
      card: null,
      cardMissing: false,
      cardCandidates: [
        {
          catalogId: 'OP-05::OP05-119::Monkey.D.Luffy',
          cardImageId: 'OP05-119',
          cardSetId: 'OP05-119',
          cardName: 'Monkey.D.Luffy',
          setId: 'OP-05',
          setName: 'Awakening of the New Era',
        },
        {
          catalogId: 'PRB-01::OP05-119::Monkey.D.Luffy',
          cardImageId: 'OP05-119',
          cardSetId: 'OP05-119',
          cardName: 'Monkey.D.Luffy',
          setId: 'PRB-01',
          setName: 'Premium Booster',
        },
      ],
    } as unknown as ReturnType<typeof UseCardResearch>;
    renderPage('/card/OP05-119');
    expect(screen.queryByText(/couldn.t find this card/i)).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('OP05-119');
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs.filter((h) => h?.includes('OP05-119')).length).toBe(2);
  });

  it('keeps the regions other stories rely on', () => {
    renderPage();
    expect(screen.getByRole('region', { name: 'Collectible identity' })).toBeTruthy();
    const market = screen.getByRole('region', { name: 'Market and actions' });
    expect(market.textContent).toMatch(/TCGplayer market · Unlimited Holofoil/);
    expect(screen.getAllByRole('button', { name: 'Add to collection' }).length).toBeGreaterThan(0);
  });
});
