import { describe, expect, it } from 'vitest';
import {
  CATALOG_READ,
  markCatalogRead,
  observedOnly,
  catalogueEntry,
  judgeOffer,
  nearestIndex,
  parseMoney,
  plateOfDay,
  rangeScale,
  seriesFacts,
  sourceLabel,
  splitPrintName,
  stepGeometry,
  toRoman,
  type OfferInput,
} from '../model';

const daily = (start: string, prices: number[]) =>
  prices.map((price, i) => {
    const d = new Date(Date.parse(`${start}T12:00:00Z`) + i * 86_400_000);
    return { date: d.toISOString().slice(0, 10), price };
  });

describe('parseMoney', () => {
  it('reads dollars into exact cents', () => {
    expect(parseMoney('1850')).toBe(185000);
    expect(parseMoney('$1,850.5')).toBe(185050);
    expect(parseMoney('0.07')).toBe(7);
    expect(parseMoney('.99')).toBe(99);
    expect(parseMoney('19.99')).toBe(1999);
    expect(parseMoney('12.')).toBe(1200);
  });

  it('rejects anything that is not a plain amount', () => {
    for (const bad of ['', ' ', 'abc', '-5', '1.234', '1e3', '$']) {
      expect(parseMoney(bad)).toBeNull();
    }
  });
});

describe('seriesFacts', () => {
  it('reports what was observed, in cents', () => {
    const facts = seriesFacts(daily('2026-03-01', [10, 12.5, 9.99, 12.5]));
    expect(facts.points).toHaveLength(4);
    expect(facts.first?.cents).toBe(1000);
    expect(facts.last?.cents).toBe(1250);
    expect(facts.low).toMatchObject({ cents: 999, date: '2026-03-03' });
    expect(facts.high).toMatchObject({ cents: 1250, date: '2026-03-04' });
    expect(facts.distinct).toBe(3);
    expect(facts.flat).toBe(false);
    expect(facts.spanDays).toBe(3);
    expect(facts.changeCents).toBe(250);
    expect(facts.changePct).toBeCloseTo(25, 6);
    expect(facts.gaps).toEqual([]);
  });

  it('drops rows that are not observations and keeps one per day', () => {
    const facts = seriesFacts([
      { date: '2026-03-02', price: 5 },
      { date: '2026-03-01T08:00:00Z', price: 4 },
      { date: '2026-03-02', price: 6, source: 'tcgdex' },
      { date: '', price: 9 },
      { date: 'not a date', price: 9 },
      { date: '2026-03-03', price: 0 },
      { date: '2026-03-04', price: -1 },
    ]);
    expect(facts.points.map((p) => [p.date, p.cents])).toEqual([
      ['2026-03-01', 400],
      ['2026-03-02', 600],
    ]);
    expect(facts.sources).toEqual([
      { source: 'tcgdex', count: 1 },
      { source: 'unknown', count: 1 },
    ]);
  });

  it('calls a series flat only when several observations share one price', () => {
    expect(seriesFacts(daily('2026-03-01', [7, 7, 7])).flat).toBe(true);
    expect(seriesFacts(daily('2026-03-01', [7])).flat).toBe(false);
    expect(seriesFacts([]).flat).toBe(false);
    expect(seriesFacts(daily('2026-03-01', [7])).changeCents).toBeNull();
    expect(seriesFacts([]).last).toBeNull();
  });

  it('finds gaps against the rhythm of the series', () => {
    const rows = [
      ...daily('2026-03-01', [10, 10, 11]),
      { date: '2026-03-20', price: 14 },
      { date: '2026-03-21', price: 14 },
    ];
    const facts = seriesFacts(rows);
    expect(facts.gapDays).toBe(7);
    expect(facts.gaps).toHaveLength(1);
    expect(facts.gaps[0]).toMatchObject({ days: 17 });
    expect(facts.gaps[0].from.date).toBe('2026-03-03');
    expect(facts.gaps[0].to.date).toBe('2026-03-20');

    // A weekly series is not broken by its own weekly spacing.
    const weekly = [0, 7, 14, 21, 28].map((d) => ({
      date: new Date(Date.parse('2026-03-01T12:00:00Z') + d * 86_400_000)
        .toISOString()
        .slice(0, 10),
      price: 3,
    }));
    const weeklyFacts = seriesFacts(weekly);
    expect(weeklyFacts.gapDays).toBe(28);
    expect(weeklyFacts.gaps).toEqual([]);
  });
});

