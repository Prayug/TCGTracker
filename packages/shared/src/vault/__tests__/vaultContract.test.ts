import { describe, expect, it } from 'vitest';
import {
  applyVaultOperation,
  costFromLegacy,
  costToLegacy,
  createVaultLot,
  decodeLegacyVaultEntry,
  dollarsToCents,
  inferVaultGame,
  lotToLegacyVaultEntry,
  mergeLegacyCost,
  mergeLegacyEntry,
  parseMoneyToCents,
  parseVaultMutationBatch,
  ratioBps,
  soldQuantity,
  summarizeVaultLots,
} from '../index';
import type { CostBasis, VaultLot, VaultLotInput, VaultOperation } from '../index';

const ctx = (version: number) => ({ version, now: `2026-12-18T10:00:0${version}.000Z` });

function lotInput(overrides: Partial<VaultLotInput> = {}): VaultLotInput {
  return {
    lotId: 'lot-1',
    game: 'pokemon',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    condition: 'near-mint',
    quantity: 3,
    cost: { state: 'known', unitCents: 4000 },
    ...overrides,
  };
}

function apply(lot: VaultLot | null, op: VaultOperation, version: number): VaultLot {
  if (op.type === 'mutation.undo') throw new Error('not a lot operation');
  const outcome = applyVaultOperation(lot, op, ctx(version));
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.lot;
}

describe('money', () => {
  it('converts legacy float dollars to cents on the decimal digits', () => {
    expect(dollarsToCents(40)).toBe(4000);
    expect(dollarsToCents(0)).toBe(0);
    expect(dollarsToCents(1.005)).toBe(101);
    expect(dollarsToCents(0.1 + 0.2)).toBe(30);
    expect(dollarsToCents(2264.7)).toBe(226470);
    expect(dollarsToCents(-1)).toBeNull();
    expect(dollarsToCents(Number.NaN)).toBeNull();
    expect(dollarsToCents(null)).toBeNull();
    expect(dollarsToCents('40')).toBeNull();
  });

  it('parses typed amounts without a float and never reads a blank as zero', () => {
    expect(parseMoneyToCents('$1,240.10')).toBe(124010);
    expect(parseMoneyToCents('40')).toBe(4000);
    expect(parseMoneyToCents('40.5')).toBe(4050);
    expect(parseMoneyToCents('0.295')).toBe(30);
    expect(parseMoneyToCents('')).toBeNull();
    expect(parseMoneyToCents('abc')).toBeNull();
    expect(parseMoneyToCents('-4')).toBeNull();
  });

  it('states a ratio in basis points, or nothing when the base is zero', () => {
    expect(ratioBps(8000, 4000)).toBe(20000);
    expect(ratioBps(-1000, 4000)).toBe(-2500);
    expect(ratioBps(1, 3)).toBe(3333);
    expect(ratioBps(6000, 0)).toBeNull();
  });
});

describe('cost basis states', () => {
  const states: CostBasis[] = [
    { state: 'known', unitCents: 4000 },
    { state: 'known', unitCents: 0 },
    { state: 'unknown' },
    { state: 'legacy_unverified', unitCents: 6000 },
  ];

  it.each(states)('survives the legacy round trip: %j', (cost) => {
    expect(costFromLegacy(costToLegacy(cost))).toEqual(cost);
  });

  it('reads legacy fields the way the legacy client showed them', () => {
    expect(costFromLegacy({ purchasePrice: 40, costKnown: true })).toEqual(states[0]);
    expect(costFromLegacy({ purchasePrice: 0, costKnown: true })).toEqual(states[1]);
    expect(costFromLegacy({ purchasePrice: 40, costKnown: false })).toEqual(states[2]);
    expect(costFromLegacy({ purchasePrice: 0 })).toEqual(states[2]);
    expect(costFromLegacy({})).toEqual(states[2]);
    expect(costFromLegacy({ purchasePrice: 60 })).toEqual(states[3]);
    expect(costFromLegacy({ purchasePrice: '60' })).toEqual(states[3]);
  });

  it('does not let an unflagged echo downgrade a confirmed cost', () => {
    expect(mergeLegacyCost(states[0], { purchasePrice: 40 })).toEqual(states[0]);
    expect(mergeLegacyCost(states[1], { purchasePrice: 0 })).toEqual(states[1]);
    // A different amount or an explicit flag is a real edit.
    expect(mergeLegacyCost(states[0], { purchasePrice: 55 })).toEqual({
      state: 'legacy_unverified',
      unitCents: 5500,
    });
    expect(mergeLegacyCost(states[0], { purchasePrice: 0, costKnown: false })).toEqual(states[2]);
    expect(mergeLegacyCost(states[3], { purchasePrice: 60, costKnown: true })).toEqual({
      state: 'known',
      unitCents: 6000,
    });
  });
});

