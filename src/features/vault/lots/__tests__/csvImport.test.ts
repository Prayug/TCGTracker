import { describe, expect, it } from 'vitest';
import { UNKNOWN_COST, knownCost, summarizeVaultLots } from '@tcgtracker/shared';
import type { VaultLot, VaultLotInput } from '@tcgtracker/shared';
import { VaultClient } from '../../sync/vaultClient';
import type { VaultSyncApi } from '../../sync/vaultClient';
import { memoryStorage } from '../../sync/__tests__/fakeVaultServer';
import { exportInsuranceCsv, exportLotsCsv, parseCsv, protectCell, unprotectCell } from '../csv';
import {
  applyImportPlan,
  buildImportPlan,
  canApply,
  readHeaders,
  suggestMapping,
} from '../importPlan';
import type { ImportOptions } from '../importPlan';

const offline: VaultSyncApi = {
  sendMutations: () => Promise.reject(new Error('offline')),
  fetchLots: () => Promise.reject(new Error('offline')),
};

function guestVault(tag: string) {
  let n = 0;
  let clock = Date.parse('2026-12-01T10:00:00Z');
  return new VaultClient({
    storage: memoryStorage(),
    api: offline,
    getAccountId: () => null,
    newId: (prefix) => `${prefix}-${tag}-${(n += 1)}`,
    now: () => new Date((clock += 1000)),
  });
}

const UMBREON = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  number: '215',
  set: { id: 'swsh7', name: 'Evolving Skies' },
  images: { small: 'https://images.example/swsh7/215.png' },
};

function input(partial: Partial<VaultLotInput>): Omit<VaultLotInput, 'lotId'> {
  return {
    game: 'pokemon',
    cardId: UMBREON.id,
    cardName: UMBREON.name,
    condition: 'near-mint',
    quantity: 1,
    cost: UNKNOWN_COST,
    card: UMBREON,
    ...partial,
  };
}

/** What a collector would check after a restore: identity, cost, counts, dates, sales. */
const essence = (lots: VaultLot[]) =>
  lots
    .filter((l) => l.deletedAt === null)
    .map((l) => ({
      lotId: l.lotId,
      game: l.game,
      cardId: l.cardId,
      cardName: l.cardName,
      variant: l.variant,
      condition: l.condition,
      quantity: l.quantity,
      cost: l.cost,
      acquisition: l.acquisition,
      acquiredAt: l.acquiredAt,
      notes: l.notes,
      grade: l.grade,
      sales: l.sales
        .filter((s) => s.voidedAt === null)
        .map((s) => ({
          saleId: s.saleId,
          quantity: s.quantity,
          unitPriceCents: s.unitPriceCents,
          feesCents: s.feesCents,
          soldAt: s.soldAt,
          notes: s.notes,
          realizedCents: s.realizedCents,
        })),
    }))
    .sort((a, b) => a.lotId.localeCompare(b.lotId));

function importText(vault: VaultClient, text: string, extra: Partial<ImportOptions> = {}) {
  const headers = readHeaders(text);
  if (!headers.ok) throw new Error(headers.error);
  return buildImportPlan(text, suggestMapping(headers.headers), vault.getAllLots(), {
    game: 'pokemon',
    newId: (prefix) => vault.newLotId().replace(/^vault/, prefix),
    ...extra,
  });
}

