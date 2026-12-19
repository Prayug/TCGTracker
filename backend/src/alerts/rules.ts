/**
 * Alert rules as stored in `price_alerts` and as the evaluator reads them.
 * Old rows (dollar target, percent, alert_type) decode into the same shape,
 * so an alert created before the crossing engine keeps its meaning.
 */
import { cost, pricing } from '@tcgtracker/shared';
import {
  DEFAULT_COOLDOWN_MINUTES,
  DEFAULT_REARM_BAND_PPM,
  PPM,
  type AlertKind,
  type AlertObservation,
  type AlertRule,
  type PercentDirection,
} from './evaluator';

export type AlertGame = 'pokemon' | 'onepiece';

export interface AlertParams {
  /** percent_change. */
  direction?: PercentDirection;
  /** landed_ask: what delivery costs the buyer. Never assumed to be free. */
  shippingCents?: number;
  /** landed_ask: sales tax on the price, parts per million. */
  taxPpm?: number;
  /** saved_search. */
  query?: string;
  setId?: string;
}

export interface AlertRow {
  id: number;
  user_id: number;
  card_id: string;
  card_name: string;
  target_price: number | null;
  condition: 'above' | 'below';
  alert_type: string | null;
  threshold_pct: number | null;
  baseline_price: number | null;
  metadata_json: string | null;
  is_active: number | boolean;
  created_at: string;
  triggered_at: string | null;
  game: string | null;
  finish: string | null;
  threshold_cents: number | null;
  threshold_ppm: number | null;
  params_json: string | null;
  rule_version: number | null;
  cooldown_minutes: number | null;
  updated_at: string | null;
}

export interface AlertRecord {
  id: number;
  userId: number;
  game: AlertGame;
  cardId: string;
  cardName: string;
  /** Variant key of the exact print; null means the catalog's default finish. */
  finish: string | null;
  /** null for a stored type that is no longer evaluated (volume, category). */
  kind: AlertKind | null;
  legacyType: string;
  rule: AlertRule;
  params: AlertParams;
  isActive: boolean;
  createdAt: string;
  updatedAt: string | null;
}

function parseParams(raw: string | null): AlertParams {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' ? (value as AlertParams) : {};
  } catch {
    return {};
  }
}

export function kindOfRow(alertType: string | null, condition: string): AlertKind | null {
  switch (alertType ?? 'price_threshold') {
    case 'price_threshold':
      return condition === 'above' ? 'above' : 'below';
    case 'percent_change':
      return 'percent_change';
    case 'graded_premium':
    case 'psa_premium':
      return 'psa_premium';
    case 'landed_ask':
      return 'landed_ask';
    case 'saved_search':
      return 'saved_search';
    default:
      return null;
  }
}

/** The value written to the legacy `alert_type` column for a kind. */
export function legacyTypeFor(kind: AlertKind): string {
  if (kind === 'above' || kind === 'below') return 'price_threshold';
  if (kind === 'psa_premium') return 'graded_premium';
  return kind;
}

export function decodeAlertRow(row: AlertRow): AlertRecord {
  const params = parseParams(row.params_json);
  const kind = kindOfRow(row.alert_type, row.condition);
  const cents =
    row.threshold_cents ??
    (row.target_price != null && row.target_price > 0
      ? pricing.decimalToMinor(row.target_price, 2)
      : null);
  const ppm =
    row.threshold_ppm ??
    (row.threshold_pct != null ? Math.round(Math.abs(row.threshold_pct) * 10_000) : null);
  const direction: PercentDirection =
    params.direction ?? (row.condition === 'below' ? 'down' : 'up');
  return {
    id: row.id,
    userId: row.user_id,
    game: row.game === 'onepiece' ? 'onepiece' : 'pokemon',
    cardId: row.card_id,
    cardName: row.card_name,
    finish: row.finish && row.finish.trim() !== '' ? row.finish : null,
    kind,
    legacyType: row.alert_type ?? 'price_threshold',
    rule: {
      kind: kind ?? 'above',
      version: row.rule_version ?? 1,
      thresholdCents: cents,
      thresholdPpm: ppm,
      direction,
      cooldownMs: (row.cooldown_minutes ?? DEFAULT_COOLDOWN_MINUTES) * 60_000,
      rearmBandPpm: DEFAULT_REARM_BAND_PPM,
    },
    params,
    isActive: row.is_active === 1 || row.is_active === true,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** "12.5%" from ppm, without a float deciding the digits. */
export function formatPpm(ppm: number): string {
  const sign = ppm < 0 ? '-' : '';
  const hundredths = Math.round(Math.abs(ppm) / (PPM / 10_000));
  const whole = Math.floor(hundredths / 100);
  const fraction = hundredths % 100;
  if (fraction === 0) return `${sign}${whole}%`;
  const text = String(fraction).padStart(2, '0').replace(/0$/, '');
  return `${sign}${whole}.${text}%`;
}

export function formatValue(value: number, unit: AlertObservation['unit']): string {
  if (unit === 'cents') return cost.formatCents(value);
  if (unit === 'ppm') return formatPpm(value);
  return `${value} ${value === 1 ? 'match' : 'matches'}`;
}

/** The rule in the collector's words: "Falls to $100.00 or less". */
export function describeRule(record: Pick<AlertRecord, 'kind' | 'rule' | 'params'>): string {
  const { rule, params } = record;
  const cents = rule.thresholdCents != null ? cost.formatCents(rule.thresholdCents) : null;
  const percent = rule.thresholdPpm != null ? formatPpm(rule.thresholdPpm) : null;
  switch (record.kind) {
    case 'above':
      return cents ? `Rises to ${cents} or more` : 'Rises to a price not yet set';
    case 'below':
      return cents ? `Falls to ${cents} or less` : 'Falls to a price not yet set';
    case 'landed_ask':
      return cents
        ? `Lowest listing delivered for ${cents} or less`
        : 'Lowest listing delivered for a price not yet set';
    case 'percent_change': {
      const verb =
        rule.direction === 'up' ? 'Rises' : rule.direction === 'down' ? 'Falls' : 'Moves';
      return percent ? `${verb} ${percent} from the last alert price` : `${verb} by a set percent`;
    }
    case 'psa_premium':
      return percent
        ? `PSA 10 guide is ${percent} or more above the raw price`
        : 'PSA 10 premium over raw reaches a set percent';
    case 'saved_search':
      return params.query
        ? `A new print matches "${params.query}"${params.setId ? ` in ${params.setId}` : ''}`
        : 'A new print matches a saved search';
    default:
      return 'This alert type is no longer evaluated';
  }
}