describe('legacy entries', () => {
  const entry = {
    id: 'vault-1700000000000-abc',
    card: { id: 'swsh7-215', name: 'Umbreon VMAX', set: { id: 'swsh7' } },
    purchasePrice: 1800,
    costKnown: true,
    purchaseDate: '2026-03-01T12:00:00.000Z',
    quantity: 2,
    condition: 'near-mint',
    notes: 'Table 14',
    game: 'pokemon',
    gradingResult: { grade: 9.5 },
  };

  it('decodes an entry and keeps fields the contract does not model', () => {
    const decoded = decodeLegacyVaultEntry(entry);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.gameSource).toBe('explicit');
    expect(decoded.lot).toMatchObject({
      lotId: entry.id,
      game: 'pokemon',
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      quantity: 2,
      cost: { state: 'known', unitCents: 180000 },
      acquiredAt: entry.purchaseDate,
      notes: 'Table 14',
      extra: { gradingResult: { grade: 9.5 } },
    });
  });

  it('gives the legacy client back the entry it sent', () => {
    const decoded = decodeLegacyVaultEntry(entry);
    if (!decoded.ok) throw new Error(decoded.reason);
    const lot = createVaultLot(decoded.lot, ctx(1));
    expect(lotToLegacyVaultEntry(lot)).toEqual(entry);
  });

  it('reports what it cannot decode instead of guessing', () => {
    expect(decodeLegacyVaultEntry(null).ok).toBe(false);
    expect(decodeLegacyVaultEntry({ ...entry, id: '' }).ok).toBe(false);
    expect(decodeLegacyVaultEntry({ ...entry, card: undefined }).ok).toBe(false);
    expect(decodeLegacyVaultEntry({ ...entry, card: { name: 'No id' } }).ok).toBe(false);
    expect(decodeLegacyVaultEntry({ ...entry, quantity: 0 }).ok).toBe(false);
    expect(decodeLegacyVaultEntry({ ...entry, quantity: 1.5 }).ok).toBe(false);
    expect(decodeLegacyVaultEntry({ ...entry, quantity: 'two' }).ok).toBe(false);
    expect(decodeLegacyVaultEntry({ ...entry, game: 'yugioh' }).ok).toBe(false);
  });

  it('infers the game only from the card, and says when it had to assume', () => {
    expect(inferVaultGame('OP05-119', null)).toEqual({ game: 'onepiece', gameSource: 'inferred' });
    expect(inferVaultGame('OP-05::OP05-119::Luffy', null).game).toBe('onepiece');
    expect(inferVaultGame('x', { cardColor: 'Red' }).game).toBe('onepiece');
    expect(inferVaultGame('swsh7-215', { hp: '310' })).toEqual({
      game: 'pokemon',
      gameSource: 'inferred',
    });
    expect(inferVaultGame('swsh7-215', null)).toEqual({
      game: 'pokemon',
      gameSource: 'legacy_default',
    });
  });

  it('treats a legacy echo as no change and never touches sales, links or tombstones', () => {
    const decoded = decodeLegacyVaultEntry(entry);
    if (!decoded.ok) throw new Error(decoded.reason);
    let lot = createVaultLot(decoded.lot, ctx(1));
    const echo = decodeLegacyVaultEntry(lotToLegacyVaultEntry(lot));
    if (!echo.ok) throw new Error(echo.reason);
    expect(mergeLegacyEntry(lot, echo.lot, echo.costFields)).toEqual({
      action: 'unchanged',
      notices: [],
    });

    lot = apply(
      lot,
      {
        type: 'lot.sell',
        lotId: lot.lotId,
        sale: { saleId: 's1', quantity: 1, unitPriceCents: 250000, soldAt: '2026-06-01' },
      },
      2
    );
    // A stale client still believes it holds two copies.
    const stale = mergeLegacyEntry(lot, { ...echo.lot, notes: 'edited' }, echo.costFields);
    expect(stale).toEqual({
      action: 'update',
      patch: { notes: 'edited' },
      notices: ['quantity_kept_lot_has_sales'],
    });

    const deleted = apply(lot, { type: 'lot.delete', lotId: lot.lotId, game: 'pokemon' }, 3);
    expect(mergeLegacyEntry(deleted, echo.lot, echo.costFields)).toEqual({
      action: 'skip',
      reason: 'deleted',
    });
    expect(mergeLegacyEntry(lot, { ...echo.lot, game: 'onepiece' }, echo.costFields)).toEqual({
      action: 'skip',
      reason: 'game_mismatch',
    });
  });

  it('never reads data missing from a stale snapshot as a request to remove it', () => {
    const decoded = decodeLegacyVaultEntry(entry);
    if (!decoded.ok) throw new Error(decoded.reason);
    const lot = createVaultLot(decoded.lot, ctx(1));

    // A device that saved this holding before it was graded has no grading result on it.
    const { gradingResult: _graded, ...older } = entry;
    const stale = decodeLegacyVaultEntry({ ...older, notes: 'Table 14, sleeved' });
    if (!stale.ok) throw new Error(stale.reason);
    expect(stale.lot.extra).toBeNull();
    expect(mergeLegacyEntry(lot, stale.lot, stale.costFields)).toEqual({
      action: 'update',
      patch: { notes: 'Table 14, sleeved' },
      notices: [],
    });

    // What a snapshot does carry is applied, beside what the lot already holds.
    const regraded = decodeLegacyVaultEntry({
      ...older,
      gradingResult: { grade: 10 },
      sleeve: 'perfect fit',
    });
    if (!regraded.ok) throw new Error(regraded.reason);
    const withMore = createVaultLot(
      { ...decoded.lot, extra: { gradingResult: { grade: 9.5 }, binderNote: 'page 3' } },
      ctx(1)
    );
    expect(mergeLegacyEntry(withMore, regraded.lot, regraded.costFields)).toEqual({
      action: 'update',
      patch: {
        extra: { gradingResult: { grade: 10 }, binderNote: 'page 3', sleeve: 'perfect fit' },
      },
      notices: [],
    });
  });
});

