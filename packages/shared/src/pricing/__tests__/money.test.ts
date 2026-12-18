import { describe, expect, it } from 'vitest';
import {
  convertMoney,
  decimalToMinor,
  formatMoney,
  moneyFromDecimal,
  moneyToDecimalString,
  moneyToNumber,
  sha256Hex,
  traceRefFor,
  type FxRate,
} from '../index';

describe('minor units', () => {
  it('parses decimals exactly, with no float step', () => {
    expect(decimalToMinor('2264.70', 2)).toBe(226470);
    expect(decimalToMinor(2264.7, 2)).toBe(226470);
    expect(decimalToMinor('1,699.99', 2)).toBe(169999);
    expect(decimalToMinor('.5', 2)).toBe(50);
    expect(decimalToMinor('15000', 0)).toBe(15000);
  });

  it('rounds half away from zero at the boundary', () => {
    // Math.round(1.005 * 100) is 100; the decimal is 1.005 and rounds to 101.
    expect(decimalToMinor(1.005, 2)).toBe(101);
    expect(decimalToMinor('0.125', 2)).toBe(13);
    expect(decimalToMinor('0.124999', 2)).toBe(12);
    expect(decimalToMinor('-0.125', 2)).toBe(-13);
    expect(decimalToMinor('97.5', 0)).toBe(98);
  });

  it('keeps unknown distinct from zero', () => {
    expect(decimalToMinor(null, 2)).toBeNull();
    expect(decimalToMinor(undefined, 2)).toBeNull();
    expect(decimalToMinor('', 2)).toBeNull();
    expect(decimalToMinor(Number.NaN, 2)).toBeNull();
    expect(decimalToMinor('n/a', 2)).toBeNull();
    expect(decimalToMinor(0, 2)).toBe(0);
    expect(moneyFromDecimal(null, 'USD')).toBeNull();
    expect(moneyFromDecimal(0, 'USD')).toEqual({ minor: 0, currency: 'USD', scale: 2 });
  });

  it('prints the exact decimal back', () => {
    const money = moneyFromDecimal('2069.14', 'USD');
    expect(money).not.toBeNull();
    if (!money) return;
    expect(moneyToDecimalString(money)).toBe('2069.14');
    expect(formatMoney(money)).toBe('$2,069.14');
    expect(moneyToNumber(money)).toBe(2069.14);
    expect(formatMoney({ minor: 5, currency: 'USD', scale: 2 })).toBe('$0.05');
    expect(formatMoney({ minor: 1500000, currency: 'JPY', scale: 0 })).toBe('¥1,500,000');
    expect(formatMoney({ minor: -123456, currency: 'EUR', scale: 2 })).toBe('-€1,234.56');
  });
});

describe('currency conversion', () => {
  const eurUsd: FxRate = {
    base: 'EUR',
    quote: 'USD',
    rate: '1.08',
    asOf: '2026-12-18',
    source: 'test fixture',
  };

  it('converts with one rounding at the target scale', () => {
    // 449.59 EUR * 1.08 = 485.5572
    expect(convertMoney({ minor: 44959, currency: 'EUR', scale: 2 }, 'USD', eurUsd)).toEqual({
      minor: 48556,
      currency: 'USD',
      scale: 2,
    });
    // 1.25 EUR * 1.02 = 1.275, a tie, rounds away from zero.
    expect(
      convertMoney({ minor: 125, currency: 'EUR', scale: 2 }, 'USD', { ...eurUsd, rate: '1.02' })
    ).toEqual({ minor: 128, currency: 'USD', scale: 2 });
  });

  it('uses the same rate in the other direction', () => {
    // 485.56 USD / 1.08 = 449.5925...
    expect(convertMoney({ minor: 48556, currency: 'USD', scale: 2 }, 'EUR', eurUsd)).toEqual({
      minor: 44959,
      currency: 'EUR',
      scale: 2,
    });
  });

  it('respects currencies with no minor unit', () => {
    const jpyUsd: FxRate = {
      base: 'JPY',
      quote: 'USD',
      rate: '0.0065',
      asOf: '2026-12-18',
      source: 't',
    };
    // 15,000 JPY * 0.0065 = 97.50 USD
    expect(convertMoney({ minor: 15000, currency: 'JPY', scale: 0 }, 'USD', jpyUsd)).toEqual({
      minor: 9750,
      currency: 'USD',
      scale: 2,
    });
    // 97.50 USD / 0.0065 = 15,000 JPY
    expect(convertMoney({ minor: 9750, currency: 'USD', scale: 2 }, 'JPY', jpyUsd)).toEqual({
      minor: 15000,
      currency: 'JPY',
      scale: 0,
    });
  });

  it('refuses a rate that does not connect the two currencies', () => {
    expect(convertMoney({ minor: 100, currency: 'GBP', scale: 2 }, 'USD', eurUsd)).toBeNull();
    expect(
      convertMoney({ minor: 100, currency: 'EUR', scale: 2 }, 'USD', { ...eurUsd, rate: '0' })
    ).toBeNull();
  });

  it('throws instead of losing precision on an absurd amount', () => {
    expect(() =>
      convertMoney({ minor: 9_000_000_000_000_000, currency: 'EUR', scale: 2 }, 'USD', eurUsd)
    ).toThrow(RangeError);
  });
});

describe('trace hash', () => {
  it('matches the published SHA-256 vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    );
  });

  it('hashes non-ASCII card names as UTF-8', () => {
    // printf 'ブラッキーex' | shasum -a 256
    expect(sha256Hex('ブラッキーex')).toBe(
      'd48fdf3779de09cda14d230c2d1fc2f7df1b3a977a0fd9f44b1d846a03bdbf1f'
    );
  });

  it('builds a short stable reference', () => {
    expect(traceRefFor('abc')).toBe('qt1-ba7816bf8f01cfea414140de');
  });
});
