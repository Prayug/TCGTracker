import { StrictMode } from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SetDetail } from '../components/SetDetail';
import { GameProvider } from '../../../contexts/GameContext';
import { cacheService } from '../../../services/cacheService';

// Art, charts and dialogs have their own tests; here only the page's requests matter.
vi.mock('../../../components/collectible/HolographicCard', () => ({
  HolographicCard: () => null,
}));
vi.mock('../../../components/exchange/CardArt', () => ({
  CardArt: ({ card }: { card: { name: string } }) => <span>{card.name}</span>,
}));
vi.mock('../../../components/exchange/StepPriceChart', () => ({
  StepPriceChart: ({ title }: { title: string }) => <div data-testid="chart">{title}</div>,
}));
vi.mock('../../vault/components/AddToVaultModal', () => ({ AddToVaultModal: () => null }));
vi.mock('../../../components/common/Toast', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ user: null, openAuthModal: vi.fn() }),
}));

const SET = {
  id: 'tst',
  name: 'Test Harbor',
  series: 'Fixtures',
  printedTotal: 2,
  total: 2,
  releaseDate: '2026/01/01',
  images: { symbol: '', logo: '' },
};

const card = (n: number, name: string, price: number) => ({
  id: `tst-${n}`,
  name,
  number: String(n),
  rarity: 'Common',
  images: { small: '', large: '' },
  set: { id: SET.id, name: SET.name, releaseDate: SET.releaseDate, total: SET.total },
  marketPrice: price,
  finishes: [
    {
      slotId: `tst-${n}::primary`,
      role: 'primary',
      finish: 'normal',
      catalogKey: 'normal',
      label: null,
      price,
      priceDate: '2026-12-18',
      priceSource: 'market_sync',
    },
  ],
});

const HISTORY = {
  range: '90d',
  requiredCount: 2,
  value: {
    points: [],
    basketCount: 2,
    stableCount: 0,
    observedCount: 0,
    excludedNoHistory: 2,
    excludedLateStart: 0,
    slotCoveragePct: 0,
    valueCoveragePct: null,
    meetsCoverageRule: false,
    startDate: null,
  },
  completion: null,
};

const reply = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, statusText: '', json: async () => body }) as Response;

beforeEach(() => {
  localStorage.clear();
  cacheService.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// Development builds run every mount effect twice under StrictMode. At the seed's as-of date
// each of these requests holds the single-threaded API for 5 to 9 seconds, so a second copy
// doubled the page's wait and the wait of everything else on that API.
it('under StrictMode the page still asks for its set and its price history once each', async () => {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, '');
      asked.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/api/cards/sets/tst/cards') {
        return reply({ set: SET, data: [card(1, 'Gull', 0.1), card(2, 'Buoy', 0.2)] });
      }
      if (path === '/api/cards/sets/tst/scope-history') return reply(HISTORY);
      return reply({ error: 'not found' }, 404);
    })
  );

  render(
    <StrictMode>
      <MemoryRouter initialEntries={['/sets/tst']}>
        <GameProvider>
          <SetDetail setId="tst" onBack={() => {}} />
        </GameProvider>
      </MemoryRouter>
    </StrictMode>
  );

  await screen.findByRole('heading', { name: 'Checklist' });
  await screen.findByTestId('history-notes');
  expect(asked).toEqual([
    'GET /api/cards/sets/tst/cards',
    'POST /api/cards/sets/tst/scope-history',
  ]);
});
