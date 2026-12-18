/**
 * Frozen records: what the app said about one print at one moment, kept as the
 * exact bytes that were hashed. This module can append and read. It has no
 * update and no delete, and the table's triggers refuse both from anywhere.
 */
import { journal, pricing } from '@tcgtracker/shared';
import { dbAll, dbGet, dbRun } from '../../db/promisified';
import { buildAsOfView } from './reconstruct';

export interface ReplayClock {
  /** Current instant. Injected so nothing below reads the system clock. */
  now: () => Date;
}

export const systemClock: ReplayClock = { now: () => new Date() };

/** Build identifier of the running process, when the host reports one. */
export function runningCodeVersion(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.GIT_COMMIT_SHA || env.RENDER_GIT_COMMIT || env.VERCEL_GIT_COMMIT_SHA || '';
  return value.trim() === '' ? null : value.trim().slice(0, 40);
}

export const MAX_SAID_BYTES = 16_384;
/** Key names that mark personal data. Fee and cost assumptions about the market are not personal. */
const PERSONAL_KEY =
  /user|email|account|owner|cost_?basis|paid|budget|quantity|owned|collection|vault/i;

export class FreezeInputError extends Error {}

function personalKeyIn(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = personalKeyIn(item);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (PERSONAL_KEY.test(key)) return key;
      const found = personalKeyIn(item);
      if (found) return found;
    }
  }
  return null;
}

/** Checks what a screen wants stored next to the engine's own view. */
export function parseSaid(input: unknown): journal.SaidByApp | null {
  if (input == null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new FreezeInputError('said must be an object.');
  }
  const text = journal.canonicalJson(input);
  if (Buffer.byteLength(text, 'utf8') > MAX_SAID_BYTES) {
    throw new FreezeInputError('said is too large to freeze.');
  }
  const personal = personalKeyIn(input);
  if (personal) {
    throw new FreezeInputError(
      `said must not carry account, cost or collection data (found "${personal}").`
    );
  }
  const source = input as { recommendation?: unknown; analysis?: unknown };
  const said: journal.SaidByApp = {};
  if (source.recommendation != null) {
    const r = source.recommendation as { stance?: unknown; label?: unknown; warnings?: unknown };
    if (r.stance !== 'buy' && r.stance !== 'pass' && r.stance !== 'withheld') {
      throw new FreezeInputError('recommendation.stance must be buy, pass or withheld.');
    }
    said.recommendation = { stance: r.stance };
    if (typeof r.label === 'string') said.recommendation.label = r.label.slice(0, 200);
    if (Array.isArray(r.warnings)) {
      said.recommendation.warnings = r.warnings
        .filter((w): w is string => typeof w === 'string')
        .slice(0, 10)
        .map((w) => w.slice(0, 300));
    }
  }
  if (source.analysis !== undefined)
    said.analysis = JSON.parse(journal.canonicalJson(source.analysis));
  return said;
}

export interface FreezeRequest {
  source: journal.FreezeSource;
  print: journal.PrintRef;
  horizonDays?: number;
  /** What the screen showed, as it showed it. */
  said?: unknown;
}

interface FrozenRow {
  id: string;
  created_at: string;
  source: journal.FreezeSource;
  game: pricing.Game;
  card_id: string;
  finish: string | null;
  as_of_day: string;
  payload: string;
  payload_sha256: string;
}

function fromRow(row: FrozenRow): journal.FrozenRecord {
  return {
    id: row.id,
    sha256: row.payload_sha256,
    createdAt: row.created_at,
    source: row.source,
    print: { game: row.game, cardId: row.card_id, finish: row.finish },
    asOfDay: row.as_of_day,
    payload: JSON.parse(row.payload) as journal.FrozenRecordPayload,
    payloadText: row.payload,
  };
}

/**
 * Freezes what the app says about a print right now and returns the stored
 * record. The engine's view (quote with receipt, peers, grade premium,
 * evidence, range, entry, uncertainty, versions, data fingerprint) is built
 * here from the server's own data; `said` adds what the calling screen showed.
 * Returns `null` when the catalog does not know the print.
 */
export async function freezeRecord(
  request: FreezeRequest,
  clock: ReplayClock = systemClock,
  codeVersion: string | null = runningCodeVersion()
): Promise<journal.FrozenRecord | null> {
  const said = parseSaid(request.said);
  const createdAt = clock.now().toISOString();
  const asOfDay = pricing.marketDayOfInstant(createdAt) ?? createdAt.slice(0, 10);
  const view = await buildAsOfView({
    print: request.print,
    asOf: asOfDay,
    horizonDays: request.horizonDays ?? 30,
    includeCurrentState: true,
    codeVersion,
  });
  if (!view) return null;
  const payload: journal.FrozenRecordPayload = {
    schema: journal.FROZEN_RECORD_SCHEMA,
    createdAt,
    source: request.source,
    view,
    said,
  };
  const payloadText = journal.canonicalJson(payload);
  const sha256 = journal.recordSha256(payloadText);
  const id = `frz_${sha256.slice(0, 32)}`;
  // The id is the hash of the bytes, so the same statement twice is one row.
  await dbRun(
    `INSERT OR IGNORE INTO replay_frozen_records
       (id, created_at, source, game, card_id, finish, as_of_day, schema_version, payload, payload_sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      createdAt,
      request.source,
      request.print.game,
      request.print.cardId,
      request.print.finish,
      asOfDay,
      journal.FROZEN_RECORD_SCHEMA,
      payloadText,
      sha256,
    ]
  );
  return getFrozenRecord(id);
}

export async function getFrozenRecord(id: string): Promise<journal.FrozenRecord | null> {
  const row = await dbGet<FrozenRow>(
    `SELECT id, created_at, source, game, card_id, finish, as_of_day, payload, payload_sha256
     FROM replay_frozen_records WHERE id = ?`,
    [id]
  );
  return row ? fromRow(row) : null;
}

export async function getFrozenRecords(
  ids: readonly string[]
): Promise<Map<string, journal.FrozenRecord>> {
  const out = new Map<string, journal.FrozenRecord>();
  const unique = Array.from(new Set(ids));
  for (let i = 0; i < unique.length; i += 200) {
    const batch = unique.slice(i, i + 200);
    const rows = await dbAll<FrozenRow>(
      `SELECT id, created_at, source, game, card_id, finish, as_of_day, payload, payload_sha256
       FROM replay_frozen_records WHERE id IN (${batch.map(() => '?').join(',')})`,
      batch
    );
    for (const row of rows) out.set(row.id, fromRow(row));
  }
  return out;
}

export interface RecordIntegrity {
  /** The stored bytes still hash to the stored digest. */
  intact: boolean;
  /**
   * The rows the record was built from read differently today: the underlying
   * data was corrected after the record was written. The record did not move.
   */
  dataRevisedSince: boolean | null;
}

/** Re-hashes the stored bytes and compares the dated rows behind the record with today's. */
export async function checkIntegrity(record: journal.FrozenRecord): Promise<RecordIntegrity> {
  const intact = journal.recordSha256(record.payloadText) === record.sha256;
  const view = record.payload.view;
  const today = await buildAsOfView({
    print: view.print,
    asOf: view.asOfDay,
    horizonDays: view.horizonDays,
    includeCurrentState: false,
    codeVersion: view.versions.code,
  });
  return {
    intact,
    dataRevisedSince: today ? today.historyFingerprint !== view.historyFingerprint : null,
  };
}
