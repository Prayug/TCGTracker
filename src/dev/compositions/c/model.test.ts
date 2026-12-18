import { describe, expect, it } from 'vitest';
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import type { GradedPriceEntry } from '../../../services/gradedPricesApi';
import {
  assignLanes,
  bandRuns,
  centsScale,
  checkQuote,
  formatDay,
  logScale,
  onePieceBaseName,
  onePieceFamily,
  onePieceNumberFromId,
  onePieceQualifiers,
  parseMoneyToCents,
  pokemonFamily,
  seriesStats,
} from './model';

const pokemon = (over: Partial<PokemonCard> & { id: string; number: string }): PokemonCard => ({
  name: 'Moonlit Fox VMAX',
  images: { small: '', large: '' },
  set: { id: 'zz1', name: 'Paper Skies', releaseDate: '2021/08/27', total: 200 },
  ...over,
});

const op = (image: string, name: string, setId: string, price?: number): OnePieceCard => ({
  id: `${setId}::${image}::${name}`,
  name,
  images: { small: '', large: '' },
  set: { id: setId, name: `Set ${setId}` },
  number: 'ZZ01-119',
  marketPrice: price,
  cardImageId: image,
});

const grade = (grader: string, g: string, price: number | null): GradedPriceEntry => ({
  grader,
  grade: g,
  price,
  soldListings: 12,
});

describe('pokemonFamily', () => {
  const anchor = pokemon({
    id: 'zz1-215',
    number: '215',
    preferredVariant: 'holofoil',
    marketPrice: 2145.1,
    tcgplayer: {
      prices: { reverseHolofoil: { market: 30 }, holofoil: { market: 2264.7, low: 1700 } },
    },
  });
  const others = [
    pokemon({
      id: 'zz2-TG23',
      number: 'TG23',
      marketPrice: 99.84,
      set: { id: 'zz2', name: 'Later Set', releaseDate: '2022/02/25', total: 30 },
    }),
    pokemon({ id: 'zz1-95', number: '95', marketPrice: 26.12 }),
    pokemon({ id: 'zz1-215', number: '215' }),
    pokemon({ id: 'zz1-9', number: '9', name: 'Moonlit Fox V' }),
    pokemon({ id: 'zz1-214', number: '214' }),
  ];
  const graded = [
    grade('ungraded', 'ungraded', 1441.27),
    grade('cgc', '10', 2430),
    grade('psa', '10', 3237.83),
    grade('tag', '10', null),
  ];
  const family = pokemonFamily(anchor, others, graded);

  it('leads with the preferred finish, then other finishes, graded holders and other prints', () => {
    expect(family.map((s) => s.key)).toEqual([
      'finish:zz1-215:holofoil',
      'finish:zz1-215:reverseHolofoil',
      'grade:zz1-215:psa:10',
      'grade:zz1-215:cgc:10',
      'print:zz1-95',
      'print:zz1-214',
      'print:zz2-TG23',
    ]);
  });

  it('never lists the anchor twice, a different card name, the raw guide or an unpriced grade', () => {
    const keys = family.map((s) => s.key);
    expect(keys).not.toContain('print:zz1-215');
    expect(keys).not.toContain('print:zz1-9');
    expect(keys.some((k) => k.includes('ungraded') || k.includes('tag'))).toBe(false);
  });

  it('keeps an unknown price unknown instead of zero', () => {
    expect(family.find((s) => s.key === 'print:zz1-214')?.price).toBeNull();
    expect(family.find((s) => s.key === 'grade:zz1-215:psa:10')?.priceKind).toBe('Sold average');
  });

  it('files frames by set in release order', () => {
    expect(bandRuns(family).map((r) => [r.band.id, r.items.length])).toEqual([
      ['zz1', 6],
      ['zz2', 1],
    ]);
  });
});