describe('stepGeometry', () => {
  it('draws steps: a price holds, then moves vertically', () => {
    const facts = seriesFacts(daily('2026-03-01', [10, 20, 20]));
    const g = stepGeometry(facts, { width: 100, height: 50 });
    expect(g.runs).toEqual(['M0,50H50V0H100V0']);
    expect(g.dots).toEqual([
      { x: 0, y: 50, lone: false },
      { x: 50, y: 0, lone: false },
      { x: 100, y: 0, lone: false },
    ]);
  });

  it('never draws through a gap', () => {
    const facts = seriesFacts([...daily('2026-03-01', [10, 12]), ...daily('2026-03-21', [30, 28])]);
    const g = stepGeometry(facts, { width: 210, height: 100 });
    expect(g.runs).toHaveLength(2);
    expect(g.gaps).toEqual([{ x1: 10, x2: 200 }]);
    // The first run stops at the last observation before the gap.
    expect(g.runs[0]).toBe('M0,100H10V90');
    expect(g.runs[1].startsWith('M200,')).toBe(true);
    for (const run of g.runs) {
      const xs = [...run.matchAll(/[MH](-?[\d.]+)/g)].map((m) => Number(m[1]));
      expect(xs.every((x) => x <= 10 || x >= 200)).toBe(true);
    }
  });

  it('leaves a lone observation as a dot, not a line', () => {
    const facts = seriesFacts([{ date: '2026-03-01', price: 5 }, ...daily('2026-04-10', [6, 7])]);
    const g = stepGeometry(facts, { width: 100, height: 40 });
    expect(g.runs).toHaveLength(1);
    expect(g.dots.map((d) => d.lone)).toEqual([true, false, false]);
  });

  it('centres a flat series and a single observation', () => {
    const flat = stepGeometry(seriesFacts(daily('2026-03-01', [9, 9, 9])), {
      width: 100,
      height: 40,
    });
    expect(flat.runs).toEqual(['M0,20H50V20H100V20']);
    const one = stepGeometry(seriesFacts(daily('2026-03-01', [9])), { width: 100, height: 40 });
    expect(one.runs).toEqual([]);
    expect(one.dots).toEqual([{ x: 50, y: 20, lone: true }]);
    expect(stepGeometry(seriesFacts([]), { width: 100, height: 40 })).toEqual({
      runs: [],
      dots: [],
      gaps: [],
    });
  });

  it('finds the observation nearest a pointer position', () => {
    const facts = seriesFacts(daily('2026-03-01', [1, 2, 3, 4, 5]));
    expect(nearestIndex(facts, 0)).toBe(0);
    expect(nearestIndex(facts, 0.52)).toBe(2);
    expect(nearestIndex(facts, 9)).toBe(4);
    expect(nearestIndex(seriesFacts([]), 0.5)).toBeNull();
    expect(nearestIndex(seriesFacts(daily('2026-03-01', [1])), 0.1)).toBe(0);
  });
});

