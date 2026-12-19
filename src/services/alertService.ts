import axios from 'axios';
import { buildApiUrl } from '../config/env';
import '../config/apiClient';

export type ServerAlertType =
  | 'price_threshold'
  | 'percent_change'
  | 'volume_drop'
  | 'category_change'
  | 'graded_premium'
  | 'landed_ask'
  | 'saved_search';

/** What the alert engine evaluates. */
export type AlertKind =
  | 'above'
  | 'below'
  | 'percent_change'
  | 'landed_ask'
  | 'psa_premium'
  | 'saved_search';

export type AlertGame = 'pokemon' | 'onepiece';

/** One eligible reading the engine compared: cents, ppm (premium) or a match count. */
export interface AlertObservation {
  key: string;
  value: number;
  unit: 'cents' | 'ppm' | 'matches';
  observedDay: string;
  /** The price basis in words, ending with the policy ("..., Alert policy"). */
  basis: string;
  traceRef: string | null;
  parts?: Array<{
    label: string;
    value: number;
    unit: AlertObservation['unit'];
    observedDay?: string;
  }>;
}

export interface AlertStatus {
  phase: 'new' | 'armed' | 'pending' | 'fired';
  lastReason: string | null;
  lastCheckedAt: string | null;
  /** The previous eligible observation. */
  previous: AlertObservation | null;
  baseline: AlertObservation | null;
  lastFiredAt: string | null;
  cooldownUntil: string | null;
  metWithoutCrossing: boolean;
}

export interface PriceAlert {
  id: number;
  user_id: number;
  card_id: string;
  card_name: string;
  target_price: number;
  condition: 'above' | 'below';
  alert_type?: ServerAlertType;
  threshold_pct?: number | null;
  baseline_price?: number | null;
  metadata_json?: string | null;
  is_active: boolean;
  created_at: string;
  triggered_at?: string | null;
  // The crossing engine's view of the rule (absent from very old servers).
  game?: AlertGame;
  finish?: string | null;
  kind?: AlertKind | null;
  threshold_cents?: number | null;
  threshold_ppm?: number | null;
  direction?: 'up' | 'down' | 'either' | null;
  rule_version?: number;
  cooldown_minutes?: number;
  /** The rule in words: "Falls to $100.00 or less". */
  description?: string;
  status?: AlertStatus | null;
}

export interface CreateAlertOptions {
  alertType?: ServerAlertType;
  thresholdPct?: number;
  baselinePrice?: number;
  metadata?: Record<string, unknown>;
  /** The print's game. Omitted, the server assumes Pokemon. */
  game?: AlertGame;
  /** Variant key of the exact print; omitted, the catalog's default finish. */
  finish?: string | null;
}

/** A rule on one exact print, in integer cents or parts per million. */
export interface AlertRuleInput {
  cardId: string;
  cardName: string;
  game: AlertGame;
  /** Variant key of the exact print; null for the catalog's default finish. */
  finish?: string | null;
  kind: AlertKind;
  thresholdCents?: number;
  thresholdPpm?: number;
  direction?: 'up' | 'down' | 'either';
  shippingCents?: number;
  taxPpm?: number;
  query?: string;
  setId?: string;
  cooldownMinutes?: number;
}

export interface AlertEventPayload {
  rule: {
    kind: string;
    description: string;
    thresholdCents: number | null;
    thresholdPpm: number | null;
    version: number;
  };
  observation: AlertObservation;
  previous: AlertObservation | null;
  baseline: AlertObservation | null;
  changePpm: number | null;
  newMatches: string[] | null;
  newMatchCount: number | null;
  firedAt: string;
}

export interface AlertInboxItem {
  eventId: number;
  alertId: number;
  kind: string;
  game: AlertGame;
  cardId: string;
  cardName: string;
  finish: string | null;
  firedAt: string;
  readAt: string | null;
  /** Unread crossings of the same alert folded into this line. */
  earlierUnread: number;
  payload: AlertEventPayload;
}

