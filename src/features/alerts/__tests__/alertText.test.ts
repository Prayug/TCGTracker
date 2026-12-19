import { describe, expect, it } from 'vitest';
import { fireTime, percentFromPpm, readingOn, readingValue, statusLine } from '../alertText';
import type { AlertStatus } from '../../../services/alertService';

const status = (overrides: Partial<AlertStatus>): AlertStatus => ({
  phase: 'armed',
  lastReason: 'watching',
  lastCheckedAt: '2026-12-02T20:00:00Z',
  previous: null,
  baseline: null,
  lastFiredAt: null,
  cooldownUntil: null,
  metWithoutCrossing: false,
  ...overrides,
});

describe('alert text', () => {
  it('formats readings exactly, in cents, ppm and matches', () => {
    expect(readingValue({ value: 9_000, unit: 'cents' })).toBe('$90.00');
    expect(readingValue({ value: 125_000, unit: 'ppm' })).toBe('12.5% premium');
    expect(readingValue({ value: 1, unit: 'matches' })).toBe('1 match');
    expect(percentFromPpm(100_000)).toBe('10%');
    expect(percentFromPpm(-33_333)).toBe('-3.33%');
    expect(
      readingOn({
        key: 'k',
        value: 9_000,
        unit: 'cents',
        observedDay: '2026-12-01',
        basis: 'TCGplayer market mark',
        traceRef: null,
      })
    ).toBe('$90.00 on Dec 1');
  });

  it('names the fire time in the given zone', () => {
    expect(fireTime('2026-12-02T20:00:00Z', 'America/Los_Angeles')).toBe('Dec 2, 12:00 PM');
    expect(fireTime('not a date')).toBe('not a date');
  });

  it('explains why an alert could not compare a price instead of implying one', () => {
    expect(statusLine(status({ lastReason: 'stale:2026-12-02' }))).toBe(
      'Waiting for a fresh price; the newest is from Dec 2.'
    );
    expect(statusLine(status({ lastReason: 'carried_forward' }))).toMatch(/repeats an older price/);
    expect(
      statusLine(
        status({ phase: 'fired', metWithoutCrossing: true, lastReason: 'met_without_crossing' })
      )
    ).toMatch(/^Already past the line/);
    expect(statusLine(status({ phase: 'pending', lastReason: 'held_for_cooldown' }))).toMatch(
      /quiet period/
    );
    expect(statusLine(status({}))).toBe('Watching for a crossing.');
    expect(statusLine(null)).toMatch(/^Not checked yet/);
  });
});