describe('rangeScale', () => {
  const none = {
    lowCents: null,
    highCents: null,
    currentCents: null,
    paidCents: null,
    targetCents: null,
    offerCents: null,
  };

  it('has nothing to draw without a figure', () => {
    expect(rangeScale(none)).toEqual({ kind: 'empty' });
    expect(rangeScale({ ...none, currentCents: 0 })).toEqual({ kind: 'empty' });
  });

  it('collapses when every figure is the same value', () => {
    expect(rangeScale({ ...none, lowCents: 500, highCents: 500, currentCents: 500 })).toEqual({
      kind: 'single',
      cents: 500,
      keys: ['low', 'high', 'current'],
    });
  });

  it('places every figure on one scale', () => {
    const scale = rangeScale({
      lowCents: 1000,
      highCents: 2000,
      currentCents: 1500,
      paidCents: 500,
      targetCents: 2500,
      offerCents: null,
    });
    if (scale.kind !== 'scale') throw new Error('expected a scale');
    expect(scale.minCents).toBe(500);
    expect(scale.maxCents).toBe(2500);
    expect(scale.marks.map((m) => [m.key, m.pos])).toEqual([
      ['paid', 0],
      ['low', 0.25],
      ['current', 0.5],
      ['high', 0.75],
      ['target', 1],
    ]);
    expect(scale.band).toEqual({ from: 0.25, to: 0.75 });
  });

  it('opens a flat record into a scale once a second value exists', () => {
    const scale = rangeScale({
      ...none,
      lowCents: 700,
      highCents: 700,
      currentCents: 700,
      paidCents: 900,
    });
    if (scale.kind !== 'scale') throw new Error('expected a scale');
    expect(scale.band).toEqual({ from: 0, to: 0 });
    expect(scale.marks[scale.marks.length - 1]).toEqual({ key: 'paid', cents: 900, pos: 1 });
  });
});

describe('judgeOffer', () => {
  const base: OfferInput = {
    askCents: null,
    shippingCents: 0,
    condition: 'NM',
    basisCents: 100_00,
    basisStale: false,
    lowCents: 80_00,
    highCents: 120_00,
    observations: 60,
  };

  it('asks for a quote before saying anything', () => {
    const v = judgeOffer(base);
    expect(v.kind).toBe('need-quote');
    expect(v.allInCents).toBeNull();
  });

  it('withholds a call when there is no market price, and never treats it as zero', () => {
    const v = judgeOffer({ ...base, askCents: 50_00, basisCents: null });
    expect(v.kind).toBe('no-basis');
    expect(v.decided).toBe(false);
    expect(v.diffCents).toBeNull();
    expect(v.headline).toContain('$50.00');
    expect(judgeOffer({ ...base, askCents: 50_00, basisCents: 0 }).kind).toBe('no-basis');
  });

  it('adds shipping in cents and grades a Near Mint quote', () => {
    const good = judgeOffer({ ...base, askCents: 85_00, shippingCents: 4_99 });
    expect(good.allInCents).toBe(89_99);
    expect(good.diffCents).toBe(-10_01);
    expect(good.kind).toBe('under');
    expect(good.headline).toBe(
      'Good for a Near Mint copy: $89.99 all in is $10.01 (10.0%) under the estimate.'
    );
    expect(good.notes).toContain('The discount only holds if the copy really is Near Mint.');

    const fair = judgeOffer({ ...base, askCents: 103_00 });
    expect(fair.kind).toBe('near');
    expect(judgeOffer({ ...base, askCents: 97_00 }).kind).toBe('near');
    expect(judgeOffer({ ...base, askCents: 96_99 }).kind).toBe('under');

    const high = judgeOffer({ ...base, askCents: 103_01 });
    expect(high.kind).toBe('over');
    expect(high.headline).toContain('High for a Near Mint copy');
  });

  it('says when shipping eats the discount', () => {
    const v = judgeOffer({ ...base, askCents: 92_00, shippingCents: 9_00 });
    expect(v.kind).toBe('near');
    expect(v.notes).toContain('The apparent discount disappears after $9.00 shipping.');
    const still = judgeOffer({ ...base, askCents: 80_00, shippingCents: 9_00 });
    expect(still.notes.join(' ')).not.toContain('disappears');
  });

  it('can prove an overpayment for a played copy but not a bargain', () => {
    const over = judgeOffer({ ...base, askCents: 99_00, condition: 'LP' });
    expect(over.decided).toBe(true);
    expect(over.headline).toBe(
      'Too much for a Lightly Played copy: $99.00 all in is a Near Mint price.'
    );
    const under = judgeOffer({ ...base, askCents: 70_00, condition: 'MP' });
    expect(under.kind).toBe('under');
    expect(under.decided).toBe(false);
    expect(under.headline).toContain('No call');
    expect(under.headline).toContain('no Moderately Played prices are on file');
    expect(under.notes.join(' ')).not.toContain('really is Near Mint');
  });

  it('cites the any-condition sold average for a played copy without deciding on it', () => {
    const v = judgeOffer({ ...base, askCents: 70_00, condition: 'LP', anyConditionCents: 64_00 });
    expect(v.decided).toBe(false);
    expect(v.notes).toContain(
      'Ungraded copies in any condition have sold for $64.00 on average; this quote is over that. It is a guide, not a Lightly Played price.'
    );
    const nm = judgeOffer({ ...base, askCents: 70_00, anyConditionCents: 64_00 });
    expect(nm.notes.join(' ')).not.toContain('any condition');
  });

  it('flags quotes outside everything observed, stale estimates and thin records', () => {
    const below = judgeOffer({ ...base, askCents: 60_00 });
    expect(below.notes[0]).toContain('below every price observed');
    const above = judgeOffer({ ...base, askCents: 150_00 });
    expect(above.notes[0]).toContain('above every price observed');
    const thin = judgeOffer({ ...base, askCents: 90_00, basisStale: true, observations: 1 });
    expect(thin.notes).toContain('The estimate is more than 14 days old.');
    expect(thin.notes).toContain('Only 1 observation on file, so the estimate is thin.');
  });
});

