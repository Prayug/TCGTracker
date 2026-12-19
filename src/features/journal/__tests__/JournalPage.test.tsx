import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { journal } from '@tcgtracker/shared';
import type { JournalList } from '../../../services/journalApi';

const auth = { isAuthenticated: true, isLoading: false, openAuthModal: vi.fn() };
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => auth }));

const listJournal =
  vi.fn<(options: { sort: journal.JournalSort; scores: boolean }) => Promise<JournalList>>();
vi.mock('../../../services/journalApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/journalApi')>();
  return {
    ...actual,
    listJournal: (options: { sort: journal.JournalSort; scores: boolean }) => listJournal(options),
    deleteJournalEntry: vi.fn(async () => undefined),
    fetchEntryReceipt: vi.fn(),
  };
});

const { JournalPage } = await import('../JournalPage');

const base: journal.JournalEntry = {
  id: 7,
  createdAt: '2026-10-15T15:00:00.000Z',
  action: 'bought',
  print: { game: 'pokemon', cardId: 'swsh7-215', finish: 'holofoil' },
  reason: 'Under the last three sales',
  targetCents: 130_000,
  paidCents: 108_000,
  horizonDays: 30,
  frozenRecordId: 'fr_abc',
  decidedOn: '2026-10-15',
};

const scoredEntry: journal.ScoredJournalEntry = {
  ...base,
  outcome: {
    status: 'resolved',
    asOfDay: '2026-10-15',
    horizonDays: 30,
    maturesOn: '2026-11-17',
    labelPolicy: 'forecast-label/1',
    basis: 'raw:tcgcsv',
    exitDay: '2026-11-14',
    lagDays: 0,
    unchangedSinceEntry: false,
    path: [],
    result: {
      entryCents: 108_000,
      exitCents: 106_686,
      cashCostCents: 108_100,
      netProceedsCents: 92_420,
      feesCents: 14_266,
      grossResultCents: -1_314,
      netResultCents: -15_680,
      netReturnPpm: -145_050,
    },
    versusPassCents: -15_680,
    alternative: { rule: 'r', peer: null, status: 'none', result: null, versusCents: null },
    explanation: {
      expectedNetCents: null,
      realizedNetCents: -15_680,
      gapCents: null,
      contributions: [],
      broken: { code: 'price_direction', label: 'x', contributionCents: 0 },
    },
  },
  // The app said pass and was right; I bought anyway and lost.
  advice: {
    state: 'scored',
    stance: 'pass',
    verdict: 'right',
    errorCents: 0,
    avoidedLossCents: 15_680,
  },
  mine: {
    state: 'scored',
    verdict: 'wrong',
    errorCents: 15_680,
    realizedCents: -15_680,
    followedAdvice: false,
  },
  brokenAssumption: 'price_direction',
};

const summary = {
  name: 'Umbreon VMAX',
  setName: 'Evolving Skies',
  number: '215',
  finishLabel: 'Holofoil',
  frozenAt: '2026-10-15T15:00:00.000Z',
  stance: 'pass' as const,
  label: 'Above the entry ceiling',
  warnings: ['Price has fallen for three weeks'],
  quoteCents: 108_178,
  maxEntryCents: 95_000,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <JournalPage />
    </MemoryRouter>
  );
}

describe('JournalPage', () => {
  beforeEach(() => {
    auth.isAuthenticated = true;
    listJournal.mockReset();
  });

  it('gives a new user a useful empty state and no invented entries', async () => {
    listJournal.mockResolvedValue({
      sort: 'recent',
      scored: true,
      entries: [],
      failureTypes: [],
      records: {},
    });
    await act(async () => {
      renderPage();
    });
    expect(screen.getByText('No decisions yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find a card' })).toHaveAttribute('href', '/browse');
    expect(screen.queryByRole('list', { name: 'Decisions' })).toBeNull();
  });

  it('asks a signed-out visitor to sign in instead of loading anything', () => {
    auth.isAuthenticated = false;
    renderPage();
    expect(screen.getByText('Sign in to keep a decision journal')).toBeInTheDocument();
    expect(listJournal).not.toHaveBeenCalled();
  });

  it("scores the app's advice apart from my action and links to the replay at the decision date", async () => {
    listJournal.mockResolvedValue({
      sort: 'recent',
      scored: true,
      entries: [scoredEntry],
      failureTypes: [],
      records: { fr_abc: summary },
    });
    await act(async () => {
      renderPage();
    });
    const row = within(screen.getByRole('list', { name: 'Decisions' })).getAllByRole('listitem')[0];
    expect(within(row).getByRole('heading', { name: 'Umbreon VMAX' })).toBeInTheDocument();
    expect(row).toHaveTextContent('Pass: Above the entry ceiling');
    expect(row).toHaveTextContent('Pass call was right');
    expect(row).toHaveTextContent('Avoided a $156.80 loss');
    expect(row).toHaveTextContent('My call was wrong');
    expect(row).toHaveTextContent('-$156.80 after costs, went against the app');
    expect(within(row).getByRole('link', { name: 'What would I have seen?' })).toHaveAttribute(
      'href',
      '/replay/swsh7-215?finish=holofoil&date=2026-10-15&record=fr_abc'
    );
    expect(
      screen.getByText("The app's calls: 1 right, 0 wrong. My actions: 0 right, 1 wrong.")
    ).toBeInTheDocument();
  });

  it('says when only the newest entries were listed and sorted', async () => {
    listJournal.mockResolvedValue({
      sort: 'largest_errors',
      scored: true,
      entries: [scoredEntry],
      total: 1_204,
      failureTypes: [],
      records: { fr_abc: summary },
    });
    await act(async () => {
      renderPage();
    });
    expect(
      screen.getByText(
        'Showing your newest 1 of 1,204 decisions. Sorting and the tallies above cover those 1.'
      )
    ).toBeInTheDocument();
  });

  it('asks the server for each sort and shows recurring failure types', async () => {
    listJournal.mockResolvedValue({
      sort: 'recent',
      scored: true,
      entries: [scoredEntry],
      failureTypes: [],
      records: { fr_abc: summary },
    });
    await act(async () => {
      renderPage();
    });
    listJournal.mockResolvedValue({
      sort: 'failure_types',
      scored: true,
      entries: [scoredEntry],
      failureTypes: [{ code: 'price_direction', count: 3, totalGapCents: 42_000 }],
      records: { fr_abc: summary },
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Recurring failure types'));
    });
    expect(listJournal).toHaveBeenLastCalledWith({ sort: 'failure_types', scores: true });
    const table = screen.getByRole('table', { name: 'What broke most often' });
    expect(table).toHaveTextContent('Price went the other way3$420.00');
  });
});
