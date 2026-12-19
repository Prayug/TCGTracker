import {
  backoffDelayMs,
  latestOccurrence,
  nextOccurrence,
  wallTimeToInstant,
  type WallClockSchedule,
} from '../schedule';

const NY = 'America/New_York';
const at = (iso: string) => Date.parse(iso);
const nightly = (time: string): WallClockSchedule => ({
  kind: 'wallClock',
  timeZone: NY,
  times: [time],
});

describe('wall-clock schedules', () => {
  it('maps a local time to its instant in standard and daylight time', () => {
    expect(wallTimeToInstant(NY, { year: 2026, month: 1, day: 15, hour: 2, minute: 0 })).toBe(
      at('2026-01-15T07:00:00Z')
    );
    expect(wallTimeToInstant(NY, { year: 2026, month: 7, day: 15, hour: 2, minute: 0 })).toBe(
      at('2026-07-15T06:00:00Z')
    );
  });

  it('fires a skipped local time at the instant the clocks jump forward', () => {
    // 2026-03-08: 02:00 does not exist in New York; 01:59:59 EST is followed by 03:00 EDT.
    const jump = at('2026-03-08T07:00:00Z');
    expect(wallTimeToInstant(NY, { year: 2026, month: 3, day: 8, hour: 2, minute: 0 })).toBe(jump);
    expect(wallTimeToInstant(NY, { year: 2026, month: 3, day: 8, hour: 2, minute: 30 })).toBe(jump);
    // The hour before and after are untouched.
    expect(wallTimeToInstant(NY, { year: 2026, month: 3, day: 8, hour: 1, minute: 30 })).toBe(
      at('2026-03-08T06:30:00Z')
    );
    expect(wallTimeToInstant(NY, { year: 2026, month: 3, day: 8, hour: 3, minute: 0 })).toBe(jump);
  });

  it('fires a repeated local time once, at its first pass', () => {
    // 2026-11-01: 01:30 happens twice in New York (EDT, then EST).
    expect(wallTimeToInstant(NY, { year: 2026, month: 11, day: 1, hour: 1, minute: 30 })).toBe(
      at('2026-11-01T05:30:00Z')
    );
    const schedule = nightly('01:30');
    const first = latestOccurrence(schedule, at('2026-11-01T05:30:00Z'));
    const second = latestOccurrence(schedule, at('2026-11-01T06:30:00Z'));
    expect(first).toEqual({ key: '2026-11-01T01:30', at: at('2026-11-01T05:30:00Z') });
    // An hour later the wall clock reads 01:30 again: still the same occurrence.
    expect(second).toEqual(first);
  });

  it('gives every local day exactly one occurrence across a year with both transitions', () => {
    const schedule = nightly('02:00');
    const keys = new Set<string>();
    let previous = 0;
    for (let t = at('2026-01-01T12:00:00Z'); t < at('2027-01-01T05:00:00Z'); t += 3 * 3_600_000) {
      const occurrence = latestOccurrence(schedule, t)!;
      expect(occurrence.at).toBeLessThanOrEqual(t);
      expect(occurrence.at).toBeGreaterThanOrEqual(previous);
      previous = occurrence.at;
      keys.add(occurrence.key);
    }
    expect(keys.size).toBe(365);
  });

  it('finds the latest and next occurrence among several times and weekdays', () => {
    const social: WallClockSchedule = {
      kind: 'wallClock',
      timeZone: NY,
      times: ['18:30', '00:30', '12:30', '06:30'],
    };
    expect(latestOccurrence(social, at('2026-06-10T15:00:00Z'))?.key).toBe('2026-06-10T06:30');
    expect(nextOccurrence(social, at('2026-06-10T15:00:00Z'))?.key).toBe('2026-06-10T12:30');
    expect(latestOccurrence(social, at('2026-06-10T04:10:00Z'))?.key).toBe('2026-06-09T18:30');

    const sundays: WallClockSchedule = { ...nightly('05:00'), weekdays: [0] };
    // 2026-06-10 is a Wednesday; the last Sunday was 2026-06-07.
    expect(latestOccurrence(sundays, at('2026-06-10T15:00:00Z'))?.key).toBe('2026-06-07T05:00');
    expect(nextOccurrence(sundays, at('2026-06-10T15:00:00Z'))?.key).toBe('2026-06-14T05:00');
  });

  it('doubles the retry delay up to the cap', () => {
    expect([1, 2, 3, 4, 5].map((n) => backoffDelayMs(n, 1000, 5000))).toEqual([
      1000, 2000, 4000, 5000, 5000,
    ]);
  });
});