export interface AlertInbox {
  items: AlertInboxItem[];
  /** Alerts with something unread (one per alert, however often it fired). */
  unreadCount: number;
  unreadEvents: number;
}

export interface AlertPreferences {
  emailEnabled: boolean;
  emailAvailable: boolean;
}

/** The server's refusal message when it is safe to show, otherwise null. */
export function alertErrorMessage(error: unknown): string | null {
  if (axios.isAxiosError(error)) {
    const message = (error.response?.data as { error?: unknown } | undefined)?.error;
    if (typeof message === 'string' && error.response?.status === 400) return message;
  }
  return null;
}

class AlertServiceFrontend {
  async getAlerts(): Promise<PriceAlert[]> {
    const response = await axios.get<{ alerts: PriceAlert[] }>(buildApiUrl('/api/alerts'));
    return response.data.alerts;
  }

  /** Legacy shape: a dollar target and a condition. Prefer `createRule`. */
  async createAlert(
    cardId: string,
    cardName: string,
    targetPrice: number,
    condition: 'above' | 'below',
    options?: CreateAlertOptions
  ): Promise<PriceAlert> {
    const response = await axios.post<{ alert: PriceAlert }>(buildApiUrl('/api/alerts'), {
      cardId,
      cardName,
      targetPrice,
      condition,
      alertType: options?.alertType,
      thresholdPct: options?.thresholdPct,
      baselinePrice: options?.baselinePrice,
      metadata: options?.metadata,
      game: options?.game,
      finish: options?.finish,
    });
    return response.data.alert;
  }

  /**
   * Creates (or returns the identical existing) alert; `created` is false for a
   * repeat, and `resumed` is true when that repeat had been paused and is on again.
   */
  async createRule(
    input: AlertRuleInput
  ): Promise<{ alert: PriceAlert; created: boolean; resumed: boolean }> {
    const response = await axios.post<{ alert: PriceAlert; created: boolean; resumed?: boolean }>(
      buildApiUrl('/api/alerts'),
      input
    );
    return { ...response.data, resumed: response.data.resumed === true };
  }

  async updateRule(
    alertId: number,
    patch: Pick<AlertRuleInput, 'thresholdCents' | 'thresholdPpm' | 'direction' | 'cooldownMinutes'>
  ): Promise<PriceAlert> {
    const response = await axios.patch<{ alert: PriceAlert }>(
      buildApiUrl(`/api/alerts/${alertId}`),
      patch
    );
    return response.data.alert;
  }

  async deleteAlert(alertId: number): Promise<void> {
    await axios.delete(buildApiUrl(`/api/alerts/${alertId}`));
  }

  async toggleAlert(alertId: number, isActive: boolean): Promise<void> {
    await axios.put(buildApiUrl(`/api/alerts/${alertId}/toggle`), { isActive });
  }

  async getInbox(): Promise<AlertInbox> {
    const response = await axios.get<AlertInbox>(buildApiUrl('/api/alerts/inbox'));
    return response.data;
  }

  /** Marks one inbox line (with the crossings folded into it) or everything as read. */
  async markRead(target: { eventId: number } | { all: true }): Promise<AlertInbox> {
    const response = await axios.post<{ marked: number; inbox: AlertInbox }>(
      buildApiUrl('/api/alerts/inbox/read'),
      target
    );
    return response.data.inbox;
  }

  async getPreferences(): Promise<AlertPreferences> {
    const response = await axios.get<AlertPreferences>(buildApiUrl('/api/alerts/preferences'));
    return response.data;
  }

  async setPreferences(preferences: { emailEnabled: boolean }): Promise<AlertPreferences> {
    const response = await axios.put<AlertPreferences>(
      buildApiUrl('/api/alerts/preferences'),
      preferences
    );
    return response.data;
  }
}

export const alertServiceFrontend = new AlertServiceFrontend();
