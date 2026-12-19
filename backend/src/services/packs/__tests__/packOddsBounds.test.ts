/**
 * The pack page's "Lowest pull" and "Top pull" are cards the pool can really
 * deliver, not the edges of the outer brackets: a $1,000-2,000 bracket whose
 * dearest card is $1,482 has a top pull of $1,482.
 */
import { findPack } from '../packConfig';
import { buildPoolIndex, computePackOdds, PackPoolEntry } from '../packDraw';

const silver = findPack('silver-100')!;

function entry(n: number, priceCents: number, psa10Cents: number | null = null): PackPoolEntry {
  return {
    identity: `boundset|${n}|card${n}`,
    cardId: `bound-${n}`,
    name: `Bound Card ${n}`,
    setId: 'bound',
    setName: 'Bound Set',
    number: String(n),
    rarity: 'Rare',
    imageSmall: null,
    imageLarge: null,
    priceCents,
    psa10Cents,
    band: 'modern',
    priceDate: '2026-12-05',
  };
}

describe('the lowest and top pull of a pack', () => {
  const rows = silver.brackets.normal;
  const floor = rows[0].minCents;
  const top = rows[rows.length - 1];

  it('are the cheapest and dearest cards inside the live brackets', () => {
    const entries = [
      entry(1, floor - 1), // below every bracket: never pullable
      entry(2, floor + 37),
      entry(3, floor + 900),
      entry(4, top.minCents + 48_200), // the dearest card, well under the top edge
      entry(5, top.maxCents + 1), // above every bracket: never pullable
    ];
    const odds = computePackOdds(buildPoolIndex(entries, false), silver, 'normal');
    expect(odds.lowestCents).toBe(floor + 37);
    expect(odds.highestCents).toBe(top.minCents + 48_200);
    expect(odds.highestCents).toBeLessThan(top.maxCents);
  });

  it('count a graded slab when it is the dearest pullable copy', () => {
    const slabCents = top.minCents + 10_000;
    const entries = [entry(1, floor + 5), entry(2, floor + 600, slabCents)];
    const odds = computePackOdds(buildPoolIndex(entries, true), silver, 'normal');
    expect(odds.highestCents).toBe(slabCents);
  });

  it('are unknown, not zero, when nothing in the pool fits the pack', () => {
    const odds = computePackOdds(buildPoolIndex([entry(1, floor - 1)], false), silver, 'normal');
    expect(odds.available).toBe(false);
    expect(odds.lowestCents).toBeNull();
    expect(odds.highestCents).toBeNull();
  });
});
