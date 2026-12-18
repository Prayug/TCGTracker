import axios from 'axios';
import type { journal } from '@tcgtracker/shared';
import { buildApiUrl } from '../config/env';
import '../config/apiClient';

/**
 * What a ledger row shows from the frozen record behind an entry: the printed
 * name and the call as it stood when the entry was written. Mirrors
 * `JournalRecordSummary` in the journal service.
 */
export interface JournalRecordSummary {
  name: string | null;
  setName: string | null;
  number: string | null;
  finishLabel: string | null;
  frozenAt: string;
  stance: journal.AdviceStance;
  label: string | null;
  warnings: string[];
  quoteCents: number | null;
  maxEntryCents: number | null;
}

export interface JournalList {
  sort: journal.JournalSort;
  /** False: outcomes were not read and no entry carries a score. */
  scored: boolean;
  entries: Array<journal.JournalEntry | journal.ScoredJournalEntry>;
  /** Every entry the account has; more than `entries.length` when only the newest were listed. */
  total: number;
  failureTypes: journal.FailureType[];
  records: Record<string, JournalRecordSummary>;
}

export interface NewJournalEntry {
  action: journal.JournalAction;
  print: journal.PrintRef;
  reason: string;
  targetCents: number | null;
  paidCents: number | null;
  horizonDays: number;
  /** An existing frozen record. Left out: the app's view is frozen in the same step. */
  frozenRecordId?: string;
  said?: journal.SaidByApp;
}

/** Adds an entry. The server freezes what the app says now unless a record is named. */
export async function addJournalEntry(input: NewJournalEntry): Promise<journal.JournalEntry> {
  const res = await axios.post<{ entry: journal.JournalEntry }>(
    buildApiUrl('/api/journal/entries'),
    {
      action: input.action,
      game: input.print.game,
      cardId: input.print.cardId,
      finish: input.print.finish ?? undefined,
      reason: input.reason,
      targetCents: input.targetCents ?? undefined,
      paidCents: input.paidCents ?? undefined,
      horizonDays: input.horizonDays,
      frozenRecordId: input.frozenRecordId,
      said: input.said,
    }
  );
  return res.data.entry;
}

/** One account's entries. Any sort other than `recent` reads outcomes and scores them. */
export async function listJournal(
  options: { sort: journal.JournalSort; scores: boolean },
  signal?: AbortSignal
): Promise<JournalList> {
  const res = await axios.get<JournalList>(buildApiUrl('/api/journal/entries'), {
    params: { sort: options.sort, scores: options.scores ? 1 : undefined },
    signal,
  });
  return {
    ...res.data,
    total: res.data.total ?? res.data.entries.length,
    records: res.data.records ?? {},
  };
}

export async function deleteJournalEntry(id: number): Promise<void> {
  await axios.delete(buildApiUrl(`/api/journal/entries/${id}`));
}

/** The anonymized research receipt behind one of my own entries. */
export async function fetchEntryReceipt(id: number): Promise<journal.ResearchReceipt> {
  const res = await axios.get<{ receipt: journal.ResearchReceipt }>(
    buildApiUrl(`/api/journal/entries/${id}/receipt`)
  );
  return res.data.receipt;
}

export function isScored(
  entry: journal.JournalEntry | journal.ScoredJournalEntry
): entry is journal.ScoredJournalEntry {
  return 'advice' in entry && 'mine' in entry && 'outcome' in entry;
}