describe('onePieceFamily', () => {
  const cards = [
    op('ZZ01-119_p2', 'Captain.D.Rook (119) (Alternate Art) (Manga)', 'ZZ-01', 3915.86),
    op('ZZ01-119', 'Captain.D.Rook (119)', 'ZZ-01', 27.17),
    op('ZZ01-119_p6', 'Captain.D.Rook (Wanted Poster)', 'ZZ-09', 599.91),
    op('ZZ01-119', 'Captain.D.Rook (Championship 2023) [Serial Number]', 'ZZP', 0),
    op('ZZ01-119_p1', 'Captain.D.Rook (119) (Alternate Art)', 'ZZ-01', 152.76),
    { ...op('ZZ02-001', 'Someone Else', 'ZZ-02', 5), number: 'ZZ02-001' },
  ];

  it('reads the shared number from a catalog id or a bare number', () => {
    expect(onePieceNumberFromId('ZZ-01::ZZ01-119_p2::Captain.D.Rook (119)')).toBe('ZZ01-119');
    expect(onePieceNumberFromId('PRB-01::OP05-119_r1::x')).toBe('OP05-119');
    expect(onePieceNumberFromId('ZZ01-119')).toBe('ZZ01-119');
  });

  it('anchors a bare number on the plain base print and files its set first, cheapest first', () => {
    const { anchor, siblings } = onePieceFamily('ZZ01-119', cards, []);
    expect(anchor?.id).toBe('ZZ-01::ZZ01-119::Captain.D.Rook (119)');
    expect(siblings.map((s) => s.label)).toEqual([
      'Base print',
      'Alternate Art',
      'Alternate Art · Manga',
      'Wanted Poster',
      'Championship 2023 · Serial Number',
    ]);
    expect(siblings.every((s) => s.card.number === 'ZZ01-119')).toBe(true);
  });

  it('anchors on the exact parallel when the id names one, and treats a zero price as unknown', () => {
    const id = 'ZZ-09::ZZ01-119_p6::Captain.D.Rook (Wanted Poster)';
    const { anchor, siblings } = onePieceFamily(id, cards, [grade('psa', '10', 900)]);
    expect(anchor?.id).toBe(id);
    expect(siblings[0].key).toBe(`print:${id}`);
    expect(siblings[1].key).toBe(`grade:${id}:psa:10`);
    expect(siblings.find((s) => s.label.startsWith('Championship'))?.price).toBeNull();
  });

  it('returns no family when nothing shares the number', () => {
    expect(onePieceFamily('ZZ77-001', cards, [])).toEqual({ anchor: null, siblings: [] });
  });

  it('strips qualifiers from the name and keeps them as labels', () => {
    expect(onePieceBaseName('Captain.D.Rook (119) (Alternate Art) (Manga)')).toBe('Captain.D.Rook');
    expect(onePieceBaseName('Old.D.King - OP09-118 (SP) (Wanted Poster)')).toBe('Old.D.King');
    expect(onePieceQualifiers('Captain.D.Rook (OP05-119) (Reprint)', 'OP05-119')).toEqual([
      'Reprint',
    ]);
  });
});

describe('scales', () => {
  it('places prices by ratio and reports the spread', () => {
    const s = logScale([10, 100, 1000]);
    expect(s.collapsed).toBe(false);
    expect(s.pos(100)).toBeCloseTo(0.5, 6);
    expect(s.pos(100) - s.pos(10)).toBeCloseTo(s.pos(1000) - s.pos(100), 6);
    expect(s.decades).toEqual([10, 100, 1000]);
    expect(s.spread).toBe(100);
  });

  it('collapses when there is one distinct value to the cent', () => {
    expect(logScale([42.001, 42.004]).collapsed).toBe(true);
    expect(logScale([42]).collapsed).toBe(true);
    expect(logScale([]).collapsed).toBe(true);
    expect(logScale([42, 42.01]).collapsed).toBe(false);
  });

  it('centsScale round-trips a position and collapses on one value', () => {
    const s = centsScale([100_00, 200_00, 150_00]);
    expect(s.collapsed).toBe(false);
    expect(s.at(s.pos(150_00))).toBe(150_00);
    expect(s.pos(s.lo)).toBe(0);
    expect(s.pos(s.hi)).toBe(1);
    expect(centsScale([391_586, 391_586]).collapsed).toBe(true);
    expect(centsScale([391_586, 391_587]).collapsed).toBe(false);
  });

  it('assigns label lanes so neighbours in a lane are at least the gap apart', () => {
    const xs = [100, 104, 108, 140, 141, 300];
    const lanes = assignLanes(xs, 26);
    expect(lanes).toEqual([0, 1, 2, 0, 1, 0]);
    for (let lane = 0; lane <= Math.max(...lanes); lane += 1) {
      const inLane = xs.filter((_, i) => lanes[i] === lane).sort((a, b) => a - b);
      inLane.forEach((x, i) => i > 0 && expect(x - inLane[i - 1]).toBeGreaterThanOrEqual(26));
    }
  });
});

describe('seriesStats', () => {
  it('summarises what was observed, in cents, and counts gaps', () => {
    const s = seriesStats([
      { date: '2026-06-01', price: 100 },
      { date: '2026-06-02', price: 90.1 },
      { date: '2026-07-20', price: 110.3 },
    ]);
    expect(s.n).toBe(3);
    expect(s.low?.price).toBe(90.1);
    expect(s.high?.date).toBe('2026-07-20');
    expect(s.changeCents).toBe(1030);
    expect(s.changePct).toBe(10.3);
    expect(s.gaps).toBe(1);
    expect(s.spanDays).toBe(49);
    expect(s.flat).toBe(false);
  });

  it('calls a repeated quote flat, and an empty or single series neither flat nor changed', () => {
    const flat = seriesStats([
      { date: '2026-06-01', price: 3915.86 },
      { date: '2026-06-02', price: 3915.86 },
      { date: '2026-06-03', price: 3915.86 },
    ]);
    expect(flat.flat).toBe(true);
    expect(flat.unique).toBe(1);
    expect(flat.changeCents).toBe(0);
    const one = seriesStats([{ date: '2026-06-01', price: 5 }]);
    expect(one.flat).toBe(false);
    expect(one.changeCents).toBeNull();
    const none = seriesStats([{ date: '2026-06-01', price: 0 }]);
    expect(none.n).toBe(0);
    expect(none.first).toBeNull();
  });
});

