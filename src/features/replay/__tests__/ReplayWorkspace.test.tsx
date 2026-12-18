import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { journal } from '@tcgtracker/shared';
import type { FrozenRecordResponse, ReplayQuery } from '../../../services/replayApi';

/**
 * Identity rules for the replay workspace: switching finish or card never
 * shows the last print's view, record or outcome under the new one, not even
 * dimmed while the next one loads.
 */

const fetchAsOf = vi.fn<(query: ReplayQuery) => Promise<journal.ReplayResponse>>();
const fetchFrozenRecord = vi.fn<(id: string) => Promise<FrozenRecordResponse>>();
const revealOutcomeForDay = vi.fn<(query: ReplayQuery) => Promise<journal.OutcomeView>>();
const revealOutcomeForRecord = vi.fn<(id: string) => Promise<journal.OutcomeView>>();

vi.mock('../../../services/replayApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/replayApi')>();
  return {
    ...actual,
    fetchAsOf: (query: ReplayQuery) => fetchAsOf(query),
    fetchFrozenRecord: (id: string) => fetchFrozenRecord(id),
    revealOutcomeForDay: (query: ReplayQuery) => revealOutcomeForDay(query),
    revealOutcomeForRecord: (id: string) => revealOutcomeForRecord(id),
  };
});
vi.mock('../../journal/RecordDecision', () => ({ RecordDecision: () => null }));
vi.mock('../AsOfPanel', () => ({
  AsOfPanel: ({ view, provenance }: { view: journal.AsOfView; provenance: { kind: string } }) => (
    <p data-testid={`panel-${provenance.kind}`}>
      {view.print.cardId}/{view.print.finish ?? 'none'} on {view.asOfDay}
    </p>
  ),
}));

const { ReplayWorkspace } = await import('../ReplayWorkspace');

const TODAY = '2026-12-18';
const HOLO: journal.PrintRef = { game: 'pokemon', cardId: 'swsh7-215', finish: 'holofoil' };
const REVERSE: journal.PrintRef = { ...HOLO, finish: 'reverseHolofoil' };

function response(print: journal.PrintRef, day: string): journal.ReplayResponse {
  return {
    reconstruction: {
      kind: 'reconstructed_experiment',
      computedAt: `${TODAY}T12:00:00.000Z`,
      view: { print, asOfDay: day, horizonDays: 30 } as unknown as journal.AsOfView,
    },
    madeAtTheTime: [],
    outcome: { status: 'hidden', maturesOn: '2026-12-01', mature: true },
  };
}

const pending = <T,>() => new Promise<T>(() => undefined);

function Harness({
  print,
  date = '2026-10-15',
  recordId = null,
}: {
  print: journal.PrintRef;
  date?: string;
  recordId?: string | null;
}) {
  return (
    <MemoryRouter>
      <ReplayWorkspace
        print={print}
        date={date}
        today={TODAY}
        horizonDays={30}
        recordId={recordId}
        onDateChange={() => undefined}
        onHorizonChange={() => undefined}
        onOpenRecord={() => undefined}
      />
    </MemoryRouter>
  );
}

describe('ReplayWorkspace identity', () => {
  beforeEach(() => {
    fetchAsOf.mockReset();
    fetchFrozenRecord.mockReset();
    revealOutcomeForDay.mockReset();
    revealOutcomeForRecord.mockReset();
  });

  it("does not show the last finish's view while the new finish loads", async () => {
    fetchAsOf.mockResolvedValueOnce(response(HOLO, '2026-10-15'));
    const view = render(<Harness print={HOLO} />);
    expect(await screen.findByText('swsh7-215/holofoil on 2026-10-15')).toBeInTheDocument();

    fetchAsOf.mockReturnValueOnce(pending());
    await act(async () => {
      view.rerender(<Harness print={REVERSE} />);
    });
    expect(screen.queryByText(/holofoil on/)).toBeNull();
    expect(screen.queryByText('What happened next')).toBeNull();
  });

  it('keeps the same print dimmed while another day loads, but not its outcome or records', async () => {
    fetchAsOf.mockResolvedValueOnce(response(HOLO, '2026-10-15'));
    const view = render(<Harness print={HOLO} />);
    expect(await screen.findByText('What happened next')).toBeInTheDocument();

    fetchAsOf.mockReturnValueOnce(pending());
    await act(async () => {
      view.rerender(<Harness print={HOLO} date="2026-10-01" />);
    });
    expect(screen.getByText('swsh7-215/holofoil on 2026-10-15')).toBeInTheDocument();
    expect(screen.queryByText('What happened next')).toBeNull();
    expect(screen.queryByText('Said at the time')).toBeNull();
  });

  it('hides a revealed outcome again when the finish changes', async () => {
    fetchAsOf.mockResolvedValueOnce(response(HOLO, '2026-10-15'));
    revealOutcomeForDay.mockResolvedValueOnce({
      status: 'immature',
      maturesOn: '2027-01-20',
      daysUntilMature: 33,
    });
    const view = render(<Harness print={HOLO} />);
    const reveal = await screen.findByText('Reveal what happened', { selector: 'button' });
    await act(async () => {
      fireEvent.click(reveal);
    });
    expect(screen.getByText(/Not finished yet/)).toBeInTheDocument();

    fetchAsOf.mockResolvedValueOnce(response(REVERSE, '2026-10-15'));
    await act(async () => {
      view.rerender(<Harness print={REVERSE} />);
    });
    expect(await screen.findByText('swsh7-215/reverseHolofoil on 2026-10-15')).toBeInTheDocument();
    expect(screen.queryByText(/Not finished yet/)).toBeNull();
    // Role queries over the scrubber's many day marks are slow in jsdom; text is enough here.
    expect(screen.getByText('Reveal what happened', { selector: 'button' })).toBeInTheDocument();
  });

  it('does not show or reveal a frozen record about another print', async () => {
    fetchAsOf.mockResolvedValue(response(HOLO, '2026-10-15'));
    fetchFrozenRecord.mockResolvedValueOnce({
      kind: 'made_at_the_time',
      record: {
        id: 'frz_other',
        sha256: 'x',
        createdAt: '2026-10-15T15:00:00.000Z',
        source: 'journal',
        print: { game: 'pokemon', cardId: 'swsh7-95', finish: 'holofoil' },
        asOfDay: '2026-10-15',
        payload: {} as journal.FrozenRecordPayload,
        payloadText: '{}',
      },
      integrity: { intact: true, dataRevisedSince: false },
    });
    revealOutcomeForDay.mockResolvedValueOnce({
      status: 'immature',
      maturesOn: '2027-01-20',
      daysUntilMature: 33,
    });
    render(<Harness print={HOLO} recordId="frz_other" />);
    const reveal = await screen.findByText('Reveal what happened', { selector: 'button' });
    await act(async () => {
      fireEvent.click(reveal);
    });
    expect(fetchFrozenRecord).toHaveBeenCalledWith('frz_other');
    expect(screen.queryByText(/What the app told you/)).toBeNull();
    expect(screen.queryByTestId('panel-recorded')).toBeNull();
    expect(revealOutcomeForRecord).not.toHaveBeenCalled();
    expect(revealOutcomeForDay).toHaveBeenCalledTimes(1);
  });
});
