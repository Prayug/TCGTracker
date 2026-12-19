import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MoneyFlowCohort } from '@tcgtracker/shared';
import type { MoneyFlowMember, MoneyFlowPayload } from '../../../../services/moneyFlowApi';
import { cardWishlistService } from '../../../../services/cardWishlistService';
import { vaultService } from '../../../../services/vaultService';
import { vaultClient } from '../../../vault/sync';
import { useMoneyFlow } from '../../hooks/useMoneyFlow';
import { MoneyFlowPage } from '../MoneyFlowPage';

vi.mock('../../hooks/useMoneyFlow', () => ({ useMoneyFlow: vi.fn() }));

const member = (
  cardId: string,
  name: string,
  previousCents: number,
  currentCents: number,
  era: 'vintage' | 'modern',
  finish: 'raw' | 'psa10',
  variant: string | null = null
): MoneyFlowMember => ({
  key: `${finish}:${cardId}${variant ? `|${variant}` : ''}`,
  cardId,
  name,
  setId: cardId.split('-')[0],
  setName: cardId.startsWith('base1') ? 'Base' : 'Evolving Skies',
  finish,
  variant,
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
  member('swsh7-215', 'Umbreon VMAX', 108035, 148200, 'modern', 'raw', 'Holofoil'),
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
        name: /Set a wishlist target for Umbreon VMAX, Holofoil · Raw, at \$1,080\.35/,
      })
    );
    const want = cardWishlistService.getItem('swsh7-215', 'pokemon');
    expect(want?.targetPrice).toBe(1080.35);
    expect(want?.targetCents).toBe(108035);
    // The want names the exact print the start price belongs to.
    expect(want?.finish).toBe('holofoil');
    expect(want?.origin?.kind).toBe('market');
    expect(within(risers).getAllByText('Target set').length).toBeGreaterThan(0);
  });

  it('never offers a PSA 10 start price as a target for a raw want', () => {
    renderAt('/money-flow?days=30');
    const risers = screen.getByRole('list', { name: 'Risers' });
    const zapdos = within(risers)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('Zapdos'));
    expect(zapdos).toBeDefined();
    expect(zapdos).toHaveTextContent('PSA 10');
    expect(within(zapdos as HTMLElement).queryByRole('button')).toBeNull();
  });

  it('keeps a target the print already has and says so, without touching other finishes', () => {
    cardWishlistService.add({ id: 'swsh7-215', name: 'Umbreon VMAX' } as never, {
      game: 'pokemon',
      finish: 'holofoil',
      targetCents: 90000,
    });
    cardWishlistService.add({ id: 'swsh7-215', name: 'Umbreon VMAX' } as never, {
      game: 'pokemon',
      finish: 'reverseHolofoil',
    });
    renderAt('/money-flow?days=30');
    const risers = screen.getByRole('list', { name: 'Risers' });
    fireEvent.click(
      within(risers).getByRole('button', { name: /Set a wishlist target for Umbreon VMAX/ })
    );
    const wants = cardWishlistService.getItems('pokemon').filter((w) => w.card.id === 'swsh7-215');
    expect(wants).toHaveLength(2);
    expect(wants.find((w) => w.finish === 'holofoil')?.targetCents).toBe(90000);
    expect(wants.find((w) => w.finish === 'reverseHolofoil')?.targetCents ?? null).toBeNull();
    expect(
      within(risers).getByRole('button', { name: /Already targeted at \$900\.00/ })
    ).toBeDisabled();
  });

  it('opens research on the row’s own finish', () => {
    renderAt('/money-flow?days=30');
    const risers = screen.getByRole('list', { name: 'Risers' });
    expect(
      within(risers).getByRole('link', { name: 'Research Umbreon VMAX, Holofoil · Raw' })
    ).toHaveAttribute('href', '/card/swsh7-215?finish=holofoil');
  });

  it('counts My cards by the exact print held, not every print of the card', () => {
    const lots = vi.spyOn(vaultClient, 'getLots').mockReturnValue([
      { cardId: 'swsh7-215', variant: 'holofoil', grade: null },
      { cardId: 'base1-4', variant: 'holofoil', grade: null },
      { cardId: 'base1-2', variant: null, grade: { company: 'PSA', grade: '10' } },
    ] as never);
    try {
      renderAt('/money-flow?days=30&scope=holdings');
      // Raw Umbreon and the PSA 10 Blastoise are held; a raw Charizard is not its PSA 10.
      expect(screen.getByRole('heading', { level: 1, name: '1 rose, 1 fell' })).toBeInTheDocument();
      const text = document.body.textContent ?? '';
      expect(text).toContain('Blastoise');
      expect(text).not.toContain('Charizard');
    } finally {
      lots.mockRestore();
    }
  });

  it('takes breadth and segment totals from the whole read when only its largest moves are listed', () => {
    serve({
      data: {
        ...PAYLOAD,
        membersTotal: 400,
        summary: {
          ...PAYLOAD.summary,
          risingCount: 190,
          fallingCount: 170,
          flatCount: 40,
          trackedCount: 400,
        },
        breadthBuckets: [],
        eraFinishes: [
          {
            ...PAYLOAD.eraFinishes[0],
            sampleSize: 150,
            netDollarMove: -4120.5,
            medianReturnPct: -2.5,
          },
          {
            ...PAYLOAD.eraFinishes[1],
            sampleSize: 250,
            netDollarMove: 812.25,
            medianReturnPct: 1.2,
          },
        ],
      },
    });
    renderAt('/money-flow?days=30');
    expect(
      screen.getByRole('heading', { level: 1, name: '190 rose, 170 fell' })
    ).toBeInTheDocument();
    const segments = screen.getByRole('heading', { name: 'Where prices moved' }).closest('section');
    const vintage = within(segments as HTMLElement).getByRole('button', {
      name: /Vintage · PSA 10/,
    });
    expect(vintage).toHaveTextContent('150 prints');
    expect(vintage).toHaveTextContent('−$4,121');
    expect(vintage).toHaveTextContent('median −2.5%');
    fireEvent.click(vintage);
    expect(
      within(segments as HTMLElement).getByText(
        /the largest moves of its 150; shares are of these listed prints/
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/5 of the 400 prints are listed here/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Risers · 3 listed of 190/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Fallers · 2 listed of 170/ })).toBeInTheDocument();
  });

  it('explains an empty collector scope instead of showing a flat market', () => {
    renderAt('/money-flow?days=30&scope=holdings');
    expect(screen.getByText('No prints in your collection are in this read')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('link', { name: 'See all tracked prints' })).toHaveAttribute(
      'href',
      '/money-flow?days=30'
    );
    expect(screen.getByRole('link', { name: 'Open your collection' })).toHaveAttribute(
      'href',
      '/vault'
    );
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

  it('does not call a collector view empty when the list holds only the largest moves', () => {
    serve({ data: { ...PAYLOAD, membersTotal: 400 } });
    renderAt('/money-flow?days=30&scope=wishlist');
    expect(
      screen.getByText('No prints on your wishlist are among the moves listed here')
    ).toBeInTheDocument();
    expect(screen.getByText(/covers 400 prints and lists its 5 largest moves/)).toBeInTheDocument();
    expect(screen.queryByText(/are in this read/)).toBeNull();
  });

  it('dates a PSA 10 row by the PSA 10 guide’s own start day, and names both spans', () => {
    const basis = (baselineDate: string, elapsedDays: number) => ({
      status: 'healthy',
      coverage: 'complete',
      window: { requestedDays: 30, baselineDate, elapsedDays },
      freshness: { state: 'current', asOfDate: '2026-12-18' },
      counts: { universe: 10, denominator: 5, excluded: {} },
      floor: { minPrice: 1 },
      snapshots: [],
    });
    serve({
      market: {
        status: 'healthy',
        bases: { raw: basis('2026-11-18', 30), psa10: basis('2026-11-20', 28) },
        dataVersion: 'v',
        computedAt: '2026-12-18T16:00:00.000Z',
        computeMs: 5,
        refresh: { inProgress: false, retryAfterMs: null },
      } as never,
    });
    renderAt('/money-flow?days=30');
    expect(
      screen.getByText(
        /5 tracked prints, Nov 18 to Dec 18 \(30 days\); PSA 10 Nov 20 to Dec 18 \(28 days\)/
      )
    ).toBeInTheDocument();
    // The largest dollar move is the PSA 10 Charizard fall: its start price is from Nov 20.
    expect(screen.getByText(/Largest dollar fall in this view/)).toBeInTheDocument();
    expect(screen.getByText(/\$14,750 on Nov 20/)).toBeInTheDocument();
    expect(screen.queryByText(/\$14,750 on Nov 18/)).toBeNull();
  });

  it('shows the saved copy with its date while the service is slow', () => {
    serve({
      data: null,
      loading: true,
      slow: true,
      saved: { data: PAYLOAD, market: null, savedAt: '2026-12-18T16:40:00.000Z' },
    });
    renderAt('/money-flow?days=30');
    // The saved moment is shown in the device's time zone, so the expected day is read there.
    const day = new Date('2026-12-18T16:40:00.000Z').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    expect(
      screen.getByText(new RegExp(`Showing the overview this device saved on ${day}`))
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '3 rose, 2 fell' })).toBeInTheDocument();
  });
});