describe('applyVaultOperation', () => {
  it('sells part of a lot, keeps the sale and corrects its result when the cost is corrected', () => {
    let lot = apply(null, { type: 'lot.create', lot: lotInput() }, 1);
    lot = apply(
      lot,
      {
        type: 'lot.sell',
        lotId: 'lot-1',
        sale: {
          saleId: 'sale-1',
          quantity: 1,
          unitPriceCents: 10000,
          feesCents: 1300,
          soldAt: '2026-11-01',
        },
      },
      2
    );
    expect(lot.quantity).toBe(2);
    expect(soldQuantity(lot)).toBe(1);
    expect(lot.sales[0].realizedCents).toBe(10000 - 1300 - 4000);

    lot = apply(lot, { type: 'lot.update', lotId: 'lot-1', patch: { notes: 'sleeved' } }, 3);
    expect(lot.quantity).toBe(2);
    expect(lot.sales[0].realizedCents).toBe(4700);
    expect(lot.sales[0].version).toBe(2);

    lot = apply(
      lot,
      { type: 'lot.update', lotId: 'lot-1', patch: { cost: { state: 'known', unitCents: 5000 } } },
      4
    );
    expect(lot.sales[0].realizedCents).toBe(3700);

    lot = apply(
      lot,
      { type: 'lot.update', lotId: 'lot-1', patch: { cost: { state: 'unknown' } } },
      5
    );
    expect(lot.sales[0].realizedCents).toBeNull();

    lot = apply(lot, { type: 'sale.void', lotId: 'lot-1', saleId: 'sale-1' }, 6);
    expect(lot.quantity).toBe(3);
    expect(soldQuantity(lot)).toBe(0);
  });

  it('refuses instead of guessing', () => {
    const lot = apply(null, { type: 'lot.create', lot: lotInput({ quantity: 1 }) }, 1);
    const code = (current: VaultLot | null, op: VaultOperation) => {
      if (op.type === 'mutation.undo') throw new Error('not a lot operation');
      const outcome = applyVaultOperation(current, op, ctx(2));
      return outcome.ok ? 'ok' : outcome.code;
    };
    const sale = { saleId: 's', quantity: 2, unitPriceCents: 100, soldAt: '2026-01-01' };

    expect(code(lot, { type: 'lot.create', lot: lotInput() })).toBe('lot_exists');
    expect(code(null, { type: 'lot.update', lotId: 'x', patch: { notes: 'a' } })).toBe(
      'lot_not_found'
    );
    expect(code(lot, { type: 'lot.sell', lotId: 'lot-1', sale })).toBe('insufficient_quantity');
    expect(code(lot, { type: 'lot.delete', lotId: 'lot-1', game: 'onepiece' })).toBe(
      'scope_mismatch'
    );
    expect(code(lot, { type: 'lot.update', lotId: 'lot-1', patch: { quantity: 0 } })).toBe(
      'empty_lot'
    );
    expect(code(lot, { type: 'lot.restore', lotId: 'lot-1' })).toBe('lot_not_deleted');
    expect(code(lot, { type: 'sale.void', lotId: 'lot-1', saleId: 'nope' })).toBe('sale_not_found');
    expect(code(lot, { type: 'link.remove', lotId: 'lot-1', linkId: 'nope' })).toBe(
      'link_not_found'
    );

    const deleted = apply(lot, { type: 'lot.delete', lotId: 'lot-1', game: 'pokemon' }, 2);
    expect(deleted.deletedAt).not.toBeNull();
    expect(code(deleted, { type: 'lot.update', lotId: 'lot-1', patch: { notes: 'a' } })).toBe(
      'lot_deleted'
    );
    expect(code(deleted, { type: 'lot.delete', lotId: 'lot-1', game: 'pokemon' })).toBe(
      'lot_deleted'
    );
    expect(apply(deleted, { type: 'lot.restore', lotId: 'lot-1' }, 3).deletedAt).toBeNull();
  });

  it('keeps links through edits and keeps removed links as tombstones', () => {
    let lot = apply(null, { type: 'lot.create', lot: lotInput() }, 1);
    lot = apply(
      lot,
      {
        type: 'link.put',
        lotId: 'lot-1',
        link: { linkId: 'img-1', kind: 'image', ref: 'scan:front-1' },
      },
      2
    );
    lot = apply(lot, { type: 'lot.update', lotId: 'lot-1', patch: { notes: 'x', quantity: 5 } }, 3);
    expect(lot.links).toHaveLength(1);
    lot = apply(lot, { type: 'link.remove', lotId: 'lot-1', linkId: 'img-1' }, 4);
    expect(lot.links[0].removedAt).not.toBeNull();
    lot = apply(
      lot,
      {
        type: 'link.put',
        lotId: 'lot-1',
        link: { linkId: 'img-1', kind: 'image', ref: 'scan:front-2' },
      },
      5
    );
    expect(lot.links).toEqual([
      {
        linkId: 'img-1',
        kind: 'image',
        ref: 'scan:front-2',
        data: null,
        removedAt: null,
        version: 5,
      },
    ]);
  });
});

