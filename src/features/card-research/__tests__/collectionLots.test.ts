import { describe, expect, it } from 'vitest';
import type { VaultLot } from '@tcgtracker/shared';
import { latestPaidCents, lotsForPrint } from '../collectionLots';

const lot = (over: Partial<VaultLot>): VaultLot =>
  ({
    lotId: 'l',
    game: 'pokemon',
    cardId: 'base1-4',
    cardName: 'Charizard',
    variant: 'unlimitedHolofoil',
    condition: 'near-mint',
    quantity: 1,
    cost: { state: 'known', unitCents: 40_000 },
    acquisition: null,
    acquiredAt: '2026-10-01',
    notes: null,
    grade: null,
    card: null,
    extra: null,
    links: [],
    sales: [],
    origin: 'device',
    gameSource: 'explicit',
    version: 1,
    createdVersion: 1,
    deletedAt: null,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...over,
  }) as VaultLot;

const lots = [
  lot({ lotId: 'a', acquiredAt: '2026-09-01', cost: { state: 'known', unitCents: 35_000 } }),
  lot({ lotId: 'b', acquiredAt: '2026-11-01', cost: { state: 'unknown' } }),
  lot({ lotId: 'c', variant: '1stEditionHolofoil', cost: { state: 'known', unitCents: 600_000 } }),
  lot({
    lotId: 'd',
    grade: { company: 'psa', grade: '9' },
    cost: { state: 'known', unitCents: 300_000 },
  }),
  lot({ lotId: 'e', deletedAt: '2026-12-01T00:00:00Z' }),
  lot({ lotId: 'f', cardId: 'base1-2' }),
];

describe('lotsForPrint', () => {
  it('lists held lots of this card, this finish first and newest first, without tombstones', () => {
    const lines = lotsForPrint(lots, 'base1-4', 'unlimitedHolofoil');
    expect(lines.map((l) => l.lotId)).toEqual(['b', 'd', 'a', 'c']);
    expect(lines.find((l) => l.lotId === 'c')?.sameFinish).toBe(false);
  });

  it('says unknown cost as unknown, never $0', () => {
    const lines = lotsForPrint(lots, 'base1-4', 'unlimitedHolofoil');
    expect(lines.find((l) => l.lotId === 'b')?.cost).toBe('Cost unknown');
    expect(lines.find((l) => l.lotId === 'a')?.cost).toBe('$350.00 each');
    expect(lines.find((l) => l.lotId === 'd')?.holding).toBe('PSA 9 holder');
  });
});

describe('latestPaidCents', () => {
  it('takes the newest known raw cost of this finish, skipping unknown costs, slabs and other finishes', () => {
    expect(latestPaidCents(lots, 'base1-4', 'unlimitedHolofoil')).toBe(35_000);
  });

  it('reads only the card asked for, and is unknown when no lot records a cost', () => {
    expect(latestPaidCents(lots, 'base1-2', 'unlimitedHolofoil')).toBe(40_000);
    expect(latestPaidCents([lot({ cost: { state: 'unknown' } })], 'base1-4', null)).toBeNull();
  });
});
