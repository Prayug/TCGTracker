import { Database } from 'sqlite3';
import { pricing } from '@tcgtracker/shared';
import { logger } from '../utils/logger';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';
import { isEmailConfigured, sendEmail } from './emailService';
import {
  ALERT_KINDS,
  DEFAULT_COOLDOWN_MINUTES,
  initialState,
  type AlertKind,
  type AlertObservation,
  type AlertPhase,
  type AlertState,
  type PercentDirection,
} from '../alerts/evaluator';
import {
  deliverPending,
  evaluateOne,
  loadAlerts,
  loadState,
  runAlertCycle,
  type AlertEngineDeps,
  type AlertEvaluationResult,
  type AlertEventPayload,
  type AlertRunSummary,
  type DeliverySummary,
  type MailSender,
} from '../alerts/engine';
import { createAlertSource, searchCatalog, type AlertSource } from '../alerts/observations';
import {
  decodeAlertRow,
  describeRule,
  kindOfRow,
  legacyTypeFor,
  type AlertGame,
  type AlertParams,
  type AlertRecord,
  type AlertRow,
} from '../alerts/rules';

export type AlertCondition = 'above' | 'below';
export type AlertType =
  | 'price_threshold'
  | 'percent_change'
  | 'volume_drop'
  | 'category_change'
  | 'graded_premium'
  | 'landed_ask'
  | 'saved_search';

/** Legacy row shape, kept for callers that read `price_alerts` directly. */
export interface PriceAlert {
  id: number;
  user_id: number;
  card_id: string;
  card_name: string;
  target_price: number;
  condition: AlertCondition;
  alert_type: AlertType;
  threshold_pct?: number | null;
  baseline_price?: number | null;
  metadata_json?: string | null;
  is_active: boolean;
  created_at: string;
  triggered_at?: string | null;
}

export interface AlertStatusView {
  phase: AlertPhase;
  /** Why the last evaluation did what it did (an outcome, or the reason no observation was eligible). */
  lastReason: string | null;
  lastCheckedAt: string | null;
  /** The previous eligible observation. */
  previous: AlertObservation | null;
  baseline: AlertObservation | null;
  lastFiredAt: string | null;
  cooldownUntil: string | null;
  metWithoutCrossing: boolean;
}

/** What the API returns for an alert: the legacy fields plus the rule and its state. */
export interface AlertView extends PriceAlert {
  game: AlertGame;
  finish: string | null;
  kind: AlertKind | null;
  threshold_cents: number | null;
  threshold_ppm: number | null;
  direction: PercentDirection | null;
  shipping_cents: number | null;
  tax_ppm: number | null;
  query: string | null;
  set_id: string | null;
  rule_version: number;
  cooldown_minutes: number;
  updated_at: string | null;
  description: string;
  status: AlertStatusView | null;
}

export interface CreateAlertInput {
  cardId: string;
  cardName: string;
  game?: AlertGame;
  finish?: string | null;
  kind?: AlertKind;
  /** Legacy pair: `alertType` with `condition`. */
  alertType?: AlertType;
  condition?: AlertCondition;
  /** Dollars. `thresholdCents` wins when both are sent. */
  targetPrice?: number;
  thresholdCents?: number;
  /** Percent. `thresholdPpm` wins when both are sent. */
  thresholdPct?: number;
  thresholdPpm?: number;
  direction?: PercentDirection;
  shippingCents?: number;
  taxPpm?: number;
  query?: string;
  setId?: string;
  cooldownMinutes?: number;
  baselinePrice?: number;
  metadata?: Record<string, unknown>;
}

export type UpdateAlertInput = Partial<
  Pick<
    CreateAlertInput,
    | 'targetPrice'
    | 'thresholdCents'
    | 'thresholdPct'
    | 'thresholdPpm'
    | 'direction'
    | 'shippingCents'
    | 'taxPpm'
    | 'cooldownMinutes'
  >
>;

export interface InboxItem {
  eventId: number;
  alertId: number;
  kind: string;
  game: AlertGame;
  cardId: string;
  cardName: string;
  finish: string | null;
  firedAt: string;
  readAt: string | null;
  /** Unread crossings of the same alert folded into this one. */
  earlierUnread: number;
  payload: AlertEventPayload;
}

export interface Inbox {
  items: InboxItem[];
  /** Alerts with something unread: one per alert, however many times it fired. */
  unreadCount: number;
  unreadEvents: number;
}

