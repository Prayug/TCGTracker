import {
  chooseWindowSnapshots,
  classifySnapshotDays,
  confirmingObservation,
  windowToleranceForPeriod,
} from '../topMoversQuality';

type Book = Map<string, number>;

/** `count` series in whole cents, deterministic. */
function book(count: number, base = 500): Book {
  const out: Book = new Map();
  for (let i = 0; i < count; i++) out.set(`s${i}`, base + i * 37);
  return out;
}

/** A genuine refresh: every fifth series moves by a few percent. */
function drift(from: Book, step: number): Book {
  const out: Book = new Map();
  let i = 0;
  for (const [key, cents] of from) {
    out.set(key, i % 5 === step % 5 ? Math.round(cents * (1 + ((step % 3) + 1) / 100)) : cents);
    i += 1;
  }
  return out;
}

/** Consecutive genuine days ending on `end`. */
function genuineRun(end: string, days: number, size = 60): Map<string, Book> {
  const out = new Map<string, Book>();
  let current = book(size);
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(Date.parse(`${end}T00:00:00Z`) - i * 86_400_000)
      .toISOString()
      .slice(0, 10);
    current = drift(current, days - i);
    out.set(date, current);
  }
  return out;
}

describe('window tolerance', () => {
  it.each([
    [1, 1, 3, 0],
    [7, 5, 10, 1],
    [30, 24, 39, 3],
    [90, 72, 117, 9],
  ])('%id allows %i to %i elapsed days', (days, min, max, lag) => {
    expect(windowToleranceForPeriod(days)).toEqual({
      days,
      minElapsedDays: min,
      maxElapsedDays: max,
      asOfLagDays: lag,
    });
  });
});

describe('snapshot day classification', () => {
  it('treats a run of genuine days as eligible and on one price basis', () => {
    const verdicts = classifySnapshotDays(genuineRun('2026-03-20', 10), 60);
    expect(verdicts).toHaveLength(10);
    expect(verdicts.every((v) => v.eligible && !v.carriedForward && v.regime === 0)).toBe(true);
  });

  it('marks days copied forward, and a copy of a copy points at the original', () => {
    const days = genuineRun('2026-03-10', 5);
    const last = days.get('2026-03-10')!;
    days.set('2026-03-11', new Map(last));
    days.set('2026-03-12', new Map(last));
    const verdicts = classifySnapshotDays(days, 60);
    const byDate = new Map(verdicts.map((v) => [v.date, v]));
    expect(byDate.get('2026-03-10')!.eligible).toBe(true);
    expect(byDate.get('2026-03-11')).toMatchObject({
      carriedForward: true,
      copyOf: '2026-03-10',
      eligible: false,
    });
    expect(byDate.get('2026-03-12')).toMatchObject({ carriedForward: true, copyOf: '2026-03-10' });
  });

  it('finds a copy even when genuine days sit between it and its original', () => {
    const days = genuineRun('2026-03-10', 4);
    const original = days.get('2026-03-10')!;
    days.set('2026-03-11', drift(original, 11));
    days.set('2026-03-12', drift(days.get('2026-03-11')!, 12));
    days.set('2026-03-13', new Map(original));
    const verdict = classifySnapshotDays(days, 60).find((v) => v.date === '2026-03-13');
    expect(verdict).toMatchObject({ carriedForward: true, copyOf: '2026-03-10' });
  });

  it('marks a partial midnight load as incomplete, not as the new as-of', () => {
    const days = genuineRun('2026-03-10', 5);
    const partial: Book = new Map();
    let i = 0;
    for (const [key, cents] of drift(days.get('2026-03-10')!, 30)) {
      if (i++ < 6) partial.set(key, cents + 11);
    }
    days.set('2026-03-11', partial);
    const verdicts = classifySnapshotDays(days, 60);
    const latest = verdicts[verdicts.length - 1];
    expect(latest).toMatchObject({ date: '2026-03-11', complete: false, eligible: false });
    expect(latest.coverage).toBeCloseTo(0.1, 3);
    const choice = chooseWindowSnapshots(verdicts, 1);
    expect(choice.asOfDate).toBe('2026-03-10');
    expect(choice.latestDayIssue).toBe('incomplete');
    expect(choice.newestIncompleteCoverage).toBeCloseTo(0.1, 3);
  });

  it('flags a change of price basis and keeps the two sides apart', () => {
    const days = genuineRun('2026-03-10', 8);
    // A backfill from another archive: a third of prices halve or grow by half overnight.
    const before = days.get('2026-03-10')!;
    const rebased: Book = new Map();
    let i = 0;
    for (const [key, cents] of before) {
      rebased.set(
        key,
        i % 3 === 0 ? Math.round(cents / 2) : i % 3 === 1 ? Math.round(cents * 1.5) : cents
      );
      i += 1;
    }
    days.set('2026-03-11', rebased);
    days.set('2026-03-12', drift(rebased, 40));
    const verdicts = classifySnapshotDays(days, 60);
    const byDate = new Map(verdicts.map((v) => [v.date, v]));
    expect(byDate.get('2026-03-10')!.regime).toBe(0);
    expect(byDate.get('2026-03-11')).toMatchObject({ basisBreak: true, regime: 1 });
    expect(byDate.get('2026-03-12')).toMatchObject({ basisBreak: false, regime: 1 });

    // 24h: the newest day has a baseline on its own basis.
    expect(chooseWindowSnapshots(verdicts, 1)).toMatchObject({
      asOfDate: '2026-03-12',
      baselineDates: ['2026-03-11'],
    });
    // 7d: nothing a week back on the new basis, so the window ends before the break.
    const week = chooseWindowSnapshots(verdicts, 7);
    expect(week.asOfDate).toBe('2026-03-10');
    expect(week.baselineDates[0]).toBe('2026-03-03');
    expect(week.basisBreakDate).toBe('2026-03-11');
    expect(week.uncomparableDays).toBe(2);
    expect(week.latestDayIssue).toBe('basis_break');
  });

  it('lets a feed that returns to its earlier basis rejoin it', () => {
    const days = genuineRun('2026-03-10', 6);
    const before = days.get('2026-03-10')!;
    const rebased: Book = new Map([...before].map(([k, c], i) => [k, i % 2 ? c * 2 : c]));
    days.set('2026-03-11', rebased);
    days.set('2026-03-12', drift(before, 50));
    const verdicts = classifySnapshotDays(days, 60);
    expect(verdicts.map((v) => v.regime)).toEqual([0, 0, 0, 0, 0, 0, 1, 0]);
  });

  it('does not call a break on an ordinary month of drift', () => {
    const days = new Map<string, Book>();
    let current = book(60);
    days.set('2026-02-01', current);
    for (let step = 0; step < 12; step++) current = drift(current, step);
    days.set('2026-03-03', current);
    expect(classifySnapshotDays(days, 60).map((v) => v.regime)).toEqual([0, 0]);
  });
});