describe('catalogue entry', () => {
  it('splits One Piece treatments from the character name', () => {
    expect(splitPrintName('Monkey.D.Luffy (119) (Alternate Art) (Manga)')).toEqual({
      title: 'Monkey.D.Luffy',
      treatments: ['Alternate Art', 'Manga'],
    });
    expect(splitPrintName('Boa Hancock - OP14-041 (Alternate Art)')).toEqual({
      title: 'Boa Hancock',
      treatments: ['Alternate Art'],
    });
    expect(splitPrintName('Shanks (Championship 2023) [Serial Number]')).toEqual({
      title: 'Shanks',
      treatments: ['Championship 2023', 'Serial Number'],
    });
    expect(splitPrintName('Nami (OP15-086) (Alternate Art)').title).toBe('Nami');
    expect(splitPrintName('Shanks')).toEqual({ title: 'Shanks', treatments: [] });
  });

  it('writes a Pokémon print as set, number, finish, edition', () => {
    const entry = catalogueEntry(
      {
        name: 'Lugia',
        number: '9',
        set: { id: 'neo1', name: 'Neo Genesis', releaseDate: '2000/12/16' },
      },
      { onePiece: false, finishLabel: '1st Edition Holofoil' }
    );
    expect(entry.title).toBe('Lugia');
    expect(entry.setCode).toBe('NEO1');
    expect(entry.line).toEqual(['Neo Genesis', 'No. 9', 'Holofoil', '1st Edition · English, 2000']);
  });

  it('names a Japanese print and survives missing fields', () => {
    const entry = catalogueEntry(
      { name: 'ブラッキーVMAX', language: 'ja', set: { id: 's6a', name: 'Eevee Heroes' } },
      { onePiece: false }
    );
    expect(entry.line).toEqual(['Eevee Heroes', 'Standard', 'Japanese']);
    expect(catalogueEntry({ name: 'Mystery' }, { onePiece: false }).line).toEqual([
      'Standard',
      'English',
    ]);
  });

  it('writes a One Piece print with its treatment and rarity', () => {
    const entry = catalogueEntry(
      {
        name: 'Monkey.D.Luffy (119) (Alternate Art) (Manga)',
        number: 'OP05-119',
        rarity: 'SEC',
        set: { id: 'OP-05', name: 'Awakening of the New Era' },
      },
      { onePiece: true }
    );
    expect(entry.title).toBe('Monkey.D.Luffy');
    expect(entry.line).toEqual([
      'Awakening of the New Era',
      'OP05-119',
      'Alternate Art, Manga',
      'Rarity SEC',
    ]);
    expect(catalogueEntry({ name: 'Shanks' }, { onePiece: true }).finish).toBe('Standard print');
  });

  it('labels feeds in collector terms', () => {
    expect(sourceLabel('catalog_fallback')).toBe('Catalog snapshot');
    expect(sourceLabel('tcgcsv')).toBe('TCGplayer daily file');
    expect(sourceLabel(undefined)).toBe('Source not recorded');
    expect(sourceLabel('some_new_feed')).toBe('some new feed');
  });
});