describe('vault CSV ledger', () => {
  it('imports a duplicate-heavy file once, skipping rows already held and repeated rows', () => {
    const vault = guestVault('dup');
    vault.addLot(input({ cost: knownCost(4000), acquiredAt: '2026-03-02', quantity: 1 }));
    const csv = [
      'Card ID,Name,Qty,Price Paid,Date,Condition,Notes',
      // already in the vault: the same acquisition
      'swsh7-215,Umbreon VMAX,1,40.00,2026-03-02,NM,',
      // three identical rows: one acquisition pasted three times
      'swsh7-94,Umbreon V,2,3.50,2026-04-10,NM,binder A',
      'swsh7-94,Umbreon V,2,3.50,2026-04-10,NM,binder A',
      'swsh7-94,Umbreon V,2,3.50,2026-04-10,NM,binder A',
      // same card, a different acquisition: stays a separate lot
      'swsh7-94,Umbreon V,1,4.25,2026-05-01,LP,',
      // a gift typed as 0 is a real $0
      'swsh7-95,Umbreon VMAX,1,0,2026-06-01,NM,from Sam',
      // no price at all is unknown, never $0
      'swsh7-110,Rayquaza V,1,,,NM,',
      '',
    ].join('\n');

    const plan = importText(vault, csv);
    expect(plan.fatal).toBeNull();
    expect(plan.errors).toEqual([]);
    expect(plan.dataRows).toBe(7);
    expect(plan.existing).toBe(1);
    expect(plan.repeated).toBe(2);
    expect(plan.zeroCostRows).toBe(1);
    expect(plan.creates).toHaveLength(4);
    expect(plan.copies).toBe(5);

    applyImportPlan(vault, plan, 'Spreadsheet import');
    const lots = vault.getLots('pokemon');
    expect(lots).toHaveLength(5);
    const umbreonV = lots.filter((l) => l.cardId === 'swsh7-94');
    expect(umbreonV.map((l) => [l.quantity, l.cost, l.condition]).sort()).toEqual(
      [
        [1, knownCost(425), 'lightly-played'],
        [2, knownCost(350), 'near-mint'],
      ].sort()
    );
    expect(lots.find((l) => l.cardId === 'swsh7-95')?.cost).toEqual(knownCost(0));
    expect(lots.find((l) => l.cardId === 'swsh7-110')?.cost).toEqual(UNKNOWN_COST);

    // Importing the same file again adds nothing.
    const again = importText(vault, csv);
    expect(again.creates).toHaveLength(0);
    expect(again.existing).toBe(7); // every row now matches a lot already held
    expect(canApply(again)).toBe(false);
  });

  it('keeps repeated rows as separate lots only when asked', () => {
    const vault = guestVault('keep');
    const csv = 'card_id,card_name,quantity\nswsh7-94,Umbreon V,1\nswsh7-94,Umbreon V,1\n';
    expect(importText(vault, csv).creates).toHaveLength(1);
    expect(importText(vault, csv, { repeatedRows: 'keep' }).creates).toHaveLength(2);
  });

  it('round-trips a gift, a partial sale and an undo through export into a clean vault', () => {
    const vault = guestVault('src');
    const bought = vault.addLot(
      input({
        cost: knownCost(4000),
        acquiredAt: '2026-03-02',
        quantity: 3,
        acquisition: 'purchase',
      })
    );
    const gift = vault.addLot(input({ acquiredAt: '2026-04-15T18:30:00Z', notes: 'birthday' }));
    const slab = vault.addLot(
      input({
        cost: { state: 'legacy_unverified', unitCents: 150000 },
        grade: { company: 'PSA', grade: '10', certNumber: '81234567' },
        variant: 'holofoil',
      })
    );
    vault.addLot({
      game: 'onepiece',
      cardId: 'OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel)',
      cardName: 'Monkey.D.Luffy (Parallel)',
      condition: 'near-mint',
      quantity: 1,
      cost: knownCost(21999),
      acquiredAt: '2026-07-04',
      notes: '=HYPERLINK("http://bad.example","win")',
    });

    // Editing a gift: an explicit $0, not unknown.
    vault.updateLot(gift.lotId, { cost: knownCost(0), acquisition: 'gift' });
    expect(vault.getLot(gift.lotId)?.cost).toEqual(knownCost(0));

    // A partial sale, undone, then recorded for real.
    const first = vault.sellLot(bought.lotId, {
      quantity: 2,
      unitPriceCents: 9000,
      feesCents: 1200,
      soldAt: '2026-08-01',
    });
    expect(vault.getLot(bought.lotId)?.quantity).toBe(1);
    expect(vault.getLot(bought.lotId)?.sales[0].realizedCents).toBe(2 * 9000 - 1200 - 2 * 4000);
    vault.undo(first.mutationId);
    expect(vault.getLot(bought.lotId)?.quantity).toBe(3);
    expect(vault.getLot(bought.lotId)?.sales.filter((s) => s.voidedAt === null)).toHaveLength(0);
    vault.sellLot(bought.lotId, {
      quantity: 1,
      unitPriceCents: 6000,
      feesCents: 0,
      soldAt: '2026-09-10',
      notes: 'to Alex',
    });
    expect(vault.getLot(bought.lotId)?.quantity).toBe(2);

    const csv = exportLotsCsv(vault.getAllLots());
    // Formula-safe: the hostile note is text when a spreadsheet opens the file.
    expect(csv).toContain(`"'=HYPERLINK(""http://bad.example"",""win"")"`);

    const clean = guestVault('clean');
    const plan = importText(clean, csv);
    expect(plan.errors).toEqual([]);
    expect(plan.fatal).toBeNull();
    applyImportPlan(clean, plan, 'Restore');
    expect(essence(clean.getAllLots())).toEqual(essence(vault.getAllLots()));

    // The totals agree to the cent, unknown and unverified kept apart.
    const quote = () => ({ unitCents: 6000, source: 'fixture', asOf: '2026-12-18' });
    const byLot = (x: { lotId: string }, y: { lotId: string }) => x.lotId.localeCompare(y.lotId);
    const a = summarizeVaultLots(vault.getAllLots(), quote);
    const b = summarizeVaultLots(clean.getAllLots(), quote);
    expect({ ...b, holdings: [...b.holdings].sort(byLot) }).toEqual({
      ...a,
      holdings: [...a.holdings].sort(byLot),
    });
    expect(b.knownBasisCents).toBe(2 * 4000 + 0 + 21999);
    expect(b.costUnverifiedCopies).toBe(1);
    expect(b.realizedCents).toBe(6000 - 4000);
    expect(slab.lotId).toBeTruthy();

    // And a second export of the restored vault is byte-identical.
    expect(exportLotsCsv(clean.getAllLots())).toBe(csv);
  });

  it('changes nothing when the file is corrupt or any row is wrong', () => {
    const vault = guestVault('bad');
    vault.addLot(input({ cost: knownCost(4000), quantity: 2 }));
    const before = JSON.stringify(vault.getAllLots());

    const unterminated =
      'card_id,card_name,quantity\nswsh7-94,"Umbreon V,1\nswsh7-95,Umbreon VMAX,1\n';
    const broken = buildImportPlan(
      unterminated,
      { cardId: 0, cardName: 1, quantity: 2 },
      vault.getAllLots(),
      { game: 'pokemon', newId: (prefix) => `${prefix}-x` }
    );
    expect(broken.fatal).toMatch(/could not be read/);
    expect(canApply(broken)).toBe(false);
    expect(() => applyImportPlan(vault, broken, 'x')).toThrow();

    const oneBadRow = [
      'card_id,card_name,quantity,price paid,date',
      'swsh7-94,Umbreon V,1,3.50,2026-04-10',
      'swsh7-95,Umbreon VMAX,two,1.00,2026-04-10',
      'swsh7-110,Rayquaza V,1,abc,2026-04-10',
      'swsh7-111,Rayquaza VMAX,1,1.00,04/10/2026',
    ].join('\n');
    const partial = importText(vault, oneBadRow);
    expect(partial.errors.map((e) => e.line)).toEqual([3, 4, 5]);
    expect(() => applyImportPlan(vault, partial, 'x')).toThrow(/Fix the rows/);
    expect(JSON.stringify(vault.getAllLots())).toBe(before);

    const tooWide = importText(vault, 'card_id,card_name\nswsh7-94,Umbreon V,extra\n');
    expect(tooWide.errors).toHaveLength(1);
    expect(JSON.stringify(vault.getAllLots())).toBe(before);
  });

  it('reads quoted fields, doubled quotes, CRLF and a BOM', () => {
    const parsed = parseCsv('\ufeffa,b\r\n"x, y","say ""hi"""\r\n\r\n');
    expect(parsed).toEqual({
      ok: true,
      rows: [
        ['a', 'b'],
        ['x, y', 'say "hi"'],
      ],
    });
    for (const v of ['=1+1', '+3', '-2', '@SUM(A1)', "'quoted", 'plain', '\tTab']) {
      expect(unprotectCell(protectCell(v))).toBe(v);
      expect(/^[=+\-@\t\r]/.test(protectCell(v))).toBe(false);
    }
  });

  it('values the insurance inventory from quotes and never counts an unquoted copy as $0', () => {
    const vault = guestVault('ins');
    const quoted = vault.addLot(input({ quantity: 2, cost: knownCost(4000) }));
    vault.addLot(input({ cardId: 'swsh7-152', cardName: 'No Price Card', quantity: 1 }));
    const text = exportInsuranceCsv(vault.getAllLots(), (l) =>
      l.lotId === quoted.lotId
        ? { unitCents: 148250, source: 'TCGplayer market, Near Mint', asOf: '2026-12-18' }
        : null
    );
    const rows = (parseCsv(text) as { ok: true; rows: string[][] }).rows;
    const byName = new Map(rows.map((r) => [r[0], r]));
    expect(byName.get('Umbreon VMAX')?.slice(8, 13)).toEqual([
      '2',
      '1482.50',
      '2965.00',
      'TCGplayer market, Near Mint',
      '2026-12-18',
    ]);
    expect(byName.get('No Price Card')?.slice(9, 12)).toEqual(['', '', 'No current quote']);
    const total = rows[rows.length - 1];
    expect(total[0]).toMatch(/2 of 3; 1 without a quote/);
    expect(total[10]).toBe('2965.00');
  });
});
