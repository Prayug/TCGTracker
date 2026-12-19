/**
 * The decision journal: one account's own entries (bought, passed, graded,
 * traded, watched), each tied to the frozen record of what the app said. Every
 * query here is scoped by the account id it is given.
 */
import { journal, pricing } from '@tcgtracker/shared';
import { dbAll, dbGet, dbRun } from '../../db/promisified';
import {
  freezeRecord,
  getFrozenRecord,
  getFrozenRecords,
  systemClock,
  type ReplayClock,
} from '../replay/frozenStore';
import { outcomeFor } from '../replay/outcome';
import { isReplayHorizon } from '../replay/service';

export class JournalInputError extends Error {}

export const MAX_REASON_LENGTH = 1_000;
export const MAX_LISTED_ENTRIES = 200;
const MAX_CENTS = 1_000_000_000;

interface EntryRow {
  id: number;
  created_at: string;
  action: journal.JournalAction;
  game: journal.PrintRef['game'];
  card_id: string;
  finish: string | null;
  reason: string;
  target_cents: number | null;
  paid_cents: number | null;
  horizon_days: number;
  frozen_record_id: string;
  decided_on: string;
}

const COLUMNS = `id, created_at, action, game, card_id, finish, reason, target_cents, paid_cents,
  horizon_days, frozen_record_id, decided_on`;

function fromRow(row: EntryRow): journal.JournalEntry {
  return {
    id: row.id,
    createdAt: row.created_at,
    action: row.action,
    print: { game: row.game, cardId: row.card_id, finish: row.finish },
    reason: row.reason,
    targetCents: row.target_cents,
    paidCents: row.paid_cents,
    horizonDays: row.horizon_days,
    frozenRecordId: row.frozen_record_id,
    decidedOn: row.decided_on,
  };
}

function optionalCents(value: unknown, name: string): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_CENTS) {
    throw new JournalInputError(`${name} must be a whole number of cents.`);
  }
  return value;
}

export interface NewEntry {
  action: unknown;
  game?: unknown;
  cardId?: unknown;
  finish?: unknown;
  reason?: unknown;
  targetCents?: unknown;
  paidCents?: unknown;
  horizonDays?: unknown;
  /** An existing frozen record. Left out: the app's view is frozen now, in the same step. */
  frozenRecordId?: unknown;
  /** What the screen showed, stored with a record frozen in this step. */
  said?: unknown;
}

