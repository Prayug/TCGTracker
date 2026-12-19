/**
 * Calculators and canonical renderings for facts.
 *
 * Every dollar, percent, date and count a reader sees starts here. Money is
 * integer cents; an input that is not known yields `null`, never zero.
 */
import { cost } from '@tcgtracker/shared';
import type {
  CountFact,
  DateFact,
  Direction,
  Fact,
  LabelFact,
  MoneyFact,
  PercentFact,
  ProbabilityFact,
  RatioFact,
  ScoreFact,
} from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

function directionOf(n: number): Direction {
  if (n > 0) return 'up';
  if (n < 0) return 'down';
  return 'flat';
}

/** Rounds half away from zero at `decimals`, without float drift on .5 cases. */
export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = Math.abs(value) * factor;
  const rounded = Math.round(Number(scaled.toFixed(6)));
  const out = (Math.sign(value) * rounded) / factor;
  return Object.is(out, -0) ? 0 : out;
}

export function moneyFact(key: string, label: string, cents: number | null): MoneyFact | null {
  if (cents == null || !Number.isInteger(cents)) return null;
  return { kind: 'money', key, label, cents };
}

/** Dollars from an upstream float column. Non-positive prices are unknown, not $0. */
export function priceFactFromDollars(
  key: string,
  label: string,
  dollars: number | null | undefined
): MoneyFact | null {
  const cents = cost.toCentsOrNull(dollars);
  if (cents == null || cents <= 0) return null;
  return { kind: 'money', key, label, cents };
}

export function moneyDeltaFact(
  key: string,
  label: string,
  fromCents: number | null,
  toCents: number | null
): MoneyFact | null {
  if (fromCents == null || toCents == null) return null;
  const delta = toCents - fromCents;
  return { kind: 'money', key, label, cents: delta, direction: directionOf(delta) };
}

/** Percent change between two cent amounts. Unknown when the base is not positive. */
export function pctChangeFact(
  key: string,
  label: string,
  fromCents: number | null,
  toCents: number | null,
  decimals = 1
): PercentFact | null {
  if (fromCents == null || toCents == null || fromCents <= 0) return null;
  const value = roundTo(((toCents - fromCents) * 100) / fromCents, decimals);
  return { kind: 'percent', key, label, value, decimals, signed: true };
}

/** A signed return expressed as a fraction (0.124 is +12.4%). */
export function returnFact(
  key: string,
  label: string,
  fraction: number | null | undefined,
  decimals = 1
): PercentFact | null {
  if (fraction == null || !Number.isFinite(fraction)) return null;
  return {
    kind: 'percent',
    key,
    label,
    value: roundTo(fraction * 100, decimals),
    decimals,
    signed: true,
  };
}

export function shareFact(
  key: string,
  label: string,
  part: number,
  whole: number,
  decimals = 0
): PercentFact | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null;
  return {
    kind: 'percent',
    key,
    label,
    value: roundTo((part * 100) / whole, decimals),
    decimals,
    signed: false,
  };
}

/** A price after applying a return, in cents. */
export function projectedPriceFact(
  key: string,
  label: string,
  cents: number | null,
  fraction: number | null | undefined
): MoneyFact | null {
  if (cents == null || fraction == null || !Number.isFinite(fraction)) return null;
  return { kind: 'money', key, label, cents: Math.round(cents * (1 + fraction)) };
}

export function probabilityFact(
  key: string,
  label: string,
  probability: number | null | undefined,
  decimals = 0
): ProbabilityFact | null {
  if (probability == null || !Number.isFinite(probability)) return null;
  if (probability < 0 || probability > 1) return null;
  return { kind: 'probability', key, label, value: roundTo(probability * 100, decimals), decimals };
}

export function countFact(
  key: string,
  label: string,
  value: number | null | undefined,
  unit?: string
): CountFact | null {
  if (value == null || !Number.isFinite(value)) return null;
  return { kind: 'count', key, label, value, unit };
}

export function scoreFact(
  key: string,
  label: string,
  value: number | null | undefined,
  outOf: number
): ScoreFact | null {
  if (value == null || !Number.isFinite(value)) return null;
  return { kind: 'score', key, label, value: roundTo(value, 0), outOf };
}

/** Accepts `YYYY-MM-DD`, an ISO timestamp or SQLite's `YYYY-MM-DD HH:MM:SS`. */
export function toIsoDay(input: string | null | undefined): string | null {
  if (!input) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(input.trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const probe = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (
    probe.getUTCFullYear() !== Number(y) ||
    probe.getUTCMonth() !== Number(m) - 1 ||
    probe.getUTCDate() !== Number(d)
  ) {
    return null;
  }
  return `${y}-${m}-${d}`;
}

export function dateFact(
  key: string,
  label: string,
  input: string | null | undefined
): DateFact | null {
  const iso = toIsoDay(input);
  return iso ? { kind: 'date', key, label, iso } : null;
}

export function daysBetween(fromIsoDay: string, toIsoDay_: string): number {
  return Math.round(
    (Date.parse(`${toIsoDay_}T00:00:00Z`) - Date.parse(`${fromIsoDay}T00:00:00Z`)) / DAY_MS
  );
}

export function daysBetweenFact(
  key: string,
  label: string,
  from: string | null | undefined,
  to: string | null | undefined
): CountFact | null {
  const a = toIsoDay(from);
  const b = toIsoDay(to);
  if (!a || !b) return null;
  return { kind: 'count', key, label, value: daysBetween(a, b), unit: 'days' };
}

export function ratioFact(
  key: string,
  label: string,
  numerator: number | null,
  denominator: number | null,
  decimals = 1
): RatioFact | null {
  if (numerator == null || denominator == null || denominator <= 0) return null;
  return { kind: 'ratio', key, label, value: roundTo(numerator / denominator, decimals), decimals };
}

export function labelFact(
  key: string,
  label: string,
  value: string | null | undefined
): LabelFact | null {
  const trimmed = value?.trim();
  return trimmed ? { kind: 'label', key, label, value: trimmed } : null;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function formatIsoDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function formatSignedPercent(value: number, decimals: number): string {
  const body = Math.abs(value).toFixed(decimals);
  if (value > 0) return `+${body}%`;
  if (value < 0) return `-${body}%`;
  return `${body}%`;
}

/** The one way a fact is written, for prompts, deterministic copy and the UI. */
export function displayFact(fact: Fact): string {
  switch (fact.kind) {
    case 'money': {
      if (fact.direction && fact.cents > 0) return `+${cost.formatCents(fact.cents)}`;
      return cost.formatCents(fact.cents);
    }
    case 'percent':
      return fact.signed
        ? formatSignedPercent(fact.value, fact.decimals)
        : `${fact.value.toFixed(fact.decimals)}%`;
    case 'probability':
      return `${fact.value.toFixed(fact.decimals)}%`;
    case 'count':
      return fact.unit ? `${fact.value} ${fact.unit}` : String(fact.value);
    case 'score':
      return `${fact.value} out of ${fact.outOf}`;
    case 'date':
      return formatIsoDay(fact.iso);
    case 'ratio':
      return `${fact.value.toFixed(fact.decimals)}x`;
    case 'label':
      return fact.value;
  }
}

export function factDirection(fact: Fact): Direction | null {
  if (fact.kind === 'money') return fact.direction ?? null;
  if (fact.kind === 'percent' && fact.signed) return directionOf(fact.value);
  return null;
}

export function compact<T>(items: Array<T | null | undefined>): T[] {
  return items.filter((item): item is T => item != null);
}