export interface DeliveryView {
  id: number;
  eventId: number;
  alertId: number;
  cardName: string;
  channel: 'in_app' | 'email';
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
}

/** A request the alert contract refuses. The message is safe to show. */
export class AlertInputError extends Error {}

const MAX_CENTS = 1_000_000_000;
const MAX_PPM = 100_000_000;
const MAX_COOLDOWN_MINUTES = 60 * 24 * 30;

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

function centsFrom(input: { thresholdCents?: number; targetPrice?: number }): number | null {
  if (input.thresholdCents != null) return input.thresholdCents;
  if (input.targetPrice != null && input.targetPrice > 0) {
    return pricing.decimalToMinor(input.targetPrice, 2);
  }
  return null;
}

function ppmFrom(input: { thresholdPpm?: number; thresholdPct?: number }): number | null {
  if (input.thresholdPpm != null) return input.thresholdPpm;
  if (input.thresholdPct != null) return Math.round(Math.abs(input.thresholdPct) * 10_000);
  return null;
}

interface RuleFields {
  kind: AlertKind;
  thresholdCents: number | null;
  thresholdPpm: number | null;
  params: AlertParams;
}

/** Checks a rule the way the evaluator needs it. Throws `AlertInputError` with the reason. */
function validateRule(fields: RuleFields): void {
  const { kind, thresholdCents, thresholdPpm, params } = fields;
  if (kind === 'above' || kind === 'below' || kind === 'landed_ask') {
    if (!isInt(thresholdCents, 1, MAX_CENTS)) {
      throw new AlertInputError('Enter a price above $0.00.');
    }
  }
  if (kind === 'percent_change' || kind === 'psa_premium') {
    if (!isInt(thresholdPpm, 1, MAX_PPM)) {
      throw new AlertInputError('Enter a percentage above 0.');
    }
  }
  if (kind === 'landed_ask') {
    if (!isInt(params.shippingCents, 0, MAX_CENTS)) {
      throw new AlertInputError(
        'Enter what shipping costs you. It is never assumed to be free; enter 0 if it is.'
      );
    }
    if (params.taxPpm != null && !isInt(params.taxPpm, 0, 250_000)) {
      throw new AlertInputError('Sales tax must be between 0% and 25%.');
    }
  }
  if (kind === 'saved_search' && (params.query ?? '').trim().length < 2) {
    throw new AlertInputError('A saved search needs at least two characters.');
  }
}

function paramsFor(kind: AlertKind, input: CreateAlertInput | UpdateAlertInput): AlertParams {
  const params: AlertParams = {};
  if (kind === 'percent_change' && input.direction) params.direction = input.direction;
  if (kind === 'landed_ask') {
    if (input.shippingCents != null) params.shippingCents = input.shippingCents;
    if (input.taxPpm != null) params.taxPpm = input.taxPpm;
  }
  if (kind === 'saved_search' && 'query' in input) {
    if (input.query != null) params.query = input.query.trim();
    if (input.setId) params.setId = input.setId;
  }
  return params;
}

const stableJson = (params: AlertParams): string | null => {
  const keys = Object.keys(params).sort() as Array<keyof AlertParams>;
  if (keys.length === 0) return null;
  return JSON.stringify(Object.fromEntries(keys.map((key) => [key, params[key]])));
};

export interface AlertServiceDeps {
  now: () => Date;
  source: AlertSource;
  mail: MailSender;
}

export class AlertService {
  private db: Database;
  private initialized = false;
  private deps: AlertServiceDeps;

  constructor(db: Database, deps: Partial<AlertServiceDeps> = {}) {
    this.db = db;
    this.deps = {
      now: deps.now ?? (() => new Date()),
      source:
        deps.source ??
        createAlertSource({
          search: (game, query, setId) => searchCatalog(db, game, query, setId),
        }),
      mail: deps.mail ?? sendEmail,
    };
  }

  private get engine(): AlertEngineDeps {
    return { db: this.db, ...this.deps };
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;
    // Schema is owned by migrations — only ensure indexes exist.
    await runDb(this.db, `CREATE INDEX IF NOT EXISTS idx_alerts_user ON price_alerts(user_id)`);
    await runDb(this.db, `CREATE INDEX IF NOT EXISTS idx_alerts_card ON price_alerts(card_id)`);
    await runDb(this.db, `CREATE INDEX IF NOT EXISTS idx_alerts_active ON price_alerts(is_active)`);
  }