describe('summarizeVaultLots', () => {
  const lot = (lotId: string, cost: CostBasis, overrides: Partial<VaultLotInput> = {}) =>
    createVaultLot(lotInput({ lotId, quantity: 1, cost, ...overrides }), ctx(1));
  const at60 = () => ({ unitCents: 6000, source: 'test', asOf: '2026-12-18' });

  it('matches the brief fixture: $40 paid, a $0 gift and an unknown, all marked at $60', () => {
    const stats = summarizeVaultLots(
      [
        lot('paid', { state: 'known', unitCents: 4000 }),
        lot('gift', { state: 'known', unitCents: 0 }),
        lot('unknown', { state: 'unknown' }),
      ],
      at60
    );
    expect(stats.marketValueCents).toBe(18000);
    expect(stats.comparableMarketValueCents).toBe(12000);
    expect(stats.knownBasisCents).toBe(4000);
    expect(stats.unrealizedCents).toBe(8000);
    expect(stats.comparableCopies).toBe(2);
    expect(stats.costUnknownCopies).toBe(1);
    expect(stats.unrealizedBps).toBe(20000);
    const gift = stats.holdings.find((h) => h.lotId === 'gift')!;
    expect(gift.unrealizedCents).toBe(6000);
    expect(gift.unrealizedBps).toBeNull();
    expect(stats.holdings.find((h) => h.lotId === 'unknown')!.unrealizedCents).toBeNull();
  });

  it('never counts a missing quote as a $0 holding or a loss', () => {
    const stats = summarizeVaultLots(
      [
        lot('quoted', { state: 'known', unitCents: 4000 }),
        lot('unquoted', { state: 'known', unitCents: 9000 }),
      ],
      (l) => (l.lotId === 'quoted' ? at60() : null)
    );
    expect(stats.marketValueCents).toBe(6000);
    expect(stats.unquotedCopies).toBe(1);
    expect(stats.knownBasisCents).toBe(13000);
    expect(stats.comparableBasisCents).toBe(4000);
    expect(stats.unrealizedCents).toBe(2000);

    const none = summarizeVaultLots([lot('a', { state: 'known', unitCents: 4000 })], () => null);
    expect(none.marketValueCents).toBeNull();
    expect(none.unrealizedCents).toBeNull();
    expect(summarizeVaultLots([], () => null).marketValueCents).toBe(0);
  });

  it('keeps unverified legacy amounts out of every profit figure', () => {
    const stats = summarizeVaultLots(
      [lot('legacy', { state: 'legacy_unverified', unitCents: 6000 })],
      at60
    );
    expect(stats.knownBasisCents).toBe(0);
    expect(stats.unverifiedBasisCents).toBe(6000);
    expect(stats.unrealizedCents).toBeNull();
    expect(stats.costUnverifiedCopies).toBe(1);
  });

  it('reports realized results only for sales with a known cost, and skips deleted lots', () => {
    const sale = (saleId: string) => ({
      type: 'lot.sell' as const,
      lotId: 'x',
      sale: { saleId, quantity: 1, unitPriceCents: 10000, soldAt: '2026-10-01' },
    });
    const known = apply(
      lot('k', { state: 'known', unitCents: 4000 }, { quantity: 2 }),
      { ...sale('s1'), lotId: 'k' },
      2
    );
    const unknown = apply(lot('u', { state: 'unknown' }), { ...sale('s2'), lotId: 'u' }, 2);
    const deleted = apply(
      apply(
        lot('d', { state: 'known', unitCents: 100 }, { quantity: 2 }),
        { ...sale('s3'), lotId: 'd' },
        2
      ),
      { type: 'lot.delete', lotId: 'd', game: 'pokemon' },
      3
    );
    const stats = summarizeVaultLots([known, unknown, deleted], at60);
    expect(stats.saleCount).toBe(2);
    expect(stats.proceedsCents).toBe(20000);
    expect(stats.realizedCents).toBe(6000);
    expect(stats.realizedSaleCount).toBe(1);
    expect(stats.unknownResultSaleCount).toBe(1);
    expect(stats.copies).toBe(1);
  });
});

