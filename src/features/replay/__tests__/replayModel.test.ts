import { describe, expect, it } from 'vitest';
import {
  REVEAL_MAX_STEP_MS,
  REVEAL_MIN_STEP_MS,
  SCRUB_SPAN_DAYS,
  addDays,
  dayForKey,
  daysBetween,
  isDay,
  longDate,
  multipleOfPpm,
  parseReplayAddress,
  percentOfPpm,
  replayPath,
  revealPlan,
  scrubRange,
  samePrint,
} from '../replayModel';

describe('replay day arithmetic', () => {
  it('accepts real calendar days only', () => {
    expect(isDay('2026-02-28')).toBe(true);
    expect(isDay('2026-02-31')).toBe(false);
    expect(isDay('2026-2-3')).toBe(false);
    expect(isDay(null)).toBe(false);
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-01-01', '2026-12-31')).toBe(364);
  });

  it('speaks the date in full, whatever the locale', () => {
    expect(longDate('2026-11-20')).toBe('Friday, November 20, 2026');
  });
});

describe('scrubber keys', () => {
  const range = scrubRange('2026-12-18');

  it('spans a year back to today', () => {
    expect(range).toEqual({ min: addDays('2026-12-18', -SCRUB_SPAN_DAYS), max: '2026-12-18' });
  });

  it('widens to include an older selected day', () => {
    expect(scrubRange('2026-12-18', '2024-05-01').min).toBe('2024-05-01');
  });

  it('moves a day with arrows, a week with Shift or Page keys, and to the ends with Home/End', () => {
    expect(dayForKey('ArrowLeft', '2026-10-15', range)).toBe('2026-10-14');
    expect(dayForKey('ArrowRight', '2026-10-15', range)).toBe('2026-10-16');
    expect(dayForKey('ArrowDown', '2026-10-15', range)).toBe('2026-10-14');
    expect(dayForKey('ArrowUp', '2026-10-15', range)).toBe('2026-10-16');
    expect(dayForKey('ArrowLeft', '2026-10-15', range, true)).toBe('2026-10-08');
    expect(dayForKey('PageDown', '2026-10-15', range)).toBe('2026-10-08');
    expect(dayForKey('PageUp', '2026-10-15', range)).toBe('2026-10-22');
    expect(dayForKey('Home', '2026-10-15', range)).toBe(range.min);
    expect(dayForKey('End', '2026-10-15', range)).toBe('2026-12-18');
    expect(dayForKey('Enter', '2026-10-15', range)).toBeNull();
  });

  it('never moves past today or before the start', () => {
    expect(dayForKey('ArrowRight', '2026-12-18', range)).toBe('2026-12-18');
    expect(dayForKey('PageDown', range.min, range)).toBe(range.min);
  });
});

describe('replay address', () => {
  it('round-trips a journal entry into the replay URL', () => {
    const path = replayPath(
      { game: 'onepiece', cardId: 'OP-05::OP05-119::Monkey.D.Luffy', finish: null },
      { date: '2026-10-15', horizonDays: 90, recordId: 'fr_1' }
    );
    expect(path).toBe(
      '/replay/OP-05%3A%3AOP05-119%3A%3AMonkey.D.Luffy?game=onepiece&date=2026-10-15&horizon=90&record=fr_1'
    );
    const [, query] = path.split('?');
    const address = parseReplayAddress(
      'OP-05::OP05-119::Monkey.D.Luffy',
      new URLSearchParams(query),
      '2026-12-18'
    );
    expect(address).toEqual({
      print: { game: 'onepiece', cardId: 'OP-05::OP05-119::Monkey.D.Luffy', finish: null },
      date: '2026-10-15',
      horizonDays: 90,
      recordId: 'fr_1',
    });
  });

  it('falls back to today for a future, malformed or missing date and to 30 days', () => {
    const today = '2026-12-18';
    for (const date of ['2027-01-01', '2026-02-31', '']) {
      const a = parseReplayAddress(
        'swsh7-215',
        new URLSearchParams({ date, horizon: '45' }),
        today
      );
      expect(a.date).toBe(today);
      expect(a.horizonDays).toBe(30);
      expect(a.print).toEqual({ game: 'pokemon', cardId: 'swsh7-215', finish: null });
    }
  });

  it('leaves defaults out of the URL', () => {
    expect(
      replayPath({ game: 'pokemon', cardId: 'swsh7-215', finish: 'holofoil' }, { horizonDays: 30 })
    ).toBe('/replay/swsh7-215?finish=holofoil');
  });
});

describe('reveal pacing', () => {
  it('keeps every step between 120 and 220 ms and ends on the whole path', () => {
    for (const points of [2, 5, 8, 31, 91, 400]) {
      const plan = revealPlan(points);
      expect(plan.stepMs).toBeGreaterThanOrEqual(REVEAL_MIN_STEP_MS);
      expect(plan.stepMs).toBeLessThanOrEqual(REVEAL_MAX_STEP_MS);
      expect(plan.counts.length).toBeLessThanOrEqual(24);
      expect(plan.counts[plan.counts.length - 1]).toBe(points);
      for (let i = 1; i < plan.counts.length; i += 1) {
        expect(plan.counts[i]).toBeGreaterThan(plan.counts[i - 1]);
      }
    }
  });

  it('has nothing to animate for a single point', () => {
    expect(revealPlan(1).counts).toEqual([]);
    expect(revealPlan(0).counts).toEqual([]);
  });
});

describe('rates', () => {
  it('formats parts per million exactly', () => {
    expect(percentOfPpm(123_456)).toBe('+12.3%');
    expect(percentOfPpm(-146_456)).toBe('-14.6%');
    expect(percentOfPpm(0)).toBe('0.0%');
    expect(percentOfPpm(132_500, false)).toBe('13.3%');
    expect(multipleOfPpm(3_044_288)).toBe('3.0x');
    expect(multipleOfPpm(2_500_000)).toBe('2.5x');
  });
});

describe('samePrint', () => {
  const holo = { game: 'pokemon' as const, cardId: 'swsh7-215', finish: 'holofoil' };
  it('matches the same print, and a record that names no finish for any finish of the card', () => {
    expect(samePrint(holo, holo)).toBe(true);
    expect(samePrint({ ...holo, finish: null }, holo)).toBe(true);
    expect(samePrint(holo, { ...holo, finish: null })).toBe(true);
  });
  it('never matches another finish, card or game', () => {
    expect(samePrint({ ...holo, finish: 'reverseHolofoil' }, holo)).toBe(false);
    expect(samePrint({ ...holo, cardId: 'swsh7-95' }, holo)).toBe(false);
    expect(samePrint({ ...holo, game: 'onepiece' }, holo)).toBe(false);
  });
});
