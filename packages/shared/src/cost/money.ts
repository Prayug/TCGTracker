/**
 * Money primitives for the cost engine.
 *
 * Every amount inside the engine is an integer number of cents and every rate
 * is an integer number of parts per million. Floating point only appears at
 * the two boundaries: `toCents` on the way in and `fromCents` on the way out.
 * Each rounding step names its mode.
 */

/** Integer cents. */
export type Cents = number;

/** A rate in parts per million: 13.25% is 132_500. */
export type RatePpm = number;

export const PPM = 1_000_000;

/**
 * - `half-up`: ties move away from zero (the usual invoice rounding)
 * - `half-even`: ties move to the even neighbour
 * - `floor` / `ceil`: toward negative / positive infinity
 */
export type RoundingMode = 'half-up' | 'half-even' | 'floor' | 'ceil';

function assertSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${name} must be a safe integer, got ${value}`);
  }
}

/** Integer division with a named rounding mode. Exact for safe integers. */
export function divRound(numerator: number, denominator: number, mode: RoundingMode): number {
  assertSafeInteger(numerator, 'numerator');
  assertSafeInteger(denominator, 'denominator');
  if (denominator <= 0) throw new RangeError('denominator must be positive');
  const remainder = numerator % denominator;
  const truncated = (numerator - remainder) / denominator;
  if (remainder === 0) return truncated === 0 ? 0 : truncated;
  const sign = numerator < 0 ? -1 : 1;
  const twice = Math.abs(remainder) * 2;
  let out: number;
  switch (mode) {
    case 'floor':
      out = sign < 0 ? truncated - 1 : truncated;
      break;
    case 'ceil':
      out = sign < 0 ? truncated : truncated + 1;
      break;
    case 'half-even':
      if (twice > denominator) out = truncated + sign;
      else if (twice < denominator) out = truncated;
      else out = truncated % 2 === 0 ? truncated : truncated + sign;
      break;
    case 'half-up':
    default:
      out = twice >= denominator ? truncated + sign : truncated;
      break;
  }
  return out === 0 ? 0 : out;
}

/** Digits of a fixed-point decimal string as one integer: "1.005000" is 1005000. */
function fixedDigits(value: number, decimals: number): number {
  return Number(value.toFixed(decimals).replace('.', ''));
}

/**
 * Dollars to integer cents. The input is read to the nearest millionth of a
 * dollar first, so 1.005 is 100.5 cents and not 100.49999999999999, then
 * rounded to a cent by `mode`.
 */
export function toCents(dollars: number, mode: RoundingMode = 'half-up'): Cents {
  if (!Number.isFinite(dollars)) throw new RangeError(`amount must be finite, got ${dollars}`);
  if (Math.abs(dollars) > 9_000_000_000) throw new RangeError('amount is out of range');
  return divRound(fixedDigits(dollars, 6), 10_000, mode);
}

/**
 * Largest dollar amount the engine's callers should hand it: $10,000,000.
 * Above this the exact integer products the engine relies on can overflow,
 * and it throws rather than lose cents.
 */
export const MAX_WORKABLE_DOLLARS = 10_000_000;

/** Whether a dollar figure is a finite amount inside the engine's exact range. */
export function isWorkableDollars(dollars: unknown): dollars is number {
  return (
    typeof dollars === 'number' &&
    Number.isFinite(dollars) &&
    Math.abs(dollars) <= MAX_WORKABLE_DOLLARS
  );
}

/** `toCents` for optional inputs: anything that is not a finite number stays unknown. */
export function toCentsOrNull(dollars: unknown, mode: RoundingMode = 'half-up'): Cents | null {
  if (typeof dollars !== 'number' || !Number.isFinite(dollars)) return null;
  return toCents(dollars, mode);
}

export function fromCents(cents: Cents): number {
  return cents / 100;
}

export function fromCentsOrNull(cents: Cents | null | undefined): number | null {
  return cents == null ? null : cents / 100;
}

/** A fraction (0.1325) as parts per million, rounded half-up to one millionth. */
export function rateFromFraction(fraction: number): RatePpm {
  if (!Number.isFinite(fraction)) throw new RangeError(`rate must be finite, got ${fraction}`);
  return divRound(fixedDigits(fraction, 9), 1_000, 'half-up');
}

/** A percentage (13.25) as parts per million, rounded half-up to one millionth. */
export function rateFromPercent(percent: number): RatePpm {
  if (!Number.isFinite(percent)) throw new RangeError(`rate must be finite, got ${percent}`);
  return divRound(fixedDigits(percent, 7), 1_000, 'half-up');
}

export function rateToFraction(ppm: RatePpm): number {
  return ppm / PPM;
}

/** `cents x rate`, rounded to a cent by `mode`. */
export function applyRate(cents: Cents, ppm: RatePpm, mode: RoundingMode = 'half-up'): Cents {
  assertSafeInteger(cents, 'cents');
  assertSafeInteger(ppm, 'rate');
  return divRound(cents * ppm, PPM, mode);
}

export function assertCents(value: number, name: string): void {
  assertSafeInteger(value, name);
}

export function assertNonNegativeCents(value: number, name: string): void {
  assertSafeInteger(value, name);
  if (value < 0) throw new RangeError(`${name} cannot be negative`);
}

/** Rates the engine accepts for fees and taxes: 0% up to, not including, 100%. */
export function assertFeeRate(ppm: number, name: string): void {
  assertSafeInteger(ppm, name);
  if (ppm < 0 || ppm >= PPM) throw new RangeError(`${name} must be from 0% up to under 100%`);
}

/**
 * Split `total` across `weights` so the parts sum to `total` exactly.
 * Largest-remainder method: every part gets its floor share, then the leftover
 * cents go one each to the largest fractional remainders, earliest index first
 * on ties. All-zero weights split equally.
 */
export function allocate(total: Cents, weights: readonly number[]): Cents[] {
  assertNonNegativeCents(total, 'total');
  if (weights.length === 0) {
    if (total !== 0) throw new RangeError('cannot allocate a non-zero total across nothing');
    return [];
  }
  weights.forEach((w, i) => assertNonNegativeCents(w, `weights[${i}]`));
  const sum = weights.reduce((s, w) => s + w, 0);
  const effective = sum === 0 ? weights.map(() => 1) : weights;
  const effectiveSum = sum === 0 ? weights.length : sum;
  assertSafeInteger(total * Math.max(...effective), 'total x weight');

  const shares = effective.map((w) => divRound(total * w, effectiveSum, 'floor'));
  const order = effective
    .map((w, i) => ({ i, rem: (total * w) % effectiveSum }))
    .sort((a, b) => b.rem - a.rem || a.i - b.i);
  let leftover = total - shares.reduce((s, v) => s + v, 0);
  for (let k = 0; leftover > 0; k += 1, leftover -= 1) {
    shares[order[k % order.length].i] += 1;
  }
  return shares;
}

/** Greatest common divisor of two integers, always non-negative. */
export function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    [x, y] = [y, x % y];
  }
  return x;
}

/** `$1,234.50`, `-$9.00`. Display only; never parse this back. */
export function formatCents(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}$${whole}.${frac}`;
}