  private async view(row: AlertRow): Promise<AlertView> {
    const record = decodeAlertRow(row);
    const stateRow = await getDbRow<{
      state_json: string;
      last_checked_at: string | null;
      last_reason: string | null;
    }>(
      this.db,
      'SELECT state_json, last_checked_at, last_reason FROM alert_state WHERE alert_id = ?',
      [row.id]
    );
    let status: AlertStatusView | null = null;
    if (stateRow) {
      try {
        const state = JSON.parse(stateRow.state_json) as AlertState;
        status = {
          phase: state.phase,
          lastReason: stateRow.last_reason,
          lastCheckedAt: stateRow.last_checked_at,
          previous: state.previous,
          baseline: state.baseline,
          lastFiredAt: state.lastFiredAt,
          cooldownUntil: state.cooldownUntil,
          metWithoutCrossing: state.metWithoutCrossing,
        };
      } catch {
        status = null;
      }
    }
    return {
      id: row.id,
      user_id: row.user_id,
      card_id: row.card_id,
      card_name: row.card_name,
      target_price: row.target_price ?? 0,
      condition: row.condition,
      alert_type: (row.alert_type ?? 'price_threshold') as AlertType,
      threshold_pct: row.threshold_pct,
      baseline_price: row.baseline_price,
      metadata_json: row.metadata_json,
      is_active: record.isActive,
      created_at: row.created_at,
      triggered_at: row.triggered_at,
      game: record.game,
      finish: record.finish,
      kind: record.kind,
      threshold_cents: record.rule.thresholdCents,
      threshold_ppm: record.rule.thresholdPpm,
      direction: record.kind === 'percent_change' ? record.rule.direction : null,
      shipping_cents: record.params.shippingCents ?? null,
      tax_ppm: record.params.taxPpm ?? null,
      query: record.params.query ?? null,
      set_id: record.params.setId ?? null,
      rule_version: record.rule.version,
      cooldown_minutes: row.cooldown_minutes ?? DEFAULT_COOLDOWN_MINUTES,
      updated_at: row.updated_at,
      description: describeRule(record),
      status,
    };
  }

  private rowFor(alertId: number, userId: number): Promise<AlertRow | undefined> {
    return getDbRow<AlertRow>(this.db, 'SELECT * FROM price_alerts WHERE id = ? AND user_id = ?', [
      alertId,
      userId,
    ]);
  }

  /** Reads the current observation once so a new or edited alert knows where it starts. */
  private async settle(alertId: number, userId: number): Promise<AlertEvaluationResult | null> {
    try {
      const [record] = await loadAlerts(this.db, { alertId, userId, activeOnly: true });
      return record ? await evaluateOne(this.engine, record) : null;
    } catch (error) {
      logger.warn('Alert could not be read at save time', {
        alertId,
        error: (error as Error).message,
      });
      return null;
    }
  }

