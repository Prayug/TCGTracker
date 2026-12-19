import {
  OP_PARALLELS,
  SEED_AS_OF,
  SEED_HISTORY_DAYS,
  addDays,
  gradeLadder,
  placeholderImage,
  priceSeries,
  seedOnePiecePrints,
  seedPokemonCards,
} from '../seedData';

describe('synthetic seed data', () => {
  const cards = seedPokemonCards();
  const byId = new Map(cards.map((card) => [card.cardId, card]));

  it('is a pure function of its inputs', () => {
    expect(JSON.stringify(seedPokemonCards())).toBe(JSON.stringify(cards));
    expect(JSON.stringify(seedOnePiecePrints())).toBe(JSON.stringify(seedOnePiecePrints()));
    const options = { key: 'swsh7|215|umbreonvmax|holofoil', base: 1482, asOf: SEED_AS_OF };
    expect(priceSeries(options)).toEqual(priceSeries(options));
  });

  it('numbers Evolving Skies completely and keeps the reconciliation card', () => {
    const numbers = cards
      .filter((card) => card.setId === 'swsh7')
      .map((card) => Number(card.number));
    expect(numbers).toEqual(Array.from({ length: 237 }, (_, i) => i + 1));
    const umbreon = byId.get('swsh7-215');
    expect(umbreon?.name).toBe('Umbreon VMAX');
    expect(umbreon?.finishes.map((f) => f.variantKey)).toEqual(['holofoil']);
    expect(umbreon?.graded).toBeDefined();
    const finishes = new Set(cards.flatMap((card) => card.finishes.map((f) => f.variantKey)));
    expect([...finishes]).toEqual(
      expect.arrayContaining(['normal', 'reverseHolofoil', 'holofoil'])
    );
  });

  it('gives Base Set Charizard its edition variants and includes Japanese prints', () => {
    expect(byId.get('base1-4')?.finishes.map((f) => f.variantKey)).toEqual([
      'holofoil',
      'unlimitedHolofoil',
      '1stEditionHolofoil',
    ]);
    const japanese = cards.filter((card) => card.language === 'ja');
    expect(japanese.length).toBeGreaterThanOrEqual(5);
    for (const card of japanese) expect(card.matchName).toMatch(/^[\x20-\x7e]+$/);
  });

  it('ends every series on the as-of date at the stated price', () => {
    const series = priceSeries({ key: 'any', base: 12.34, asOf: SEED_AS_OF });
    expect(series).toHaveLength(SEED_HISTORY_DAYS);
    expect(series[series.length - 1]).toEqual({ date: SEED_AS_OF, price: 12.34 });
    expect(series[0].date).toBe(addDays(SEED_AS_OF, -(SEED_HISTORY_DAYS - 1)));
    expect(SEED_HISTORY_DAYS).toBeGreaterThanOrEqual(120);
    for (const point of series) expect(Math.round(point.price * 100)).toBeGreaterThan(0);
  });

  it('covers the awkward shapes: flat, one observation, none, gaps', () => {
    const at = (shape: Parameters<typeof priceSeries>[0]['shape']) =>
      priceSeries({ key: 'shape', base: 5, asOf: SEED_AS_OF, shape });
    expect(new Set(at('flat').map((p) => p.price))).toEqual(new Set([5]));
    expect(at('single')).toEqual([{ date: SEED_AS_OF, price: 5 }]);
    expect(at('none')).toEqual([]);
    expect(at('gappy').length).toBeLessThan(SEED_HISTORY_DAYS);
    expect(at('gappy')[at('gappy').length - 1].date).toBe(SEED_AS_OF);
    expect(at('outage')).toHaveLength(SEED_HISTORY_DAYS - 9);
  });

  it('moves prices gradually, with risers and fallers over the last 30 days', () => {
    let up = 0;
    let down = 0;
    for (const card of cards.filter((c) => c.setId === 'swsh7')) {
      const finish = card.finishes[0];
      if (finish.shape !== 'walk' || finish.base < 2) continue;
      const series = priceSeries({
        key: `${card.cardId}:${finish.variantKey}`,
        base: finish.base,
        asOf: SEED_AS_OF,
      });
      const change = series[series.length - 1].price / series[series.length - 31].price - 1;
      if (change > 0.08) up++;
      if (change < -0.08) down++;
      for (let i = 1; i < series.length; i++) {
        expect(Math.abs(series[i].price / series[i - 1].price - 1)).toBeLessThan(0.06);
      }
    }
    expect(up).toBeGreaterThanOrEqual(5);
    expect(down).toBeGreaterThanOrEqual(5);
  });

  it('seeds OP05-119 and numbers with several parallel arts', () => {
    const prints = seedOnePiecePrints();
    const luffy = prints.filter((print) => print.cardSetId === 'OP05-119');
    expect(luffy.map((print) => print.cardImageId)).toEqual([
      'OP05-119',
      'OP05-119_p1',
      'OP05-119_p2',
      'OP05-119_p3',
    ]);
    expect(new Set(prints.map((print) => print.catalogId)).size).toBe(prints.length);
    for (const [number, count] of Object.entries(OP_PARALLELS)) {
      expect(prints.filter((print) => print.cardSetId === number)).toHaveLength(count);
    }
    expect(
      prints.filter((print) => print.setId === 'OP-05' && !print.cardImageId.includes('_p'))
    ).toHaveLength(119);
  });

  it('builds a grade ladder that rises 8 < 9 < 10 above raw', () => {
    const ladder = gradeLadder('swsh7-215:holofoil', 1482, 2.4);
    const price = (grader: string, grade: string) =>
      ladder.find((point) => point.grader === grader && point.grade === grade)?.price ?? Number.NaN;
    expect(price('ungraded', 'ungraded')).toBe(1482);
    expect(price('psa', '8')).toBeGreaterThan(1482);
    expect(price('psa', '9')).toBeGreaterThan(price('psa', '8'));
    expect(price('psa', '10')).toBeGreaterThan(price('psa', '9'));
    expect(price('psa', '10')).toBeCloseTo(1482 * 2.4, 2);
  });

  it('labels placeholder art as a fixture', () => {
    const image = decodeURIComponent(placeholderImage('Umbreon <VMAX>', '215', 'Evolving Skies'));
    expect(image.startsWith('data:image/svg+xml')).toBe(true);
    expect(image).toContain('Fixture placeholder');
    expect(image).toContain('Umbreon &lt;VMAX&gt;');
  });
});
