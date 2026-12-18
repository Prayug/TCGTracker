/**
 * Runs the evaluator against stored alerts and keeps the three records it
 * needs: the per-alert state, the events (one per crossing) and the delivery
 * ledger (one row per event and channel).
 *
 * Nothing here starts by itself. The scheduled price job calls
 * `runAlertCycle` after prices land; isolated mode has no jobs, so there it
 * only runs when a test or the explicit route asks.
 *
 * Exactly-once without a long transaction: the event is stored first under a
 * key that names the crossing, then the state. A run that dies in between, or
 * two runs at once, reach the same key and the second insert is ignored.
 */
import type { Database } from 'sqlite3';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';
import {
  evaluateAlert,
  type AlertFire,
  type AlertObservation,
  type AlertReading,
  type AlertState,
  type Evaluation,
  type EvaluationOutcome,
  type IneligibleReason,
} from './evaluator';
import type { AlertSource } from './observations';
import {
  decodeAlertRow,
  describeRule,
  formatPpm,
  formatValue,
  type AlertRecord,
  type AlertRow,
} from './rules';

export type MailSender = (message: {
  to: string;
  subject: string;
  text: string;
}) => Promise<boolean>;

export interface AlertEngineDeps {
  db: Database;
  now: () => Date;
  source: AlertSource;
  /** Where email goes. Tests pass a local sink; the app passes the mail service. */
  mail: MailSender;
}

export const MAX_DELIVERY_ATTEMPTS = 5;
const RETRY_BASE_MS = 5 * 60_000;
const RETRY_CAP_MS = 6 * 60 * 60_000;
/** A claimed attempt that never reports back is retried after this long. */
const ATTEMPT_LEASE_MS = 10 * 60_000;
const MATCHES_IN_EVENT = 20;

export const retryDelayMs = (attempts: number): number =>
  Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));

export interface AlertEventPayload {
  rule: {
    kind: string;
    description: string;
    thresholdCents: number | null;
    thresholdPpm: number | null;
    version: number;
  };
  observation: AlertObservation;
  /** The eligible observation before the crossing. */
  previous: AlertObservation | null;
  baseline: AlertObservation | null;
  changePpm: number | null;
  newMatches: string[] | null;
  newMatchCount: number | null;
  firedAt: string;
}

export interface AlertEvaluationResult {
  alertId: number;
  userId: number;
  outcome: EvaluationOutcome;
  ineligible: { reason: IneligibleReason; detail: string | null } | null;
  eventId: number | null;
  /** False when the crossing had already been stored by an earlier or parallel run. */
  eventCreated: boolean;
}

export interface AlertRunSummary {
  evaluated: number;
  fired: number;
  held: number;
  withoutObservation: number;
  results: AlertEvaluationResult[];
}

export interface DeliverySummary {
  sent: number;
  retrying: number;
  failed: number;
  cancelled: number;
}

const withoutMembers = (observation: AlertObservation | null): AlertObservation | null => {
  if (!observation) return null;
  const { members: _members, ...rest } = observation;
  return rest;
};

export async function loadState(db: Database, alertId: number): Promise<AlertState | null> {
  const row = await getDbRow<{ state_json: string }>(
    db,
    'SELECT state_json FROM alert_state WHERE alert_id = ?',
    [alertId]
  );
  if (!row) return null;
  try {
    return JSON.parse(row.state_json) as AlertState;
  } catch {
    return null;
  }
}

