import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MoneyFlowCohort } from '@tcgtracker/shared';
import type { MoneyFlowMember, MoneyFlowPayload } from '../../../../services/moneyFlowApi';
import { cardWishlistService } from '../../../../services/cardWishlistService';
import { vaultService } from '../../../../services/vaultService';
import { useMoneyFlow } from '../../hooks/useMoneyFlow';
import { MoneyFlowPage } from '../MoneyFlowPage';

vi.mock('../../hooks/useMoneyFlow', () => ({ useMoneyFlow: vi.fn() }));

const member = (
  cardId: string,
  name: string,
  previousCents: number,
  currentCents: number,
  era: 'vintage' | 'modern',
  finish: 'raw' | 'psa10'
): MoneyFlowMember => ({
  key: `${finish}:${cardId}`,
  cardId,
  name,
  setId: cardId.split('-')[0],
  setName: cardId.startsWith('base1') ? 'Base' : 'Evolving Skies',
  finish,
  era,
  specials: [],
  previousCents,
  currentCents,
  moveCents: currentCents - previousCents,
  changePercent: Math.round(((currentCents - previousCents) / previousCents) * 10000) / 100,
});

const MEMBERS = [
  member('base1-4', 'Charizard', 1475000, 1166400, 'vintage', 'psa10'),
  member('base1-2', 'Blastoise', 198000, 169200, 'vintage', 'psa10'),
  member('base1-16', 'Zapdos', 40436, 42300, 'vintage', 'psa10'),
  member('swsh7-215', 'Umbreon VMAX', 108035, 148200, 'modern', 'raw'),
  member('swsh7-110', 'Rayquaza V', 3801, 5191, 'modern', 'raw'),
];

const cohort = (era: 'vintage' | 'modern', finish: 'raw' | 'psa10', label: string) =>
  ({
    id: `era_finish:${era}|${finish}`,
    kind: 'era_finish',
    key: `${era}|${finish}`,
    label,
    era,
    finish,
    exemplars: [],
  }) as unknown as MoneyFlowCohort;

const PAYLOAD = {
  days: 30,
  date: '2026-12-18',
  generatedAt: '2026-12-18T16:00:00.000Z',
  headline: {
    summary: '',
    intoLabels: [],
    outLabels: [],
    windowDays: 30,
    asOfDate: '2026-12-18',
    rawSampleSize: 2,
    slabSampleSize: 3,
    filteredOutCount: 0,
  },
  summary: {
    chasedSharePct: 0,
    cooledSharePct: 0,
    medianMovePct: null,
    risingCount: 3,
    fallingCount: 2,
    flatCount: 0,
    trackedCount: 5,
    strongestLabel: null,
    strongestMovePct: null,
    weakestLabel: null,
    weakestMovePct: null,
  },
  breadthBuckets: [],
  insights: [],
  eras: [],
  finishes: [],
  eraFinishes: [
    cohort('vintage', 'psa10', 'Vintage · PSA 10'),
    cohort('modern', 'raw', 'Modern · Raw'),
  ],
  specials: [],
  rotationInto: [],
  rotationOut: [],
  mostActive: [],
  topGainers: [],
  topLosers: [],
  members: MEMBERS,
  membersTotal: MEMBERS.length,
} as MoneyFlowPayload;

function serve(overrides: Partial<ReturnType<typeof useMoneyFlow>> = {}) {
  vi.mocked(useMoneyFlow).mockReturnValue({
    key: 'pokemon:30',
    data: PAYLOAD,
    market: null,
    loading: false,
    slow: false,
    saved: null,
    refreshing: false,
    computing: false,
    unsupported: false,
    failure: null,
    error: null,
    retry: () => undefined,
    ...overrides,
  });
}

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <MoneyFlowPage />
    </MemoryRouter>
  );

describe('MoneyFlowPage', () => {
  beforeEach(() => {
    localStorage.clear();
    serve();
  });

  it('leads with breadth and says it measures price changes, never trading volume', () => {
    renderAt('/money-flow?days=30');
    expect(screen.getByRole('heading', { level: 1, name: '3 rose, 2 fell' })).toBeInTheDocument();
    expect(screen.getByText(/measures price changes, not dollars traded/)).toBeInTheDocument();
    const text = document.body.textContent ?? '';
    const mentions = text.match(/[^.]*volume[^.]*/gi) ?? [];
    expect(mentions.length).toBeGreaterThan(0);
    for (const sentence of mentions) expect(sentence).toMatch(/not trading volume/);
  });

  it('opens a segment onto the exact prints behind it, with each one’s share', () => {
    renderAt('/money-flow?days=30');
    const segments = screen.getByRole('heading', { name: 'Where prices moved' }).closest('section');
    fireEvent.click(
      within(segments as HTMLElement).getByRole('button', { name: /Vintage · PSA 10/ })
    );
    const panel = within(segments as HTMLElement);
    expect(
      panel.getByText(
        (_, el) => el?.tagName === 'P' && /net −\$3,355 across 3 prints/.test(el.textContent ?? '')
      )
    ).toBeInTheDocument();
    expect(panel.getByText(/91% of the movement/)).toBeInTheDocument();
  });

  it('marks a high percent on a cheap card apart from a large dollar move', () => {
    renderAt('/money-flow?days=30');
    const risers = screen.getByRole('list', { name: 'Risers' });
    const rows = within(risers).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Umbreon VMAX');
    expect(rows[0]).toHaveTextContent('Large in dollars and percent');
    expect(rows[2]).toHaveTextContent('Rayquaza V');
    expect(rows[2]).toHaveTextContent('High percent, small dollars');
  });

  it('sets a wishlist target at the start-of-window price from a riser', () => {
    renderAt('/money-flow?days=30');
    const risers = screen.getByRole('list', { name: 'Risers' });
    fireEvent.click(
      within(risers).getByRole('button', {
        name: /Set a wishlist target for Umbreon VMAX at \$1,080\.35/,
      })
    );
    expect(cardWishlistService.getItem('swsh7-215', 'pokemon')?.targetPrice).toBe(1080.35);
    expect(within(risers).getAllByText('Target set').length).toBeGreaterThan(0);
  });

  it('explains an empty collector scope instead of showing a flat market', () => {
    renderAt('/money-flow?days=30&scope=holdings');
    expect(screen.getByText('No prints in your collection are in this read')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });

  it('reads the missing-cards scope as the unowned prints of started sets', () => {
    const vault = vi
      .spyOn(vaultService, 'getVaultCards')
      .mockReturnValue([{ card: { id: 'base1-4', set: { id: 'base1' } }, quantity: 1 }] as never);
    try {
      renderAt('/money-flow?days=30&scope=missing');
      expect(screen.getByRole('heading', { level: 1, name: '1 rose, 1 fell' })).toBeInTheDocument();
      expect(
        screen.getByText(/^2 prints missing from your sets, last 30 days/)
      ).toBeInTheDocument();
    } finally {
      vault.mockRestore();
    }
  });

  it('shows the saved copy with its date while the service is slow', () => {
    serve({
      data: null,
      loading: true,
      slow: true,
      saved: { data: PAYLOAD, market: null, savedAt: '2026-12-18T16:40:00.000Z' },
    });
    renderAt('/money-flow?days=30');
    expect(
      screen.getByText(/Showing the overview this device saved on Dec 18/)
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '3 rose, 2 fell' })).toBeInTheDocument();
  });
});
