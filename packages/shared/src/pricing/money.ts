/**
 * Money for the price contract: integer minor units plus an explicit currency
 * and scale. Nothing here uses floating point for arithmetic, and "unknown" is
 * always `null`, never zero.
 *
 * Rounding rule (one place, one direction): a decimal is rounded half away
 * from zero exactly once, at the boundary where it enters minor units
 * (ingestion or FX conversion). Totals are then summed in minor units.
 */

export type CurrencyCode = 'USD' | 'EUR' | 'JPY' | 'GBP' | 'CAD' | 'AUD';

export const CURRENCY_SCALE: Record<CurrencyCode, number> = {
  USD: 2,
  EUR: 2,
  JPY: 0,
  GBP: 2,
  CAD: 2,
  AUD: 2,
};

export interface Money {
  /** Integer amount in the currency's minor unit (cents for USD, yen for JPY). */
  minor: number;
  currency: CurrencyCode;
  /** Decimal places `minor` is expressed in. USD 2, JPY 0. */
  scale: number;
}

/**
 * A dated exchange rate: 1 unit of `base` buys `rate` units of `quote`.
 * `rate` is a decimal string so it never passes through a float.
 */
export interface FxRate {
  base: CurrencyCode;
  quote: CurrencyCode;
  rate: string;
  /** ISO day or instant the rate was fixed. `null` only for a legacy constant. */
  asOf: string | null;
  source: string;
}

const DECIMAL_PATTERN = /^([+-]?)(\d*)(?:\.(\d*))?$/;
const MAX_FX_DECIMALS = 6;

function plainDecimalString(value: number): string | null {
  if (!Number.isFinite(value)) return null;
  const text = String(value);
  // String() switches to exponent notation outside 1e-7..1e21.
  return /e/i.test(text) ? value.toFixed(10) : text;
}

/**
 * Parses a decimal into integer minor units, rounding half away from zero at
 * `scale`. Returns `null` for anything that is not a finite decimal, so a
 * missing value can never turn into 0.
 */
export function decimalToMinor(
  value: string | number | null | undefined,
  scale: number
): number | null {
  if (value == null) return null;
  const text = typeof value === 'number' ? plainDecimalString(value) : value.trim();
  if (text == null || text === '') return null;
  const match = DECIMAL_PATTERN.exec(text.replace(/,/g, ''));
  if (!match) return null;
  const [, sign, wholeRaw, fractionRaw = ''] = match;
  if (wholeRaw === '' && fractionRaw === '') return null;
  const whole = wholeRaw === '' ? '0' : wholeRaw;
  const kept = fractionRaw.slice(0, scale).padEnd(scale, '0');
  const firstDropped = fractionRaw.charAt(scale);
  let minor = Number(whole + kept);
  if (!Number.isSafeInteger(minor)) return null;
  if (firstDropped !== '' && firstDropped >= '5') minor += 1;
  if (minor === 0) return 0;
  return sign === '-' ? -minor : minor;
}

/** Money from a decimal in the currency's own scale. `null` stays `null`. */
export function moneyFromDecimal(
  value: string | number | null | undefined,
  currency: CurrencyCode
): Money | null {
  const scale = CURRENCY_SCALE[currency];
  const minor = decimalToMinor(value, scale);
  return minor == null ? null : { minor, currency, scale };
}

/** Exact decimal string for a money value ("2264.70"), with no float step. */
export function moneyToDecimalString(money: Money): string {
  const negative = money.minor < 0;
  const digits = String(Math.abs(money.minor)).padStart(money.scale + 1, '0');
  const whole = money.scale === 0 ? digits : digits.slice(0, digits.length - money.scale);
  const fraction = money.scale === 0 ? '' : `.${digits.slice(digits.length - money.scale)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

const CURRENCY_PREFIX: Record<CurrencyCode, string> = {
  USD: '$',
  EUR: '€',
  JPY: '¥',
  GBP: '£',
  CAD: 'CA$',
  AUD: 'A$',
};

/** Display string with thousands separators ("$2,264.70"). Locale independent. */
export function formatMoney(money: Money): string {
  const text = moneyToDecimalString(money);
  const negative = text.charAt(0) === '-';
  const [whole, fraction] = (negative ? text.slice(1) : text).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${CURRENCY_PREFIX[money.currency]}${grouped}${
    fraction ? `.${fraction}` : ''
  }`;
}

/** Legacy number for old API fields that still expose dollars as a float. */
export function moneyToNumber(money: Money): number {
  return Number(moneyToDecimalString(money));
}

function divideRoundHalfAway(numerator: number, denominator: number): number {
  const negative = numerator < 0;
  const magnitude = Math.abs(numerator);
  const quotient = Math.floor(magnitude / denominator);
  const remainder = magnitude - quotient * denominator;
  const rounded = remainder * 2 >= denominator ? quotient + 1 : quotient;
  return negative ? -rounded : rounded;
}

/**
 * Converts with a dated rate, rounding once at the target currency's scale.
 * Returns `null` when the rate does not connect the two currencies or is not a
 * positive decimal; throws a RangeError rather than lose precision silently.
 */
export function convertMoney(money: Money, target: CurrencyCode, fx: FxRate): Money | null {
  if (money.currency === target) return money;
  const targetScale = CURRENCY_SCALE[target];
  const direct = fx.base === money.currency && fx.quote === target;
  const inverse = fx.base === target && fx.quote === money.currency;
  if (!direct && !inverse) return null;

  const rateMinor = decimalToMinor(fx.rate, MAX_FX_DECIMALS);
  if (rateMinor == null || rateMinor <= 0) return null;
  const rateDenominator = Math.pow(10, MAX_FX_DECIMALS);

  // result = minor * 10^(targetScale - scale) * rate          (direct)
  //        = minor * 10^(targetScale - scale) / rate          (inverse)
  const scaleShift = targetScale - money.scale;
  const shiftUp = scaleShift > 0 ? Math.pow(10, scaleShift) : 1;
  const shiftDown = scaleShift < 0 ? Math.pow(10, -scaleShift) : 1;

  const numerator = direct
    ? money.minor * shiftUp * rateMinor
    : money.minor * shiftUp * rateDenominator;
  const denominator = direct ? rateDenominator * shiftDown : rateMinor * shiftDown;
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) {
    throw new RangeError('Amount is too large to convert exactly');
  }
  return {
    minor: divideRoundHalfAway(numerator, denominator),
    currency: target,
    scale: targetScale,
  };
}

/** Picks the rate that connects two currencies, in either direction. */
export function findFxRate(
  rates: readonly FxRate[] | undefined,
  from: CurrencyCode,
  to: CurrencyCode
): FxRate | null {
  if (!rates) return null;
  for (const rate of rates) {
    if ((rate.base === from && rate.quote === to) || (rate.base === to && rate.quote === from)) {
      return rate;
    }
  }
  return null;
}

export function sameMoney(a: Money | null, b: Money | null): boolean {
  if (a == null || b == null) return a === b;
  return a.minor === b.minor && a.currency === b.currency && a.scale === b.scale;
}
