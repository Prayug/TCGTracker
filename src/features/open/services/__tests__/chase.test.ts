import { describe, expect, it } from 'vitest';
import { topChasePulls } from '../onePiecePackService';
import type { PullCard, RarityPools } from '../../types';

const card = (id: string, rarity: PullCard['rarity'], marketPrice?: number): PullCard => ({
  id,
  name: `Card ${id}`,
  number: id,
  rarity,
  marketPrice,
  isChase: true,
});

function pools(partial: Partial<RarityPools>): RarityPools {
  return {
    C: [],
    UC: [],
    R: [],
    L: [],
    SR: [],
    SEC: [],
    AA: [],
    LAA: [],
    SP: [],
    TR: [],
    MANGA: [],
    SAA: [],
    DON: [],
    ...partial,
  };
}

describe('the top pulls shown before a set is opened', () => {
  it('ranks chase cards by market price and keeps the five best', () => {
    const top = topChasePulls(
      pools({
        SEC: [card('S1', 'SEC', 38.08), card('S2', 'SEC', 45.63)],
        AA: [card('A1', 'AA', 2.67), card('A2', 'AA', 319.38), card('A3', 'AA', 1.87)],
        MANGA: [card('M1', 'MANGA', 900)],
        SR: [card('R1', 'SR', 5000)],
      })
    );
    expect(top.map((pull) => pull.id)).toEqual(['M1', 'A2', 'S2', 'S1', 'A1']);
  });

  it('leaves unpriced cards out instead of ranking them as $0, and lists a card once', () => {
    const shared = card('X1', 'SP', 12);
    const top = topChasePulls(
      pools({
        SP: [shared, card('X2', 'SP'), card('X3', 'SP', 0)],
        TR: [shared],
      })
    );
    expect(top.map((pull) => pull.id)).toEqual(['X1']);
  });

  it('breaks price ties by card id, so the strip is the same on every load', () => {
    const top = topChasePulls(pools({ SEC: [card('B', 'SEC', 10), card('A', 'SEC', 10)] }));
    expect(top.map((pull) => pull.id)).toEqual(['A', 'B']);
  });
});