describe('choosing window endpoints', () => {
  it('uses the last genuine day when later days are copies', () => {
    const days = genuineRun('2026-03-10', 12);
    const last = days.get('2026-03-10')!;
    for (const date of ['2026-03-11', '2026-03-12', '2026-03-13']) days.set(date, new Map(last));
    const choice = chooseWindowSnapshots(classifySnapshotDays(days, 60), 7);
    expect(choice).toMatchObject({
      asOfDate: '2026-03-10',
      latestSeenDate: '2026-03-13',
      latestDayIssue: 'carried_forward',
      carriedForwardDays: 3,
    });
    expect(choice.baselineDates[0]).toBe('2026-03-03');
  });

  it('accepts a baseline at each end of the band and nothing outside it', () => {
    const at = (elapsed: number) => {
      const days = new Map<string, Book>();
      const start = book(60);
      const baselineDate = new Date(Date.parse('2026-03-20T00:00:00Z') - elapsed * 86_400_000)
        .toISOString()
        .slice(0, 10);
      days.set(baselineDate, start);
      days.set('2026-03-20', drift(start, 3));
      return chooseWindowSnapshots(classifySnapshotDays(days, 60), 7);
    };
    expect(at(4).baselineDates).toEqual([]);
    expect(at(5).baselineDates).toEqual(['2026-03-15']);
    expect(at(10).baselineDates).toEqual(['2026-03-10']);
    expect(at(11).baselineDates).toEqual([]);
    expect(at(11).nearestEarlierDate).toBe('2026-03-09');
  });

  it('prefers the day closest to the window, and the longer span on a tie', () => {
    // A holiday gap: no snapshot exactly seven days back.
    const days = genuineRun('2026-03-20', 12);
    days.delete('2026-03-13');
    const choice = chooseWindowSnapshots(classifySnapshotDays(days, 60), 7);
    expect(choice.asOfDate).toBe('2026-03-20');
    expect(choice.baselineDates.slice(0, 2)).toEqual(['2026-03-12', '2026-03-14']);
  });

  it('reports no as-of for a feed with no rows', () => {
    expect(chooseWindowSnapshots([], 7)).toMatchObject({
      asOfDate: null,
      baselineDates: [],
      latestSeenDate: null,
    });
  });
});

describe('independent confirmation', () => {
  it('accepts a second feed moving the same way by at least half as much', () => {
    expect(confirmingObservation('tcgdex', 80, [{ source: 'tcgcsv', changePercent: 62 }])).toEqual({
      source: 'tcgcsv',
      changePercent: 62,
    });
  });

  it('rejects the same feed, the opposite direction, a flat feed and a much smaller move', () => {
    expect(
      confirmingObservation('tcgdex', 80, [{ source: 'tcgdex', changePercent: 80 }])
    ).toBeNull();
    expect(
      confirmingObservation('tcgdex', -99, [{ source: 'tcgcsv', changePercent: 3 }])
    ).toBeNull();
    expect(
      confirmingObservation('tcgdex', -99, [{ source: 'tcgcsv', changePercent: 0 }])
    ).toBeNull();
    expect(
      confirmingObservation('tcgdex', 80, [{ source: 'tcgcsv', changePercent: 20 }])
    ).toBeNull();
  });
});