describe('money', () => {
  it('parses dollars to exact cents and refuses anything else', () => {
    expect(parseMoneyToCents('$1,900.5')).toBe(190_050);
    expect(parseMoneyToCents('19.99')).toBe(1999);
    expect(parseMoneyToCents('0')).toBe(0);
    expect(parseMoneyToCents('0.07')).toBe(7);
    expect(parseMoneyToCents('')).toBeNull();
    expect(parseMoneyToCents('-5')).toBeNull();
    expect(parseMoneyToCents('12.345')).toBeNull();
    expect(parseMoneyToCents('abc')).toBeNull();
  });
});

describe('checkQuote', () => {
  const base = { referenceCents: 214_510, evidence: 'exact' as const };

  it('asks for a quote before saying anything', () => {
    expect(checkQuote({ ...base, quoteCents: null, shippingCents: null }).status).toBe(
      'need-quote'
    );
  });

  it('never judges against a missing reference', () => {
    const r = checkQuote({
      quoteCents: 5000,
      shippingCents: 500,
      referenceCents: null,
      evidence: 'exact',
    });
    expect(r.status).toBe('no-reference');
    expect(r.allInCents).toBe(5500);
    expect(r.diffCents).toBeNull();
  });

  it('compares the all-in price in cents and reports a signed percent', () => {
    const r = checkQuote({ ...base, quoteCents: 190_000, shippingCents: 0 });
    expect(r.status).toBe('below');
    expect(r.diffCents).toBe(-24_510);
    expect(r.diffPct).toBe(-11.4);
    expect(r.shippingKnown).toBe(true);
  });

  it('treats within five percent as about market, on either side of the boundary', () => {
    expect(
      checkQuote({
        referenceCents: 10_000,
        evidence: 'exact',
        quoteCents: 10_500,
        shippingCents: 0,
      }).status
    ).toBe('near');
    expect(
      checkQuote({
        referenceCents: 10_000,
        evidence: 'exact',
        quoteCents: 10_501,
        shippingCents: 0,
      }).status
    ).toBe('above');
    expect(
      checkQuote({ referenceCents: 10_000, evidence: 'exact', quoteCents: 9_499, shippingCents: 0 })
        .status
    ).toBe('below');
  });

  it('notices a discount that shipping erases, and unknown shipping', () => {
    const r = checkQuote({ ...base, quoteCents: 210_000, shippingCents: 4_600 });
    expect(r.discountGoneAfterShipping).toBe(true);
    expect(r.allInCents).toBe(214_600);
    const unknown = checkQuote({ ...base, quoteCents: 210_000, shippingCents: null });
    expect(unknown.shippingKnown).toBe(false);
    expect(unknown.discountGoneAfterShipping).toBe(false);
  });

  it('flags quotes outside what was observed and a cheaper ask on file', () => {
    const r = checkQuote({
      ...base,
      quoteCents: 150_000,
      shippingCents: 0,
      observedLowCents: 195_494,
      observedHighCents: 238_034,
      lowestAskCents: 140_000,
    });
    expect(r.belowObserved).toBe(true);
    expect(r.aboveObserved).toBe(false);
    expect(r.cheaperAskCents).toBe(140_000);
  });

  it('with only better-condition evidence, treats the reference as a ceiling', () => {
    const under = checkQuote({
      referenceCents: 10_000,
      evidence: 'ceiling',
      quoteCents: 9_900,
      shippingCents: 0,
      observedLowCents: 9_950,
    });
    expect(under.status).toBe('under-ceiling');
    expect(under.belowObserved).toBe(false);
    expect(
      checkQuote({
        referenceCents: 10_000,
        evidence: 'ceiling',
        quoteCents: 10_000,
        shippingCents: 0,
      }).status
    ).toBe('over-ceiling');
  });
});

describe('formatDay', () => {
  const now = new Date('2026-12-18T20:00:00Z');
  it('reads dates as UTC days and adds the year only when it differs', () => {
    expect(formatDay('2026-12-18', now)).toBe('Dec 18');
    expect(formatDay('2026-12-18 09:21:49', now)).toBe('Dec 18');
    expect(formatDay('2021-09-01', now)).toBe('Sep 1, 2021');
    expect(formatDay(null, now)).toBeNull();
    expect(formatDay('not a date', now)).toBeNull();
  });
});