/** Adds an entry, freezing what the app says now unless a record is named. */
export async function addEntry(
  userId: number,
  input: NewEntry,
  clock: ReplayClock = systemClock
): Promise<journal.JournalEntry> {
  if (journal.JOURNAL_ACTIONS.indexOf(input.action as journal.JournalAction) < 0) {
    throw new JournalInputError(`action must be one of ${journal.JOURNAL_ACTIONS.join(', ')}.`);
  }
  const action = input.action as journal.JournalAction;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length > MAX_REASON_LENGTH) throw new JournalInputError('reason is too long.');
  const targetCents = optionalCents(input.targetCents, 'targetCents');
  const paidCents = optionalCents(input.paidCents, 'paidCents');
  const horizonDays = input.horizonDays == null ? 30 : Number(input.horizonDays);
  if (!isReplayHorizon(horizonDays)) {
    throw new JournalInputError(
      `horizonDays must be one of ${journal.REPLAY_HORIZONS.join(', ')}.`
    );
  }

  let record: journal.FrozenRecord | null;
  if (typeof input.frozenRecordId === 'string' && input.frozenRecordId !== '') {
    record = await getFrozenRecord(input.frozenRecordId);
    if (!record) throw new JournalInputError('That frozen record does not exist.');
    // A decision is judged against what the app said when it was made. Linking a
    // record from an earlier day would let an entry be written once the outcome
    // was already visible, so only a record frozen today can be named.
    const nowIso = clock.now().toISOString();
    const today = pricing.marketDayOfInstant(nowIso) ?? nowIso.slice(0, 10);
    if (record.asOfDay < today) {
      throw new JournalInputError(
        'That frozen record is from an earlier day. Record the decision without it and the app freezes what it says today.'
      );
    }
  } else {
    const game = input.game ?? 'pokemon';
    if (game !== 'pokemon' && game !== 'onepiece') {
      throw new JournalInputError('game must be pokemon or onepiece.');
    }
    if (typeof input.cardId !== 'string' || input.cardId.trim() === '') {
      throw new JournalInputError('cardId is required.');
    }
    record = await freezeRecord(
      {
        source: 'journal',
        print: {
          game,
          cardId: input.cardId.trim(),
          finish: typeof input.finish === 'string' && input.finish !== '' ? input.finish : null,
        },
        horizonDays,
        said: input.said,
      },
      clock
    );
    if (!record) throw new JournalInputError('That card is not in the catalog.');
  }

  const createdAt = clock.now().toISOString();
  const { lastID } = await dbRun(
    `INSERT INTO journal_entries
       (user_id, created_at, action, game, card_id, finish, reason, target_cents, paid_cents,
        horizon_days, frozen_record_id, decided_on)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      createdAt,
      action,
      record.print.game,
      record.print.cardId,
      record.print.finish,
      reason,
      targetCents,
      paidCents,
      record.payload.view.horizonDays,
      record.id,
      record.asOfDay,
    ]
  );
  return (await getEntry(userId, lastID)) as journal.JournalEntry;
}

export async function getEntry(userId: number, id: number): Promise<journal.JournalEntry | null> {
  const row = await dbGet<EntryRow>(
    `SELECT ${COLUMNS} FROM journal_entries WHERE user_id = ? AND id = ?`,
    [userId, id]
  );
  return row ? fromRow(row) : null;
}

export async function deleteEntry(userId: number, id: number): Promise<boolean> {
  const { changes } = await dbRun(`DELETE FROM journal_entries WHERE user_id = ? AND id = ?`, [
    userId,
    id,
  ]);
  return changes > 0;
}

/** Removes every entry of one account. For account deletion. */
export async function deleteEntriesForUser(userId: number): Promise<number> {
  const { changes } = await dbRun(`DELETE FROM journal_entries WHERE user_id = ?`, [userId]);
  return changes;
}

async function score(
  entry: journal.JournalEntry,
  record: journal.FrozenRecord | undefined,
  clock: ReplayClock
): Promise<journal.ScoredJournalEntry> {
  if (!record) {
    return {
      ...entry,
      outcome: { status: 'missing', maturesOn: entry.decidedOn, reason: 'no_entry' },
      advice: { state: 'not_scored', reason: 'outcome_missing' },
      mine: { state: 'not_scored', reason: 'outcome_missing' },
      brokenAssumption: null,
    };
  }
  const stance = journal.stanceOf(record);
  const outcome = await outcomeFor({
    view: record.payload.view,
    reveal: true,
    now: clock.now(),
    paidCents: entry.action === 'bought' ? entry.paidCents : null,
  });
  return {
    ...entry,
    outcome,
    advice: journal.scoreAdvice(stance, outcome),
    mine: journal.scoreAction(entry.action, outcome, {
      paidCents: entry.paidCents,
      stance,
      costs: record.payload.view.entry.costs,
    }),
    brokenAssumption: outcome.status === 'resolved' ? outcome.explanation.broken.code : null,
  };
}

/**
 * What a ledger row shows from the frozen record behind an entry: the print's
 * printed name and the call as it stood. Market data only, and nothing dated
 * after the record was written.
 */
export interface JournalRecordSummary {
  name: string | null;
  setName: string | null;
  number: string | null;
  finishLabel: string | null;
  frozenAt: string;
  stance: journal.AdviceStance;
  /** The call in the screen's own words, when a screen stored one. */
  label: string | null;
  warnings: string[];
  quoteCents: number | null;
  maxEntryCents: number | null;
}

function summarize(record: journal.FrozenRecord): JournalRecordSummary {
  const view = record.payload.view;
  const printed = view.quote.receipt.print;
  const said = record.payload.said?.recommendation;
  return {
    name: printed.name,
    setName: printed.setName,
    number: printed.number,
    finishLabel: printed.finishLabel,
    frozenAt: record.createdAt,
    stance: journal.stanceOf(record),
    label: typeof said?.label === 'string' ? said.label : null,
    warnings: Array.isArray(said?.warnings) ? said.warnings : [],
    quoteCents: view.quote.amountCents,
    maxEntryCents: view.entry.maxEntryCents,
  };
}

export interface JournalList {
  sort: journal.JournalSort;
  /** False: outcomes were not read and no entry carries a score. */
  scored: boolean;
  entries: Array<journal.JournalEntry | journal.ScoredJournalEntry>;
  /** Every entry the account has. More than `entries.length`: only the newest were listed and sorted. */
  total: number;
  failureTypes: journal.FailureType[];
  /** By frozen record id, for every listed entry whose record exists. */
  records: Record<string, JournalRecordSummary>;
}

/**
 * One account's entries. Without `scores` nothing after a decision day is
 * read. Sorting by errors, warnings or failure types needs the scores and
 * turns them on.
 */
export async function listEntries(
  userId: number,
  options: { sort?: journal.JournalSort; scores?: boolean } = {},
  clock: ReplayClock = systemClock
): Promise<JournalList> {
  const sort = options.sort ?? 'recent';
  const rows = await dbAll<EntryRow>(
    `SELECT ${COLUMNS} FROM journal_entries WHERE user_id = ?
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    [userId, MAX_LISTED_ENTRIES]
  );
  const entries = rows.map(fromRow);
  const total =
    rows.length < MAX_LISTED_ENTRIES
      ? rows.length
      : ((
          await dbGet<{ total: number }>(
            `SELECT COUNT(*) AS total FROM journal_entries WHERE user_id = ?`,
            [userId]
          )
        )?.total ?? rows.length);
  const frozen = await getFrozenRecords(entries.map((entry) => entry.frozenRecordId));
  const records: Record<string, JournalRecordSummary> = {};
  frozen.forEach((record, id) => {
    records[id] = summarize(record);
  });
  if (!options.scores && sort === 'recent') {
    return { sort, scored: false, entries, total, failureTypes: [], records };
  }
  const scored: journal.ScoredJournalEntry[] = [];
  for (const entry of entries) {
    scored.push(await score(entry, frozen.get(entry.frozenRecordId), clock));
  }
  return {
    sort,
    scored: true,
    entries: journal.sortEntries(scored, sort),
    total,
    failureTypes: journal.failureTypes(scored),
    records,
  };
}

/** The anonymized research receipt behind one of the account's own entries. */
export async function receiptForEntry(
  userId: number,
  id: number
): Promise<journal.ResearchReceipt | null> {
  const entry = await getEntry(userId, id);
  if (!entry) return null;
  const record = await getFrozenRecord(entry.frozenRecordId);
  return record ? journal.buildResearchReceipt(record) : null;
}
