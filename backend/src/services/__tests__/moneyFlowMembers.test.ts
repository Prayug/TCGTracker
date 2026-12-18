import type { MoneyFlowEra, MoneyFlowFinish, MoneyFlowSpecial } from '@tcgtracker/shared';
import {
  buildMoneyFlowFromTagged,
  listMoneyFlowMembers,
  type TaggedMover,
} from '../moneyFlowAggregate';
import { splitOtherGame } from '../moneyFlowService';
import type { MoverMember } from '../moverSummaryService';

function tagged(
  cardId: string,
  previousPrice: number,
  currentPrice: number,
  era: MoneyFlowEra,
  finish: MoneyFlowFinish,
  specials: MoneyFlowSpecial[] = []
): TaggedMover {
  const changePercent = Math.round(((currentPrice - previousPrice) / previousPrice) * 10000) / 100;
  return {
    changePercent,
    currentPrice,
    previousPrice,
    dollarMove: currentPrice - previousPrice,
    era,
    finish,
    specials,
    uniqueIdentifier: finish === 'raw' ? `uid-${cardId}` : null,
    exemplar: {
      productName: cardId,
      changePercent,
      currentPrice,
      previousPrice,
      imageSmall: null,
      imageLarge: null,
      cardId,
      setId: cardId.split('-')[0],
      setName: null,
      rarity: 'Rare Holo',
      finish,
    },
  };
}

const UNIVERSE: TaggedMover[] = [
  tagged('swsh7-215', 1080.35, 1482, 'modern', 'raw'),
  tagged('swsh7-209', 474.14, 639.63, 'modern', 'psa10'),
  // A second PSA 10 series for the same card: only the larger dollar move is kept.
  tagged('swsh7-209', 500, 510, 'modern', 'psa10'),
  tagged('base1-4', 6336.01, 6100, 'vintage', 'raw'),
  tagged('base1-2', 12, 10, 'vintage', 'raw'),
  tagged('swsh7-150', 25, 25, 'modern', 'raw'),
];

describe('money flow member rows', () => {
  it('lists every tracked print once with its move in integer cents', () => {
    const flow = buildMoneyFlowFromTagged(30, UNIVERSE, '2026-12-18', 4, '2026-12-18T00:00:00Z');
    expect(flow.membersTotal).toBe(5);
    expect(flow.members.map((m) => m.cardId)).toEqual([
      'swsh7-215',
      'base1-4',
      'swsh7-209',
      'base1-2',
      'swsh7-150',
    ]);
    const umbreon = flow.members[0];
    expect([umbreon.previousCents, umbreon.currentCents, umbreon.moveCents]).toEqual([
      108035, 148200, 40165,
    ]);
    for (const m of flow.members) {
      expect(Number.isInteger(m.moveCents)).toBe(true);
      expect(m.moveCents).toBe(m.currentCents - m.previousCents);
    }
  });

  it('sums each segment to the net dollar move the overview reports for it', () => {
    const flow = buildMoneyFlowFromTagged(30, UNIVERSE, '2026-12-18');
    for (const cohort of flow.eraFinishes) {
      const rows = flow.members.filter((m) => m.era === cohort.era && m.finish === cohort.finish);
      expect(rows).toHaveLength(cohort.sampleSize);
      const sum = rows.reduce((n, m) => n + m.moveCents, 0);
      // Rounding each end to the cent moves a print's figure by at most one cent.
      expect(Math.abs(sum - Math.round(cohort.netDollarMove * 100))).toBeLessThanOrEqual(
        rows.length
      );
    }
  });

  it('caps the list at the largest dollar moves in a fixed order', () => {
    const rows = listMoneyFlowMembers(UNIVERSE.slice(0, 2).concat(UNIVERSE.slice(3)), 2, 0);
    expect(rows.map((m) => m.cardId)).toEqual(['swsh7-215', 'base1-4']);
    const tie = [tagged('b-1', 10, 11, 'modern', 'raw'), tagged('a-1', 10, 11, 'modern', 'raw')];
    expect(listMoneyFlowMembers(tie).map((m) => m.cardId)).toEqual(['a-1', 'b-1']);
    expect(listMoneyFlowMembers([...tie].reverse()).map((m) => m.cardId)).toEqual(['a-1', 'b-1']);
  });

  it('keeps the percent leaders of each side past the cap, so a percent ranking is not only big dollars', () => {
    const universe = [
      tagged('big-up', 1000, 1100, 'modern', 'raw'), // +$100, +10%
      tagged('big-down', 1000, 920, 'modern', 'raw'), // -$80, -8%
      tagged('mid-up', 200, 230, 'modern', 'raw'), // +$30, +15%
      tagged('cheap-double', 8, 16, 'modern', 'raw'), // +$8, +100%
      tagged('cheap-crash', 10, 5, 'modern', 'raw'), // -$5, -50%
      tagged('cheap-flat', 9, 9, 'modern', 'raw'), // unchanged
    ];
    const rows = listMoneyFlowMembers(universe, 2, 1);
    // Two by dollars, plus the largest percent rise and the largest percent fall.
    expect(rows.map((m) => m.cardId)).toEqual([
      'big-up',
      'big-down',
      'cheap-double',
      'cheap-crash',
    ]);
    // Under the cap nothing is added and nothing is lost.
    expect(listMoneyFlowMembers(universe, 10, 1)).toHaveLength(6);
    // The same rows whatever order they arrive in.
    expect(listMoneyFlowMembers([...universe].reverse(), 2, 1).map((m) => m.key)).toEqual(
      rows.map((m) => m.key)
    );
  });

  it('lists nothing for a window with no qualifying prints', () => {
    const flow = buildMoneyFlowFromTagged(7, []);
    expect(flow.members).toEqual([]);
    expect(flow.membersTotal).toBe(0);
  });
});

describe('other games on a Pokémon feed', () => {
  const member = (key: string, cardId: string | null): MoverMember =>
    ({
      key,
      cardId,
      currentPrice: 120,
      previousPrice: 100,
      changePercent: 20,
      info: null,
      meta: {},
    }) as unknown as MoverMember;

  it('sets One Piece slabs aside from the Pokémon overview and counts them', () => {
    const { kept, dropped } = splitOtherGame([
      member('swsh7-215|holofoil', 'swsh7-215'),
      member(
        'OP-05::OP05-119_p3::Monkey.D.Luffy (Parallel)|normal',
        'OP-05::OP05-119_p3::Monkey.D.Luffy (Parallel)'
      ),
      member('OP-01::OP01-120::Shanks|normal', null),
      member('sv2a-201|holofoil', 'sv2a-201'),
    ]);
    expect(kept.map((m) => m.cardId)).toEqual(['swsh7-215', 'sv2a-201']);
    expect(dropped).toBe(2);
  });
});