describe('parseVaultMutationBatch', () => {
  const mutation = (ops: unknown[], overrides: Record<string, unknown> = {}) => ({
    mutationId: 'm-1',
    deviceId: 'device-a',
    seq: 1,
    baseVersion: 0,
    ops,
    ...overrides,
  });

  it('returns only the fields the contract defines', () => {
    const parsed = parseVaultMutationBatch({
      mutations: [
        mutation([{ type: 'lot.create', lot: { ...lotInput(), isAdmin: true }, userId: 99 }], {
          userId: 99,
        }),
      ],
      extra: 'ignored',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toEqual({
      epoch: null,
      dryRun: false,
      mutations: [
        {
          mutationId: 'm-1',
          deviceId: 'device-a',
          seq: 1,
          baseVersion: 0,
          label: null,
          clientTime: null,
          ops: [
            {
              type: 'lot.create',
              lot: {
                ...lotInput(),
                variant: null,
                acquisition: null,
                acquiredAt: null,
                notes: null,
                grade: null,
                card: null,
                extra: null,
                links: [],
              },
            },
          ],
        },
      ],
    });
  });

  const issuesFor = (body: unknown) => {
    const parsed = parseVaultMutationBatch(body);
    return parsed.ok ? [] : parsed.issues.map((issue) => issue.path);
  };

  it('rejects what it cannot stand behind, with the path to each problem', () => {
    expect(issuesFor({})).toEqual(['mutations']);
    expect(issuesFor({ mutations: [mutation([])] })).toEqual(['mutations.0.ops']);
    expect(issuesFor({ mutations: [mutation([{ type: 'lot.delete', lotId: 'lot-1' }])] })).toEqual([
      'mutations.0.ops.0.game',
    ]);
    expect(
      issuesFor({
        mutations: [mutation([{ type: 'lot.create', lot: lotInput({ quantity: 0 }) }])],
      })
    ).toEqual(['mutations.0.ops.0.lot.quantity']);
    expect(
      issuesFor({
        mutations: [
          mutation([
            {
              type: 'lot.create',
              lot: { ...lotInput(), cost: { state: 'known', unitCents: 40.5 } },
            },
          ]),
        ],
      })
    ).toEqual(['mutations.0.ops.0.lot.cost']);
    expect(
      issuesFor({
        mutations: [
          mutation([
            {
              type: 'lot.create',
              lot: { ...lotInput(), cost: { state: 'unknown', unitCents: 0 } },
            },
          ]),
        ],
      })
    ).toEqual(['mutations.0.ops.0.lot.cost']);
    expect(
      issuesFor({
        mutations: [mutation([{ type: 'lot.update', lotId: 'lot-1', patch: {} }])],
      })
    ).toEqual(['mutations.0.ops.0.patch']);
    expect(
      issuesFor({
        mutations: [
          mutation([
            { type: 'mutation.undo', mutationId: 'm-0' },
            { type: 'lot.restore', lotId: 'lot-1' },
          ]),
        ],
      })
    ).toEqual(['mutations.0.ops']);
    expect(issuesFor({ mutations: [mutation([{ type: 'vault.clear' }])] })).toEqual([
      'mutations.0.ops.0.type',
    ]);
    expect(
      issuesFor({
        mutations: [
          mutation([{ type: 'lot.restore', lotId: 'a' }]),
          mutation([{ type: 'lot.restore', lotId: 'b' }]),
        ],
      })
    ).toEqual(['mutations.1.mutationId']);
    expect(
      issuesFor({ mutations: [mutation([{ type: 'lot.restore', lotId: 'a' }], { seq: 0 })] })
    ).toEqual(['mutations.0.seq']);
    expect(
      issuesFor({
        mutations: [mutation([{ type: 'lot.restore', lotId: 'a' }], { baseVersion: '3' })],
      })
    ).toEqual(['mutations.0.baseVersion']);
  });
});