describe('plate of the day', () => {
  it('is stable within a calendar day and turns over at midnight', () => {
    const morning = new Date(2026, 11, 18, 0, 5);
    const night = new Date(2026, 11, 18, 23, 55);
    const next = new Date(2026, 11, 19, 0, 5);
    expect(plateOfDay(4, morning)).toBe(plateOfDay(4, night));
    expect(plateOfDay(4, next)).toBe((plateOfDay(4, morning) + 1) % 4);
    expect(plateOfDay(0, morning)).toBe(0);
  });

  it('numbers plates in roman', () => {
    expect([1, 2, 3, 4, 5, 9, 14].map(toRoman)).toEqual(['I', 'II', 'III', 'IV', 'V', 'IX', 'XIV']);
  });
});

describe('observedOnly', () => {
  it('sets carried-forward rows aside and counts the days left with nothing observed', () => {
    const rows = [
      { date: '2026-11-01', price: 10, source: 'tcgcsv' },
      { date: '2026-11-02', price: 10, source: 'tcgcsv', carriedForward: false },
      // Same day: one feed observed, another only repeated itself. The day was still observed.
      { date: '2026-11-03T00:00:00Z', price: 11, source: 'tcgdex' },
      { date: '2026-11-03', price: 10, source: 'catalog_fallback', carriedForward: true },
      { date: '2026-11-04', price: 10, source: 'catalog_fallback', carriedForward: true },
      { date: '2026-11-05', price: 10, source: 'catalog_fallback', carriedForward: true },
      { date: '2026-11-05', price: 11, source: 'tcgdex', carriedForward: true },
    ];
    const { rows: kept, excluded } = observedOnly(rows);
    expect(kept.map((r) => r.date)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03T00:00:00Z']);
    expect(excluded).toEqual({ carriedRows: 4, silentDays: 2 });
  });

  it('keeps everything when a feed does not flag its rows', () => {
    const rows = [
      { date: '2026-11-01', price: 10 },
      { date: '2026-11-02', price: 10, carriedForward: null },
    ];
    expect(observedOnly(rows)).toEqual({ rows, excluded: { carriedRows: 0, silentDays: 0 } });
  });
});

describe('markCatalogRead', () => {
  const now = new Date(2026, 11, 18, 9, 0, 0);
  const history = [
    { date: '2026-11-28', price: 154.02, source: 'optcg' },
    { date: '2026-11-29', price: 152.76, source: 'optcg' },
    { date: '2026-12-18', price: 152.76, source: 'optcg' },
  ];

  it('labels a row that restates the catalog price under today’s date', () => {
    const marked = markCatalogRead(history, 152_76, now);
    expect(marked.map((r) => r.source)).toEqual(['optcg', 'optcg', CATALOG_READ]);
    expect(history[2].source).toBe('optcg');
  });

  it('accepts the server’s calendar day being one off the reader’s', () => {
    const late = [{ date: '2026-12-19', price: 152.76, source: 'optcg' }];
    expect(markCatalogRead(late, 152_76, now)[0].source).toBe(CATALOG_READ);
  });

  it('leaves an older row, a different price or an unknown catalog price alone', () => {
    expect(markCatalogRead(history.slice(0, 2), 152_76, now).map((r) => r.source)).toEqual([
      'optcg',
      'optcg',
    ]);
    expect(markCatalogRead(history, 150_00, now)).toBe(history);
    expect(markCatalogRead(history, null, now)).toBe(history);
    expect(markCatalogRead([], 152_76, now)).toEqual([]);
  });
});
