import { annotateHistoryRows } from '../historyAnnotations';

const UID = 'tst1|215|emberfoxvmax|holofoil';

describe('chart history annotations', () => {
  const rows = [
    {
      uniqueIdentifier: UID,
      date: '2026-11-30',
      source: 'tcgdex',
      marketPrice: 2145.1,
      subTypeName: null,
    },
    {
      uniqueIdentifier: UID,
      date: '2026-12-01',
      source: 'tcgdex',
      marketPrice: 2145.1,
      subTypeName: null,
    },
    {
      uniqueIdentifier: UID,
      date: '2026-12-05',
      source: 'tcgdex',
      marketPrice: 2069.14,
      subTypeName: '',
    },
    {
      uniqueIdentifier: UID,
      date: '2026-12-06T00:00:00.000Z',
      source: 'tcgdex',
      marketPrice: 2145.1,
    },
    {
      uniqueIdentifier: UID,
      date: '2026-12-05',
      source: 'catalog_fallback',
      marketPrice: 2264.7,
      subTypeName: 'holofoil',
    },
    {
      uniqueIdentifier: UID,
      date: '2026-12-06',
      source: 'catalog_fallback',
      marketPrice: 2264.7,
      subTypeName: 'holofoil',
    },
  ];
  const runs = new Map([
    ['2026-11-30', { id: 1, completedAt: '2026-11-30 07:18:00' }],
    ['2026-12-05', { id: 2, completedAt: '2026-12-18 10:10:56' }],
  ]);

  it('names the finish on rows that were stored without one', () => {
    const annotated = annotateHistoryRows(rows, 'holofoil', runs);
    // A chart that filters by finish used to drop every relay row.
    expect(annotated.map((row) => row.subTypeName)).toEqual(new Array(6).fill('holofoil'));
  });

  it('marks restated rows and dates them to the read they repeat', () => {
    const annotated = annotateHistoryRows(rows, 'holofoil', runs);
    expect(annotated.map((row) => [row.source, row.carriedForward, row.observedDay])).toEqual([
      ['tcgdex', false, '2026-11-30'],
      ['tcgdex', true, '2026-11-30'],
      ['tcgdex', false, '2026-12-05'],
      ['tcgdex', true, '2026-11-30'],
      ['catalog_fallback', false, '2026-12-05'],
      ['catalog_fallback', true, '2026-12-05'],
    ]);
  });

  it('keeps every stored field and the original order', () => {
    const annotated = annotateHistoryRows(rows, 'holofoil', runs);
    expect(annotated[3]).toMatchObject({ date: '2026-12-06T00:00:00.000Z', marketPrice: 2145.1 });
    expect(annotated).toHaveLength(rows.length);
  });

  it('flags nothing when no update runs are on record', () => {
    const annotated = annotateHistoryRows(rows.slice(0, 4), 'holofoil', new Map());
    expect(annotated.every((row) => !row.carriedForward)).toBe(true);
  });
});