async function saveState(
  db: Database,
  alert: AlertRecord,
  evaluation: Evaluation,
  nowIso: string
): Promise<void> {
  // The match list lives in `known`; keeping a second copy on the observation would double it.
  const state: AlertState = {
    ...evaluation.state,
    previous: withoutMembers(evaluation.state.previous),
    baseline: withoutMembers(evaluation.state.baseline),
  };
  const reason = evaluation.ineligible
    ? `${evaluation.ineligible.reason}${evaluation.ineligible.detail ? `:${evaluation.ineligible.detail}` : ''}`
    : evaluation.outcome;
  await runDb(
    db,
    `INSERT INTO alert_state (alert_id, user_id, state_json, last_checked_at, last_reason, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(alert_id) DO UPDATE SET
       state_json = excluded.state_json,
       last_checked_at = excluded.last_checked_at,
       last_reason = excluded.last_reason,
       updated_at = excluded.updated_at`,
    [alert.id, alert.userId, JSON.stringify(state), nowIso, reason, nowIso]
  );
}

function payloadFor(alert: AlertRecord, fire: AlertFire): AlertEventPayload {
  return {
    rule: {
      kind: alert.kind ?? alert.legacyType,
      description: describeRule(alert),
      thresholdCents: alert.rule.thresholdCents,
      thresholdPpm: alert.rule.thresholdPpm,
      version: fire.ruleVersion,
    },
    observation: withoutMembers(fire.observation) as AlertObservation,
    previous: withoutMembers(fire.previous),
    baseline: withoutMembers(fire.baseline),
    changePpm: fire.changePpm,
    newMatches: fire.newMatches ? fire.newMatches.slice(0, MATCHES_IN_EVENT) : null,
    newMatchCount: fire.newMatches ? fire.newMatches.length : null,
    firedAt: fire.firedAt,
  };
}

