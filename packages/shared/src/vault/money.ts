/** Largest amount the contract accepts: $1,000,000,000.00, far inside the safe-integer range. */
export const MAX_CENTS = 100_000_000_000;

export function isCents(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_CENTS
  );
}

/**
 * Convert a dollar amount held as a float (legacy storage) to integer cents.
 * Returns `null` for anything that is not a finite, non-negative amount.
 * Rounds half up on the decimal digits rather than on the binary value, so
 * 1.005 becomes 101 cents.
 */
export function dollarsToCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  // Twelve significant digits are exact for any float below MAX_CENTS / 100.
  const cents = parseMoneyToCents(value.toFixed(8));
  return cents != null && cents <= MAX_CENTS ? cents : null;
}

/**
 * Parse a typed decimal amount ("40", "40.5", "$1,240.10") to integer cents
 * without going through a float. Returns `null` when the text is not an
 * amount; a blank is not zero.
 */
export function parseMoneyToCents(text: string): number | null {
  const cleaned = text.trim().replace(/^\$/, '').replace(/,/g, '');
  const match = /^(\d+)(?:\.(\d*))?$/.exec(cleaned);
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = (match[2] ?? '').padEnd(3, '0');
  let cents = whole * 100 + Number(fraction.slice(0, 2));
  if (fraction.charCodeAt(2) >= 53) cents += 1; // third decimal >= 5 rounds up
  return Number.isSafeInteger(cents) && cents <= MAX_CENTS ? cents : null;
}

/** Cents as a dollar number for display and for legacy payloads. */
export function centsToDollars(cents: number): number {
  return cents / 100;
}

/** `part / whole` in hundredths of a percent, rounded half away from zero. `null` when `whole` is 0. */
export function ratioBps(part: number, whole: number): number | null {
  if (whole === 0) return null;
  const scaled = (Math.abs(part) * 10_000) / Math.abs(whole);
  const rounded = Math.round(scaled);
  return part < 0 !== whole < 0 ? -rounded : rounded;
}
