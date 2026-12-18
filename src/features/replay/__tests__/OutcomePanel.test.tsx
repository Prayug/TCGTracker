import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { journal } from '@tcgtracker/shared';
import { OutcomePanel } from '../OutcomePanel';
import { revealPlan } from '../replayModel';

const realMatchMedia = window.matchMedia;

function setReducedMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const path: journal.PathPoint[] = Array.from({ length: 31 }, (_, i) => ({
  day: new Date(Date.UTC(2026, 9, 15 + i)).toISOString().slice(0, 10),
  cents: 108_178 - i * 50,
}));

const resolved: journal.ResolvedOutcome = {
  status: 'resolved',
  asOfDay: '2026-10-15',
  horizonDays: 30,
  maturesOn: '2026-11-17',
  labelPolicy: 'forecast-label/1',
  basis: 'raw:tcgcsv',
  exitDay: '2026-11-14',
  lagDays: 0,
  unchangedSinceEntry: false,
  path,
  result: {
    entryCents: 108_178,
    exitCents: 106_686,
    cashCostCents: 108_278,
    netProceedsCents: 92_420,
    feesCents: 14_266,
    grossResultCents: -1_492,
    netResultCents: -15_858,
    netReturnPpm: -146_456,
  },
  versusPassCents: -15_858,
  alternative: {
    rule: 'Same set, priced on the same days, between half and double this print on the date.',
    peer: {
      cardId: 'swsh7-218',
      seriesId: 'swsh7|218|rayquazavmax|holofoil',
      name: 'Rayquaza VMAX',
      number: '218',
      finish: 'holofoil',
      priceCents: 72_753,
      day: '2026-10-15',
    },
    status: 'resolved',
    result: null,
    versusCents: -6_546,
  },
  explanation: {
    expectedNetCents: 2_000,
    realizedNetCents: -15_858,
    gapCents: -17_858,
    contributions: [{ code: 'price_path', cents: -17_858 }],
    broken: {
      code: 'price_direction',
      label: 'The price fell where the middle of the range expected a rise.',
      contributionCents: -17_858,
    },
  },
};

describe('OutcomePanel', () => {
  beforeEach(() => setReducedMotion(false));
  afterEach(() => {
    vi.useRealTimers();
    window.matchMedia = realMatchMedia;
  });

  it('keeps the outcome hidden until the reader asks', () => {
    const reveal = vi.fn(async () => resolved as journal.OutcomeView);
    render(<OutcomePanel maturesOn="2026-11-17" mature reveal={reveal} resetKey="a" />);
    expect(reveal).not.toHaveBeenCalled();
    expect(screen.queryByText(/Net result/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reveal what happened' })).toBeEnabled();
  });

  it('says when an immature outcome matures and shows no number', async () => {
    const reveal = vi.fn(
      async (): Promise<journal.OutcomeView> => ({
        status: 'immature',
        maturesOn: '2027-01-17',
        daysUntilMature: 30,
      })
    );
    render(<OutcomePanel maturesOn="2027-01-17" mature={false} reveal={reveal} resetKey="a" />);
    expect(screen.getByText(/not finished yet: this outcome matures on Sunday, January 17, 2027/));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reveal what happened' }));
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Not finished yet. This outcome matures on Sunday, January 17, 2027, in 30 days.'
    );
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it('walks the path in, then shows the result after costs, both comparisons and what broke', async () => {
    vi.useFakeTimers();
    const reveal = vi.fn(async () => resolved as journal.OutcomeView);
    const { unmount } = render(
      <OutcomePanel maturesOn="2026-11-17" mature reveal={reveal} resetKey="a" />
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reveal what happened' }));
    });
    expect(reveal).toHaveBeenCalledTimes(1);
    // Mid-walk: the path is arriving and the result waits for it.
    expect(screen.queryByTestId('replay-result')).toBeNull();
    const plan = revealPlan(path.length);
    act(() => {
      vi.advanceTimersByTime(plan.stepMs * plan.counts.length);
    });
    const result = screen.getByTestId('replay-result');
    expect(result).toHaveTextContent('Net result-$158.58 (-14.6%)');
    expect(result).toHaveTextContent('Passing (keeping the cash)-$158.58 worse');
    expect(result).toHaveTextContent('Rayquaza VMAX #218-$65.46 worse');
    expect(result).toHaveTextContent('Price went the other way');
    expect(result).toHaveTextContent('Where the price ended-$178.58');
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the whole result at once under reduced motion', async () => {
    setReducedMotion(true);
    const reveal = vi.fn(async () => resolved as journal.OutcomeView);
    render(<OutcomePanel maturesOn="2026-11-17" mature reveal={reveal} resetKey="a" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reveal what happened' }));
    });
    expect(screen.getByTestId('replay-result')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show it all now' })).toBeNull();
  });

  it('hides the outcome again when the day changes', async () => {
    setReducedMotion(true);
    const reveal = vi.fn(async () => resolved as journal.OutcomeView);
    const { rerender } = render(
      <OutcomePanel maturesOn="2026-11-17" mature reveal={reveal} resetKey="a" />
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reveal what happened' }));
    });
    expect(screen.getByTestId('replay-result')).toBeInTheDocument();
    rerender(<OutcomePanel maturesOn="2026-11-18" mature reveal={reveal} resetKey="b" />);
    expect(screen.queryByTestId('replay-result')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reveal what happened' })).toBeInTheDocument();
  });
});
