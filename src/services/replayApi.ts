import axios from 'axios';
import type { journal } from '@tcgtracker/shared';
import { buildApiUrl } from '../config/env';
import '../config/apiClient';

/** One print on one past day, at one horizon. */
export interface ReplayQuery {
  print: journal.PrintRef;
  /** `YYYY-MM-DD`. */
  date: string;
  horizonDays: number;
}

export interface FrozenRecordResponse {
  kind: 'made_at_the_time';
  record: journal.FrozenRecord;
  integrity: { intact: boolean; dataRevisedSince: boolean | null };
}

function queryParams(query: ReplayQuery): Record<string, string | number> {
  const params: Record<string, string | number> = {
    game: query.print.game,
    cardId: query.print.cardId,
    date: query.date,
    horizon: query.horizonDays,
  };
  if (query.print.finish) params.finish = query.print.finish;
  return params;
}

/** What was knowable about the print on the day. Never carries an outcome. */
export async function fetchAsOf(
  query: ReplayQuery,
  signal?: AbortSignal
): Promise<journal.ReplayResponse> {
  const res = await axios.get<journal.ReplayResponse>(buildApiUrl('/api/replay/as-of'), {
    params: queryParams(query),
    signal,
  });
  return res.data;
}

/** What happened after the day. Only called once the reader asks to see it. */
export async function revealOutcomeForDay(
  query: ReplayQuery,
  signal?: AbortSignal
): Promise<journal.OutcomeView> {
  const res = await axios.get<{ outcome: journal.OutcomeView }>(
    buildApiUrl('/api/replay/outcome'),
    { params: { ...queryParams(query), reveal: 1 }, signal }
  );
  return res.data.outcome;
}

export async function fetchFrozenRecord(
  id: string,
  signal?: AbortSignal
): Promise<FrozenRecordResponse> {
  const res = await axios.get<FrozenRecordResponse>(
    buildApiUrl(`/api/replay/records/${encodeURIComponent(id)}`),
    { signal }
  );
  return res.data;
}

/** What happened after a frozen record, judged against the record's own stored view. */
export async function revealOutcomeForRecord(
  id: string,
  signal?: AbortSignal
): Promise<journal.OutcomeView> {
  const res = await axios.get<{ outcome: journal.OutcomeView }>(
    buildApiUrl(`/api/replay/records/${encodeURIComponent(id)}/outcome`),
    { params: { reveal: 1 }, signal }
  );
  return res.data.outcome;
}

export async function fetchRecordReceipt(id: string): Promise<journal.ResearchReceipt> {
  const res = await axios.get<{ receipt: journal.ResearchReceipt }>(
    buildApiUrl(`/api/replay/records/${encodeURIComponent(id)}/receipt`)
  );
  return res.data.receipt;
}

/** Stores what the app says about a print right now. Needs a signed-in account. */
export async function freezeRecord(input: {
  print: journal.PrintRef;
  horizonDays: number;
  source?: journal.FreezeSource;
  said?: journal.SaidByApp;
}): Promise<journal.FrozenRecord> {
  const res = await axios.post<{ record: journal.FrozenRecord }>(
    buildApiUrl('/api/replay/freeze'),
    {
      source: input.source ?? 'research',
      game: input.print.game,
      cardId: input.print.cardId,
      finish: input.print.finish ?? undefined,
      horizon: input.horizonDays,
      said: input.said,
    }
  );
  return res.data.record;
}

/** The server's own sentence when it sent one, else `fallback`. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const message = (error.response?.data as { error?: unknown } | undefined)?.error;
    if (typeof message === 'string' && message.trim() !== '') return message;
    if (!error.response) return 'The server did not answer. Check the connection and try again.';
  }
  return fallback;
}

export function isCancelled(error: unknown): boolean {
  return axios.isCancel(error);
}
