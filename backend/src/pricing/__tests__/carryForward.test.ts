import {
  annotateDailyRows,
  rowEvidenceKey,
  type CompletedRun,
  type DailyRow,
} from '../carryForward';

const UID = 'tst1|215|emberfoxvmax|holofoil';

const row = (
  source: string,
  date: string,
  marketPrice: number,
  lowPrice: number | null = null,
  highPrice: number | null = null
): DailyRow => ({ uniqueIdentifier: UID, source, date, marketPrice, lowPrice, highPrice });

const runs = (days: string[]): Map<string, CompletedRun> =>
  new Map(
    days.map((day, index): [string, CompletedRun] => [
      day,
      { id: 200 + index, completedAt: `${day} 07:18:00` },
    ])
  );

const evidenceFor = (
  rows: DailyRow[],
  completed: Map<string, CompletedRun>,
  source: string,
  date: string
) =>
  annotateDailyRows(rows, completed).get(rowEvidenceKey({ uniqueIdentifier: UID, source, date }));

describe('carry-forward evidence', () => {
  // A relay feed read on run days, copied onto missed days, then backfilled.
  const relay = [
    row('tcgdex', '2026-11-29', 2145.1, 1625.96, 6000),
    row('tcgdex', '2026-11-30', 2145.1, 1625.96, 6000),
    row('tcgdex', '2026-12-01', 2145.1, 1625.96, 6000),
    row('tcgdex', '2026-12-02', 2145.1, 1625.96, 6000),
    row('tcgdex', '2026-12-03', 2145.1, 1625.96, 6000),
    row('tcgdex', '2026-12-04', 2069.14, 1648.99, 6000),
    row('tcgdex', '2026-12-05', 2069.14, 1648.99, 6000),
    row('tcgdex', '2026-12-06', 2145.1, 1625.96, 6000),
    row('tcgdex', '2026-12-07', 2145.1, 1625.96, 6000),
  ];
  const completed = runs(['2026-11-29', '2026-11-30', '2026-12-04', '2026-12-05']);

  it('treats a row on a completed run day as a real read', () => {
    expect(evidenceFor(relay, completed, 'tcgdex', '2026-11-30')).toEqual({
      carriedForward: false,
      observedDay: '2026-11-30',
      valueSinceDay: '2026-11-29',
      ingestionRun: 'sync_runs:201',
      firstAvailableAt: '2026-11-30T07:18:00Z',
    });
    // Unchanged from the day before, but read again: still a real observation.
    expect(evidenceFor(relay, completed, 'tcgdex', '2026-12-05')).toMatchObject({
      carriedForward: false,
      observedDay: '2026-12-05',
      valueSinceDay: '2026-12-04',
    });
  });

  it('dates a copy on a missed day to the read it copied', () => {
    expect(evidenceFor(relay, completed, 'tcgdex', '2026-12-03')).toEqual({
      carriedForward: true,
      observedDay: '2026-11-30',
      valueSinceDay: '2026-11-29',
      ingestionRun: null,
      firstAvailableAt: null,
    });
  });

  it('sees through a backfill that landed between a copy and its source', () => {
    // The 6th differs from the 5th, yet no run happened on the 6th: it is the
    // 30 November figures copied forward before the 4th and 5th were filled in.
    expect(evidenceFor(relay, completed, 'tcgdex', '2026-12-06')).toMatchObject({
      carriedForward: true,
      observedDay: '2026-11-30',
      valueSinceDay: '2026-12-06',
    });
    expect(evidenceFor(relay, completed, 'tcgdex', '2026-12-07')).toMatchObject({
      carriedForward: true,
      observedDay: '2026-11-30',
    });
  });

  it('claims nothing it cannot prove when there are no run records', () => {
    const evidence = evidenceFor(relay, new Map(), 'tcgdex', '2026-12-06');
    expect(evidence).toMatchObject({ carriedForward: false, observedDay: '2026-12-06' });
  });

  it('does not judge rows older than the first recorded run', () => {
    const evidence = evidenceFor(relay, runs(['2026-12-04', '2026-12-05']), 'tcgdex', '2026-12-01');
    expect(evidence).toMatchObject({ carriedForward: false, observedDay: '2026-12-01' });
  });

  it('dates a catalog copy to the first day of its unchanged run, even on run days', () => {
    const copy = [
      row('catalog_fallback', '2026-10-16', 2351.42, 1699.99, 6000),
      row('catalog_fallback', '2026-10-17', 2264.7, 1699.99, 24381.45),
      row('catalog_fallback', '2026-10-18', 2264.7, 1699.99, 24381.45),
      row('catalog_fallback', '2026-12-05', 2264.7, 1699.99, 24381.45),
    ];
    const withRuns = runs(['2026-10-16', '2026-10-17', '2026-10-18', '2026-12-05']);
    expect(evidenceFor(copy, withRuns, 'catalog_fallback', '2026-12-05')).toMatchObject({
      carriedForward: true,
      observedDay: '2026-10-17',
      valueSinceDay: '2026-10-17',
    });
    expect(evidenceFor(copy, withRuns, 'catalog_fallback', '2026-10-17')).toMatchObject({
      carriedForward: false,
      observedDay: '2026-10-17',
    });
  });

  it('dates a re-filed sold guide to its chart point', () => {
    const guide = [
      row('pricecharting_sold', '2026-09-01', 1931.18),
      row('pricecharting_sold', '2026-09-24', 1876.17),
      row('pricecharting_sold', '2026-09-25', 1876.17),
      row('pricecharting_sold', '2026-12-18', 1876.17),
    ];
    expect(evidenceFor(guide, new Map(), 'pricecharting_sold', '2026-12-18')).toMatchObject({
      carriedForward: true,
      observedDay: '2026-09-24',
      valueSinceDay: '2026-09-24',
    });
  });

  it('keeps each feed and identifier in its own series', () => {
    const other: DailyRow = {
      uniqueIdentifier: 'tst1|215|emberfoxvmax|reverseholofoil',
      source: 'tcgdex',
      date: '2026-12-06',
      marketPrice: 12,
    };
    const evidence = annotateDailyRows([...relay, other], completed);
    expect(evidence.get(rowEvidenceKey(other))).toMatchObject({
      carriedForward: true,
      observedDay: '2026-12-06',
    });
    expect(evidence.size).toBe(relay.length + 1);
  });
});