  /**
   * Creates an alert for one user and one exact print. Sending the same rule
   * again (a double tap, a second device) returns the alert already stored.
   */
  async createAlert(
    userId: number,
    input: CreateAlertInput
  ): Promise<{ alert: AlertView; created: boolean; resumed: boolean }> {
    const kind =
      input.kind ??
      kindOfRow(input.alertType ?? 'price_threshold', input.condition ?? 'above') ??
      null;
    if (!kind || !ALERT_KINDS.includes(kind)) {
      throw new AlertInputError(
        'This alert type is not available: there is no trading-volume or category feed to evaluate it against.'
      );
    }
    const usesCents = kind === 'above' || kind === 'below' || kind === 'landed_ask';
    const usesPpm = kind === 'percent_change' || kind === 'psa_premium';
    const thresholdCents = usesCents ? centsFrom(input) : null;
    const thresholdPpm = usesPpm ? ppmFrom(input) : null;
    const params = paramsFor(kind, input);
    if (kind === 'percent_change' && !params.direction) {
      params.direction = input.condition === 'below' ? 'down' : input.condition ? 'up' : 'either';
    }
    validateRule({ kind, thresholdCents, thresholdPpm, params });
    if (input.cooldownMinutes != null && !isInt(input.cooldownMinutes, 0, MAX_COOLDOWN_MINUTES)) {
      throw new AlertInputError('The quiet period must be between 0 minutes and 30 days.');
    }

    const game: AlertGame = input.game === 'onepiece' ? 'onepiece' : 'pokemon';
    const finish = input.finish && input.finish.trim() !== '' ? input.finish.trim() : null;
    const legacyType = legacyTypeFor(kind);
    const condition: AlertCondition =
      kind === 'above'
        ? 'above'
        : kind === 'below' || kind === 'landed_ask'
          ? 'below'
          : (input.condition ?? 'above');
    const paramsJson = stableJson(params);

    const existing = await getDbRow<AlertRow>(
      this.db,
      `SELECT * FROM price_alerts
        WHERE user_id = ? AND game = ? AND card_id = ? AND IFNULL(finish, '') = ?
          AND alert_type = ? AND condition = ?
          AND IFNULL(threshold_cents, -1) = ? AND IFNULL(threshold_ppm, -1) = ?
          AND IFNULL(params_json, '') = ?
        ORDER BY id LIMIT 1`,
      [
        userId,
        game,
        input.cardId,
        finish ?? '',
        legacyType,
        condition,
        thresholdCents ?? -1,
        thresholdPpm ?? -1,
        paramsJson ?? '',
      ]
    );
    if (existing) {
      // Asking again for a rule that is paused means "watch this": a paused copy
      // returned as if it were working would never fire.
      if (!decodeAlertRow(existing).isActive) {
        await this.toggleAlert(existing.id, userId, true);
        const resumed = (await this.rowFor(existing.id, userId)) as AlertRow;
        return { alert: await this.view(resumed), created: false, resumed: true };
      }
      return { alert: await this.view(existing), created: false, resumed: false };
    }

    const nowIso = this.deps.now().toISOString();
    const { lastID } = await runDb(
      this.db,
      `INSERT INTO price_alerts
         (user_id, card_id, card_name, target_price, condition, alert_type, threshold_pct,
          baseline_price, metadata_json, game, finish, threshold_cents, threshold_ppm, params_json,
          rule_version, cooldown_minutes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [
        userId,
        input.cardId,
        input.cardName,
        thresholdCents != null ? thresholdCents / 100 : 0,
        condition,
        legacyType,
        thresholdPpm != null ? thresholdPpm / 10_000 : null,
        input.baselinePrice ?? null,
        input.metadata ? JSON.stringify(input.metadata) : null,
        game,
        finish,
        thresholdCents,
        thresholdPpm,
        paramsJson,
        input.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES,
        nowIso,
        nowIso,
      ]
    );
    await this.settle(lastID, userId);
    const row = (await this.rowFor(lastID, userId)) as AlertRow;
    return { alert: await this.view(row), created: true, resumed: false };
  }

  /**
   * Edits a rule. A changed threshold bumps the rule version: the state is
   * re-read under the new line from the observation on record, so the edit
   * cannot fire but a real crossing of the new line afterwards does.
   */
  async updateAlert(
    userId: number,
    alertId: number,
    patch: UpdateAlertInput
  ): Promise<AlertView | null> {
    const row = await this.rowFor(alertId, userId);
    if (!row) return null;
    const record = decodeAlertRow(row);
    if (!record.kind) throw new AlertInputError('This alert type is no longer evaluated.');
    const kind = record.kind;
    const usesCents = kind === 'above' || kind === 'below' || kind === 'landed_ask';
    const usesPpm = kind === 'percent_change' || kind === 'psa_premium';
    const thresholdCents = usesCents ? (centsFrom(patch) ?? record.rule.thresholdCents) : null;
    const thresholdPpm = usesPpm ? (ppmFrom(patch) ?? record.rule.thresholdPpm) : null;
    const params: AlertParams = { ...record.params, ...paramsFor(kind, patch) };
    validateRule({ kind, thresholdCents, thresholdPpm, params });
    if (patch.cooldownMinutes != null && !isInt(patch.cooldownMinutes, 0, MAX_COOLDOWN_MINUTES)) {
      throw new AlertInputError('The quiet period must be between 0 minutes and 30 days.');
    }
    const paramsJson = stableJson(params);
    const ruleChanged =
      thresholdCents !== record.rule.thresholdCents ||
      thresholdPpm !== record.rule.thresholdPpm ||
      paramsJson !== stableJson(record.params);
    const nowIso = this.deps.now().toISOString();
    await runDb(
      this.db,
      `UPDATE price_alerts
          SET threshold_cents = ?, threshold_ppm = ?, params_json = ?,
              target_price = ?, threshold_pct = ?,
              cooldown_minutes = ?, rule_version = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`,
      [
        thresholdCents,
        thresholdPpm,
        paramsJson,
        thresholdCents != null ? thresholdCents / 100 : (row.target_price ?? 0),
        thresholdPpm != null ? thresholdPpm / 10_000 : row.threshold_pct,
        patch.cooldownMinutes ?? row.cooldown_minutes ?? DEFAULT_COOLDOWN_MINUTES,
        record.rule.version + (ruleChanged ? 1 : 0),
        nowIso,
        alertId,
        userId,
      ]
    );
    if (ruleChanged) await this.settle(alertId, userId);
    const updated = (await this.rowFor(alertId, userId)) as AlertRow;
    return this.view(updated);
  }

  async getAlertsByUser(userId: number): Promise<AlertView[]> {
    const rows = await allDbRows<AlertRow>(
      this.db,
      'SELECT * FROM price_alerts WHERE user_id = ? ORDER BY created_at DESC, id DESC',
      [userId]
    );
    return Promise.all(rows.map((row) => this.view(row)));
  }

  async getActiveAlerts(): Promise<AlertRecord[]> {
    return loadAlerts(this.db, { activeOnly: true });
  }

  /** Removes the rule and what the evaluator remembered. Past events stay in the inbox. */
  async deleteAlert(alertId: number, userId: number): Promise<boolean> {
    const removed = await runDb(this.db, 'DELETE FROM price_alerts WHERE id = ? AND user_id = ?', [
      alertId,
      userId,
    ]);
    if (removed.changes === 0) return false;
    await runDb(this.db, 'DELETE FROM alert_state WHERE alert_id = ? AND user_id = ?', [
      alertId,
      userId,
    ]);
    return true;
  }

  /**
   * Pauses or resumes. A resumed alert starts over from the current
   * observation: what happened while it was paused is not a crossing.
   */
  async toggleAlert(alertId: number, userId: number, isActive: boolean): Promise<boolean> {
    const updated = await runDb(
      this.db,
      'UPDATE price_alerts SET is_active = ?, updated_at = ? WHERE id = ? AND user_id = ?',
      [isActive ? 1 : 0, this.deps.now().toISOString(), alertId, userId]
    );
    if (updated.changes === 0) return false;
    const previous = await loadState(this.db, alertId);
    const row = await this.rowFor(alertId, userId);
    if (previous?.lastFiredAt && row) {
      // Starts over but remembers when it last fired, so a crossing after the
      // resume can never reuse the key of an event stored before the pause.
      const fresh: AlertState = {
        ...initialState(decodeAlertRow(row).rule),
        lastFiredAt: previous.lastFiredAt,
      };
      await runDb(
        this.db,
        `UPDATE alert_state SET state_json = ?, last_reason = NULL, updated_at = ?
          WHERE alert_id = ? AND user_id = ?`,
        [JSON.stringify(fresh), this.deps.now().toISOString(), alertId, userId]
      );
    } else {
      await runDb(this.db, 'DELETE FROM alert_state WHERE alert_id = ? AND user_id = ?', [
        alertId,
        userId,
      ]);
    }
    if (isActive) await this.settle(alertId, userId);
    return true;
  }

  /**
   * The inbox behind the bell. Unread crossings of one alert fold into its
   * newest, so a device that was away for a week sees one line per alert.
   */
  async getInbox(userId: number, limit = 50): Promise<Inbox> {
    const rows = await allDbRows<{
      id: number;
      alert_id: number;
      kind: string;
      game: string;
      card_id: string;
      card_name: string;
      finish: string | null;
      fired_at: string;
      read_at: string | null;
      payload_json: string;
    }>(
      this.db,
      `SELECT id, alert_id, kind, game, card_id, card_name, finish, fired_at, read_at, payload_json
         FROM alert_events WHERE user_id = ? ORDER BY fired_at DESC, id DESC LIMIT 500`,
      [userId]
    );
    const items: InboxItem[] = [];
    const unreadByAlert = new Map<number, InboxItem>();
    let unreadEvents = 0;
    for (const row of rows) {
      if (row.read_at == null) {
        unreadEvents += 1;
        const head = unreadByAlert.get(row.alert_id);
        if (head) {
          head.earlierUnread += 1;
          continue;
        }
      }
      const item: InboxItem = {
        eventId: row.id,
        alertId: row.alert_id,
        kind: row.kind,
        game: row.game === 'onepiece' ? 'onepiece' : 'pokemon',
        cardId: row.card_id,
        cardName: row.card_name,
        finish: row.finish,
        firedAt: row.fired_at,
        readAt: row.read_at,
        earlierUnread: 0,
        payload: JSON.parse(row.payload_json) as AlertEventPayload,
      };
      if (row.read_at == null) unreadByAlert.set(row.alert_id, item);
      items.push(item);
    }
    return { items: items.slice(0, limit), unreadCount: unreadByAlert.size, unreadEvents };
  }

  /** Marks one inbox line (and the earlier crossings folded into it) or everything as read. */
  async markRead(userId: number, target: { eventId?: number; all?: boolean }): Promise<number> {
    const nowIso = this.deps.now().toISOString();
    if (target.all) {
      const result = await runDb(
        this.db,
        'UPDATE alert_events SET read_at = ? WHERE user_id = ? AND read_at IS NULL',
        [nowIso, userId]
      );
      return result.changes;
    }
    if (target.eventId == null) return 0;
    const event = await getDbRow<{ alert_id: number }>(
      this.db,
      'SELECT alert_id FROM alert_events WHERE id = ? AND user_id = ?',
      [target.eventId, userId]
    );
    if (!event) return 0;
    const result = await runDb(
      this.db,
      `UPDATE alert_events SET read_at = ?
        WHERE user_id = ? AND alert_id = ? AND id <= ? AND read_at IS NULL`,
      [nowIso, userId, event.alert_id, target.eventId]
    );
    return result.changes;
  }

  async getPreferences(
    userId: number
  ): Promise<{ emailEnabled: boolean; emailAvailable: boolean }> {
    const row = await getDbRow<{ email_enabled: number }>(
      this.db,
      'SELECT email_enabled FROM alert_preferences WHERE user_id = ?',
      [userId]
    );
    return { emailEnabled: row?.email_enabled === 1, emailAvailable: isEmailConfigured() };
  }

  async setPreferences(
    userId: number,
    preferences: { emailEnabled: boolean }
  ): Promise<{ emailEnabled: boolean; emailAvailable: boolean }> {
    if (preferences.emailEnabled && !isEmailConfigured()) {
      throw new AlertInputError('Email is not set up on this server, so alerts stay in the app.');
    }
    await runDb(
      this.db,
      `INSERT INTO alert_preferences (user_id, email_enabled, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         email_enabled = excluded.email_enabled, updated_at = excluded.updated_at`,
      [userId, preferences.emailEnabled ? 1 : 0, this.deps.now().toISOString()]
    );
    return this.getPreferences(userId);
  }

  /** The delivery ledger for one account, newest first. */
  async getDeliveries(userId: number, limit = 100): Promise<DeliveryView[]> {
    const rows = await allDbRows<{
      id: number;
      event_id: number;
      alert_id: number;
      card_name: string;
      channel: DeliveryView['channel'];
      status: DeliveryView['status'];
      attempts: number;
      next_attempt_at: string | null;
      last_error: string | null;
      sent_at: string | null;
      created_at: string;
    }>(
      this.db,
      `SELECT d.id, d.event_id, e.alert_id, e.card_name, d.channel, d.status, d.attempts,
              d.next_attempt_at, d.last_error, d.sent_at, d.created_at
         FROM alert_deliveries d JOIN alert_events e ON e.id = d.event_id
        WHERE d.user_id = ? ORDER BY d.id DESC LIMIT ?`,
      [userId, limit]
    );
    return rows.map((row) => ({
      id: row.id,
      eventId: row.event_id,
      alertId: row.alert_id,
      cardName: row.card_name,
      channel: row.channel,
      status: row.status,
      attempts: row.attempts,
      nextAttemptAt: row.next_attempt_at,
      lastError: row.last_error,
      sentAt: row.sent_at,
      createdAt: row.created_at,
    }));
  }

  /** One evaluation and delivery pass, for everyone or for one account. */
  async evaluate(
    filter: { userId?: number; alertId?: number } = {}
  ): Promise<{ evaluation: AlertRunSummary; delivery: DeliverySummary }> {
    return runAlertCycle(this.engine, filter);
  }

  /** Retries what is due without evaluating anything. */
  async deliver(): Promise<DeliverySummary> {
    return deliverPending(this.engine);
  }

  /**
   * Entry point of the scheduled price job (the name predates the crossing
   * engine). Returns the number of new events.
   */
  async evaluateAllSmartAlertsFromPrices(): Promise<number> {
    const { evaluation, delivery } = await this.evaluate();
    logger.info('Alerts evaluated', {
      evaluated: evaluation.evaluated,
      fired: evaluation.fired,
      held: evaluation.held,
      withoutObservation: evaluation.withoutObservation,
      delivery,
    });
    return evaluation.fired;
  }
}
