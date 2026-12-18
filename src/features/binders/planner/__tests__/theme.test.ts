import { describe, expect, it } from 'vitest';
import { featuredShare, namesList } from '../theme';
import type { PlanConstraints, PlannedPocket } from '../types';

const pocket = (n: number, patch: Partial<PlannedPocket>): PlannedPocket => ({
  pocket: n,
  kind: 'planned',
  locked: false,
  cardId: `c-${n}`,
  lotId: null,
  name: `Card ${n}`,
  character: `Card ${n}`,
  setId: 'tst',
  setName: 'Test',
  number: String(n),
  rarity: 'Rare',
  image: null,
  colours: [],
  priceCents: 100,
  costCents: 100,
  traceRef: null,
  observedDay: '2026-12-18',
  reason: '',
  ...patch,
});

const constraints = (characters: string[]) => ({ characters }) as unknown as PlanConstraints;

describe('how much of the page shows the characters asked for', () => {
  it('counts the catalog character or a name containing it, and skips empty pockets', () => {
    const pockets = [
      pocket(0, { kind: 'owned', name: 'Umbreon VMAX', character: 'Umbreon', costCents: 0 }),
      pocket(1, { name: 'Umbreon V', character: 'Umbreon' }),
      pocket(2, { name: 'Glaceon', character: 'Glaceon' }),
      pocket(3, { name: 'Dark Umbreon', character: null }),
      pocket(4, { kind: 'empty', cardId: null, name: null, character: null }),
    ];
    expect(featuredShare({ constraints: constraints(['Umbreon']), pockets })).toEqual({
      featured: 3,
      filled: 4,
      names: ['Umbreon'],
    });
  });

  it('says nothing when no character was asked for', () => {
    expect(featuredShare({ constraints: constraints([]), pockets: [pocket(0, {})] })).toBeNull();
  });

  it('lists names as a reader would say them', () => {
    expect(namesList(['Umbreon'])).toBe('Umbreon');
    expect(namesList(['Umbreon', 'Sylveon'])).toBe('Umbreon or Sylveon');
    expect(namesList(['Umbreon', 'Sylveon', 'Espeon'])).toBe('Umbreon, Sylveon or Espeon');
  });
});