async function storeEvent(
  db: Database,
  alert: AlertRecord,
  fire: AlertFire
): Promise<{ eventId: number; created: boolean }> {
  const dedupeKey = `${alert.id}:${fire.dedupeSuffix}`;
  const inserted = await runDb(
    db,
    `INSERT OR IGNORE INTO alert_events
       (user_id, alert_id, rule_version, dedupe_key, kind, game, card_id, card_name, finish,
        fired_at, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      alert.userId,
      alert.id,
      fire.ruleVersion,
      dedupeKey,
      alert.kind ?? alert.legacyType,
      alert.game,
      alert.cardId,
      alert.cardName,
      alert.finish,
      fire.firedAt,
      JSON.stringify(payloadFor(alert, fire)),
      fire.firedAt,
    ]
  );
  const row = await getDbRow<{ id: number; fired_at: string }>(
    db,
    'SELECT id, fired_at FROM alert_events WHERE dedupe_key = ?',
    [dedupeKey]
  );
  if (!row) throw new Error(`Alert event ${dedupeKey} was not stored`);
  const created = inserted.changes === 1;

  // The inbox row is the in-app delivery. Email is added only for an account that opted in.
  await runDb(
    db,
    `INSERT OR IGNORE INTO alert_deliveries
       (event_id, user_id, channel, status, attempts, sent_at, created_at, updated_at)
     VALUES (?, ?, 'in_app', 'sent', 1, ?, ?, ?)`,
    [row.id, alert.userId, row.fired_at, row.fired_at, row.fired_at]
  );
  const preference = await getDbRow<{ email_enabled: number }>(
    db,
    'SELECT email_enabled FROM alert_preferences WHERE user_id = ?',
    [alert.userId]
  );
  if (preference?.email_enabled === 1) {
    await runDb(
      db,
      `INSERT OR IGNORE INTO alert_deliveries
         (event_id, user_id, channel, status, attempts, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, 'email', 'pending', 0, ?, ?, ?)`,
      [row.id, alert.userId, row.fired_at, row.fired_at, row.fired_at]
    );
  }
  if (created) {
    await runDb(db, 'UPDATE price_alerts SET triggered_at = ? WHERE id = ? AND user_id = ?', [
      fire.firedAt,
      alert.id,
      alert.userId,
    ]);
  }
  return { eventId: row.id, created };
}

export async function evaluateOne(
  deps: AlertEngineDeps,
  alert: AlertRecord
): Promise<AlertEvaluationResult> {
  const now = deps.now();
  const nowIso = now.toISOString();
  let reading: AlertReading;
  try {
    reading = await deps.source.read(alert, now);
  } catch (error) {
    reading = { status: 'ineligible', reason: 'source_error', detail: (error as Error).message };
  }
  const state = await loadState(deps.db, alert.id);
  const evaluation = evaluateAlert(alert.rule, state, reading, nowIso);
  let eventId: number | null = null;
  let eventCreated = false;
  if (evaluation.fire) {
    const stored = await storeEvent(deps.db, alert, evaluation.fire);
    eventId = stored.eventId;
    eventCreated = stored.created;
  }
  await saveState(deps.db, alert, evaluation, nowIso);
  return {
    alertId: alert.id,
    userId: alert.userId,
    outcome: evaluation.outcome,
    ineligible: evaluation.ineligible,
    eventId,
    eventCreated,
  };
}

export async function loadAlerts(
  db: Database,
  filter: { userId?: number; alertId?: number; activeOnly?: boolean } = {}
): Promise<AlertRecord[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.activeOnly !== false) where.push('is_active = 1');
  if (filter.userId != null) {
    where.push('user_id = ?');
    params.push(filter.userId);
  }
  if (filter.alertId != null) {
    where.push('id = ?');
    params.push(filter.alertId);
  }
  const rows = await allDbRows<AlertRow>(
    db,
    `SELECT * FROM price_alerts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`,
    params
  );
  return rows.map(decodeAlertRow);
}

/**
 * One pass over active alerts. It reads the newest eligible observation only,
 * so a run after a week of downtime produces at most one event per alert, and
 * the event shows the week-old observation it is compared with.
 */
export async function evaluateAlerts(
  deps: AlertEngineDeps,
  filter: { userId?: number; alertId?: number } = {}
): Promise<AlertRunSummary> {
  const alerts = await loadAlerts(deps.db, { ...filter, activeOnly: true });
  const results: AlertEvaluationResult[] = [];
  for (const alert of alerts) results.push(await evaluateOne(deps, alert));
  return {
    evaluated: results.length,
    fired: results.filter((result) => result.eventCreated).length,
    held: results.filter((result) => result.outcome === 'held_for_cooldown').length,
    withoutObservation: results.filter((result) => result.ineligible != null).length,
    results,
  };
}

interface DueDelivery {
  id: number;
  attempts: number;
  user_id: number;
  email: string | null;
  email_enabled: number | null;
  card_name: string;
  card_id: string;
  payload_json: string;
}

const dayText = (observation: AlertObservation | null): string =>
  observation
    ? `${formatValue(observation.value, observation.unit)} on ${observation.observedDay}`
    : 'none on record';

export function formatEventEmail(
  cardName: string,
  cardId: string,
  payload: AlertEventPayload
): { subject: string; text: string } {
  const lines = [
    `${cardName} (${cardId})`,
    `${payload.rule.description}.`,
    '',
    `Now: ${dayText(payload.observation)}`,
    `Previous eligible observation: ${dayText(payload.previous)}`,
  ];
  if (payload.changePpm != null && payload.baseline) {
    lines.push(`Change: ${formatPpm(payload.changePpm)} from ${dayText(payload.baseline)}`);
  }
  if (payload.newMatchCount != null) lines.push(`New matches: ${payload.newMatchCount}`);
  lines.push(
    `Price basis: ${payload.observation.basis}.`,
    `Fired: ${payload.firedAt}`,
    payload.observation.traceRef ? `Reference: ${payload.observation.traceRef}` : '',
    '',
    'You receive this because email alerts are on for your account. Turn them off from the alert bell in the app.'
  );
  return {
    subject: `TCGTracker alert: ${cardName}`,
    text: lines.filter((line, index) => line !== '' || index > 0).join('\n'),
  };
}

/**
 * Sends what is due. Each attempt is claimed first (so two workers cannot send
 * the same message), counted, and either marked sent or scheduled again with a
 * growing delay until the attempt budget is spent.
 */
export async function deliverPending(
  deps: Pick<AlertEngineDeps, 'db' | 'now' | 'mail'>,
  filter: { userId?: number } = {},
  limit = 200
): Promise<DeliverySummary> {
  const now = deps.now();
  const nowIso = now.toISOString();
  const due = await allDbRows<DueDelivery>(
    deps.db,
    `SELECT d.id, d.attempts, d.user_id, u.email, p.email_enabled,
            e.card_name, e.card_id, e.payload_json
       FROM alert_deliveries d
       JOIN alert_events e ON e.id = d.event_id
       LEFT JOIN users u ON u.id = d.user_id
       LEFT JOIN alert_preferences p ON p.user_id = d.user_id
      WHERE d.channel = 'email' AND d.status = 'pending'
        AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?)
        AND (? IS NULL OR d.user_id = ?)
      ORDER BY d.id LIMIT ?`,
    [nowIso, filter.userId ?? null, filter.userId ?? null, limit]
  );
  const summary: DeliverySummary = { sent: 0, retrying: 0, failed: 0, cancelled: 0 };
  for (const delivery of due) {
    if (delivery.email_enabled !== 1 || !delivery.email) {
      // Opted out (or the account is gone) after the event was stored.
      await runDb(
        deps.db,
        `UPDATE alert_deliveries SET status = 'cancelled', last_error = ?, updated_at = ?
          WHERE id = ? AND status = 'pending'`,
        [delivery.email ? 'email alerts turned off' : 'no address on file', nowIso, delivery.id]
      );
      summary.cancelled += 1;
      continue;
    }
    const attempts = delivery.attempts + 1;
    const claim = await runDb(
      deps.db,
      `UPDATE alert_deliveries SET attempts = ?, next_attempt_at = ?, updated_at = ?
        WHERE id = ? AND status = 'pending' AND attempts = ?`,
      [
        attempts,
        new Date(now.getTime() + ATTEMPT_LEASE_MS).toISOString(),
        nowIso,
        delivery.id,
        delivery.attempts,
      ]
    );
    if (claim.changes !== 1) continue;

    let error: string | null = null;
    try {
      const payload = JSON.parse(delivery.payload_json) as AlertEventPayload;
      const message = formatEventEmail(delivery.card_name, delivery.card_id, payload);
      const accepted = await deps.mail({ to: delivery.email, ...message });
      if (!accepted) error = 'the mail service did not accept the message';
    } catch (caught) {
      error = (caught as Error).message || 'send failed';
    }
    if (error == null) {
      await runDb(
        deps.db,
        `UPDATE alert_deliveries SET status = 'sent', sent_at = ?, next_attempt_at = NULL,
                last_error = NULL, updated_at = ? WHERE id = ?`,
        [nowIso, nowIso, delivery.id]
      );
      summary.sent += 1;
    } else if (attempts >= MAX_DELIVERY_ATTEMPTS) {
      await runDb(
        deps.db,
        `UPDATE alert_deliveries SET status = 'failed', next_attempt_at = NULL, last_error = ?,
                updated_at = ? WHERE id = ?`,
        [error, nowIso, delivery.id]
      );
      summary.failed += 1;
    } else {
      await runDb(
        deps.db,
        `UPDATE alert_deliveries SET next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?`,
        [new Date(now.getTime() + retryDelayMs(attempts)).toISOString(), error, nowIso, delivery.id]
      );
      summary.retrying += 1;
    }
  }
  return summary;
}

/** Evaluate, then deliver: what the scheduled job runs after prices land. */
export async function runAlertCycle(
  deps: AlertEngineDeps,
  filter: { userId?: number; alertId?: number } = {}
): Promise<{ evaluation: AlertRunSummary; delivery: DeliverySummary }> {
  const evaluation = await evaluateAlerts(deps, filter);
  // An explicit run for one account delivers only that account's mail.
  const delivery = await deliverPending(deps, { userId: filter.userId });
  return { evaluation, delivery };
}
