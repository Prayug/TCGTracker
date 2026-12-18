/**
 * Words for alert readings and states. Pure: the clock and the time zone are
 * passed in, so tests and screenshots agree.
 */
import { money, shortDate } from '../../components/exchange/rangeMath';
import type { AlertObservation, AlertStatus } from '../../services/alertService';

/** "12.5%" from parts per million, without a float deciding the digits. */
export function percentFromPpm(ppm: number): string {
  const sign = ppm < 0 ? '-' : '';
  const hundredths = Math.round(Math.abs(ppm) / 100);
  const whole = Math.floor(hundredths / 100);
  const fraction = hundredths % 100;
  if (fraction === 0) return `${sign}${whole}%`;
  return `${sign}${whole}.${String(fraction).padStart(2, '0').replace(/0$/, '')}%`;
}

export function readingValue(observation: Pick<AlertObservation, 'value' | 'unit'>): string {
  if (observation.unit === 'cents') return money(observation.value);
  if (observation.unit === 'ppm') return `${percentFromPpm(observation.value)} premium`;
  return `${observation.value} ${observation.value === 1 ? 'match' : 'matches'}`;
}

/** "$90.00 on Dec 1". */
export function readingOn(observation: AlertObservation): string {
  return `${readingValue(observation)} on ${shortDate(observation.observedDay)}`;
}

/** "Dec 2, 8:00 PM" in the given time zone (the viewer's by default). */
export function fireTime(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  });
}

/**
 * Where an alert stands, in a sentence: what it last compared, or why there
 * was nothing it could compare. Never implies a price that was not observed.
 */
export function statusLine(status: AlertStatus | null | undefined): string {
  if (!status) return 'Not checked yet. Alerts are checked after each price update.';
  const reason = status.lastReason ?? '';
  const [code, detail] = reason.split(/:(.*)/s);
  switch (code) {
    case 'stale':
      return detail
        ? `Waiting for a fresh price; the newest is from ${shortDate(detail)}.`
        : 'Waiting for a fresh price.';
    case 'carried_forward':
      return 'Waiting: the latest row repeats an older price, so it cannot fire.';
    case 'no_observation':
      return 'No eligible price yet for this print.';
    case 'unknown_print':
      return 'This exact print could not be priced.';
    case 'incomplete_rule':
      return 'This alert needs more detail before it can fire.';
    case 'too_broad':
      return 'The search matches too many prints. Narrow it to get alerts.';
    case 'unsupported_kind':
      return 'This alert type is no longer checked.';
    case 'source_error':
      return 'The last price check failed. It runs again after the next update.';
    default:
      break;
  }
  if (status.phase === 'pending') {
    return 'Crossed during the quiet period. It fires when that ends, if it still holds.';
  }
  if (status.phase === 'fired') {
    return status.metWithoutCrossing
      ? 'Already past the line when set. It fires after the price moves back and crosses again.'
      : 'Fired. It rearms once the price moves back past the line.';
  }
  return 'Watching for a crossing.';
}
