import { getDb } from '../db/database';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';

/**
 * Review queue for provider joins that lack positive evidence. Quarantining an
 * identifier leaves its raw price rows in place; the quote resolver simply
 * refuses to price from them. Releasing an entry reverses that. Nothing is
 * ever deleted, so the queue is also the history of corrections.
 */

export interface QuarantineEntry {
  id: number;
  uniqueIdentifier: string;
  cardId: string | null;
  provider: string | null;
  providerProductId: string | null;
  reason: string;
  evidence: unknown;
  status: 'quarantined' | 'released';
  createdAt: string;
  createdBy: string;
  releasedAt: string | null;
  releasedBy: string | null;
  releaseNote: string | null;
}

interface QuarantineRow {
  id: number;
  unique_identifier: string;
  card_id: string | null;
  provider: string | null;
  provider_product_id: string | null;
  reason: string;
  evidence_json: string | null;
  status: 'quarantined' | 'released';
  created_at: string;
  created_by: string;
  released_at: string | null;
  released_by: string | null;
  release_note: string | null;
}

function parseEvidence(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const toEntry = (row: QuarantineRow): QuarantineEntry => ({
  id: row.id,
  uniqueIdentifier: row.unique_identifier,
  cardId: row.card_id,
  provider: row.provider,
  providerProductId: row.provider_product_id,
  reason: row.reason,
  evidence: parseEvidence(row.evidence_json),
  status: row.status,
  createdAt: row.created_at,
  createdBy: row.created_by,
  releasedAt: row.released_at,
  releasedBy: row.released_by,
  releaseNote: row.release_note,
});

export interface QuarantineInput {
  uniqueIdentifier: string;
  cardId?: string | null;
  provider?: string | null;
  providerProductId?: string | null;
  reason: string;
  evidence?: unknown;
  actor: string;
  /** ISO instant of the decision; the caller owns the clock. */
  at: string;
}

/** Adds an open entry. An identifier that is already quarantined keeps its existing entry. */
export async function quarantineMapping(input: QuarantineInput): Promise<QuarantineEntry> {
  const db = getDb();
  const existing = await getDbRow<QuarantineRow>(
    db,
    `SELECT * FROM pricing_mapping_quarantine
     WHERE unique_identifier = ? AND status = 'quarantined' ORDER BY id ASC LIMIT 1`,
    [input.uniqueIdentifier]
  );
  if (existing) return toEntry(existing);
  const { lastID } = await runDb(
    db,
    `INSERT INTO pricing_mapping_quarantine
       (unique_identifier, card_id, provider, provider_product_id, reason, evidence_json,
        status, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, 'quarantined', ?, ?)`,
    [
      input.uniqueIdentifier,
      input.cardId ?? null,
      input.provider ?? null,
      input.providerProductId ?? null,
      input.reason,
      input.evidence === undefined ? null : JSON.stringify(input.evidence),
      input.at,
      input.actor,
    ]
  );
  const row = await getDbRow<QuarantineRow>(
    db,
    `SELECT * FROM pricing_mapping_quarantine WHERE id = ?`,
    [lastID]
  );
  return toEntry(row as QuarantineRow);
}

/** Releases an entry so the identifier prices again. Returns null when the id is unknown. */
export async function releaseMapping(
  id: number,
  input: { actor: string; note?: string | null; at: string }
): Promise<QuarantineEntry | null> {
  const db = getDb();
  await runDb(
    db,
    `UPDATE pricing_mapping_quarantine
     SET status = 'released', released_at = ?, released_by = ?, release_note = ?
     WHERE id = ? AND status = 'quarantined'`,
    [input.at, input.actor, input.note ?? null, id]
  );
  const row = await getDbRow<QuarantineRow>(
    db,
    `SELECT * FROM pricing_mapping_quarantine WHERE id = ?`,
    [id]
  );
  return row ? toEntry(row) : null;
}

export async function listQuarantine(
  status?: 'quarantined' | 'released',
  limit = 200
): Promise<QuarantineEntry[]> {
  const rows = await allDbRows<QuarantineRow>(
    getDb(),
    `SELECT * FROM pricing_mapping_quarantine
     ${status ? 'WHERE status = ?' : ''}
     ORDER BY id DESC LIMIT ?`,
    status ? [status, limit] : [limit]
  );
  return rows.map(toEntry);
}

/**
 * Which of these identifiers are currently quarantined. A database that
 * predates the queue has no table; nothing is quarantined there.
 */
export async function loadQuarantinedIdentifiers(
  identifiers: readonly string[]
): Promise<Set<string>> {
  const out = new Set<string>();
  const CHUNK = 400;
  for (let i = 0; i < identifiers.length; i += CHUNK) {
    const batch = identifiers.slice(i, i + CHUNK);
    const rows = await allDbRows<{ unique_identifier: string }>(
      getDb(),
      `SELECT DISTINCT unique_identifier FROM pricing_mapping_quarantine
       WHERE status = 'quarantined'
         AND unique_identifier IN (${new Array(batch.length).fill('?').join(',')})`,
      batch
    ).catch((error: Error) => {
      if (/no such table/i.test(error.message)) return [];
      throw error;
    });
    for (const row of rows) out.add(row.unique_identifier);
  }
  return out;
}
