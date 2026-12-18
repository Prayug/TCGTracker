/**
 * Review cases for the lot ledger: the brief's valuation fixture through the
 * ledger totals, spreadsheet files as people really save them, hostile cells
 * in every exported column, and deduplication after a partial sale.
 */
import { describe, expect, it } from 'vitest';
import { UNKNOWN_COST, knownCost } from '@tcgtracker/shared';
import type { VaultLotInput } from '@tcgtracker/shared';
import { VaultClient } from '../../sync/vaultClient';
import type { VaultSyncApi } from '../../sync/vaultClient';
import { memoryStorage } from '../../sync/__tests__/fakeVaultServer';
import { exportInsuranceCsv, exportLotsCsv, parseCsv } from '../csv';
import {
  applyImportPlan,
  buildImportPlan,
  canApply,
  readHeaders,
  suggestMapping,
} from '../importPlan';
import type { ImportOptions } from '../importPlan';
import { ledgerStats, lotQuote } from '../lotModel';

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

/** A catalog snapshot marked at $60.00 for its holofoil finish only. */
const UMBREON = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  number: '215',
  set: { id: 'swsh7', name: 'Evolving Skies' },
  images: { small: 'https://images.example/swsh7/215.png' },
  tcgplayer: { updatedAt: '2026/12/18', prices: { holofoil: { market: 60 } } },
};

function input(partial: Partial<VaultLotInput>): Omit<VaultLotInput, 'lotId'> {
  return {
    game: 'pokemon',
    cardId: UMBREON.id,
    cardName: UMBREON.name,
    variant: 'holofoil',
    condition: 'near-mint',
    quantity: 1,
    cost: UNKNOWN_COST,
    card: UMBREON,
    ...partial,
  };
}

function importText(vault: VaultClient, text: string, extra: Partial<ImportOptions> = {}) {
  const headers = readHeaders(text);
  if (!headers.ok) throw new Error(headers.error);
  return buildImportPlan(text, suggestMapping(headers.headers), vault.getAllLots(), {
    game: 'pokemon',
    newId: (prefix) => vault.newLotId().replace(/^vault/, prefix),
    ...extra,
  });
}

describe('ledger totals (brief fixture)', () => {
  it('$40 purchase, $0 gift and an unknown cost, all marked at $60', () => {
    const vault = guestVault('brief');
    vault.addLot(input({ cost: knownCost(4000), acquisition: 'purchase' }));
    vault.addLot(input({ cost: knownCost(0), acquisition: 'gift' }));
    vault.addLot(input({ cost: UNKNOWN_COST }));

    const stats = ledgerStats(vault.getLots('pokemon'));
    expect(stats.marketValueCents).toBe(18000);
    expect(stats.comparableMarketValueCents).toBe(12000);
    expect(stats.knownBasisCents).toBe(4000);
    expect(stats.unrealizedCents).toBe(8000);
    expect(stats.comparableCopies).toBe(2);
    expect(stats.costUnknownCopies).toBe(1);
  });

  it('never marks a lot at a finish it does not record, a slab or a played copy', () => {
    const vault = guestVault('marks');
    const reverse = vault.addLot(input({ variant: 'reverseHolofoil', cost: knownCost(1000) }));
    const slab = vault.addLot(
      input({ cost: knownCost(1000), grade: { company: 'PSA', grade: '10', certNumber: null } })
    );
    const played = vault.addLot(input({ cost: knownCost(1000), condition: 'heavily-played' }));
    for (const lot of [reverse, slab, played]) expect(lotQuote(lot)).toBeNull();

    const stats = ledgerStats(vault.getLots('pokemon'));
    expect(stats.marketValueCents).toBeNull();
    expect(stats.unquotedCopies).toBe(3);
    expect(stats.unrealizedCents).toBeNull(); // no comparable copy: unknown, not a $30 loss
  });
});

describe('spreadsheet files as people save them', () => {
  it('ignores the empty comma rows spreadsheets leave at the end of a file', () => {
    const vault = guestVault('excel');
    const csv = [
      'Card ID,Name,Qty,Price Paid,Date',
      'swsh7-94,Umbreon V,2,3.50,2026-04-10',
      'swsh7-95,Umbreon VMAX,1,,2026-05-01',
      ',,,,',
      ' , ,,, ',
      ',,,,',
    ].join('\r\n');

    const plan = importText(vault, csv);
    expect(plan.errors).toEqual([]);
    expect(plan.dataRows).toBe(2);
    expect(plan.creates).toHaveLength(2);
    expect(canApply(plan)).toBe(true);
    expect(parseCsv(csv)).toEqual({
      ok: true,
      rows: [
        ['Card ID', 'Name', 'Qty', 'Price Paid', 'Date'],
        ['swsh7-94', 'Umbreon V', '2', '3.50', '2026-04-10'],
        ['swsh7-95', 'Umbreon VMAX', '1', '', '2026-05-01'],
      ],
    });
  });

  it('a row that fails mid-file still changes nothing, and names its line', () => {
    const vault = guestVault('mid');
    vault.addLot(input({ cost: knownCost(4000) }));
    const before = JSON.stringify(vault.getAllLots());
    const csv = [
      'card_id,card_name,quantity,unit_cost',
      'swsh7-94,Umbreon V,1,3.50',
      'swsh7-95,Umbreon VMAX,1,$12.oo',
      'swsh7-110,Rayquaza V,1,1.00',
    ].join('\n');
    const plan = importText(vault, csv);
    expect(plan.errors.map((e) => e.line)).toEqual([3]);
    expect(canApply(plan)).toBe(false);
    expect(() => applyImportPlan(vault, plan, 'bad')).toThrow();
    expect(JSON.stringify(vault.getAllLots())).toBe(before);
  });
});

describe('exports are safe in a spreadsheet and restore exactly', () => {
  it('protects every column, card names and set names included, and restores them', () => {
    const vault = guestVault('hostile');
    const hostileCard = {
      ...UMBREON,
      name: '=HYPERLINK("http://evil.example","Umbreon")',
      set: { id: 'swsh7', name: '@SUM(A1:A9)' },
    };
    vault.addLot(
      input({
        cardName: hostileCard.name,
        card: hostileCard,
        cost: knownCost(4000),
        notes: '+cmd|/c calc',
        grade: { company: 'PSA', grade: '10', certNumber: '-12345' },
      })
    );

    for (const text of [
      exportLotsCsv(vault.getLots('pokemon')),
      exportInsuranceCsv(vault.getLots('pokemon'), () => null),
    ]) {
      const parsed = parseCsv(text);
      if (!parsed.ok) throw new Error(parsed.error);
      for (const cell of parsed.rows.flat()) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
    }

    const clean = guestVault('hostile-restore');
    const plan = importText(clean, exportLotsCsv(vault.getLots('pokemon')));
    applyImportPlan(clean, plan, 'Restore');
    const [restored] = clean.getLots('pokemon');
    expect(restored.cardName).toBe(hostileCard.name);
    expect(restored.notes).toBe('+cmd|/c calc');
    expect(restored.grade?.certNumber).toBe('-12345');
    expect((restored.card?.set as { name: string }).name).toBe('@SUM(A1:A9)');
  });

  it('reimporting its own export after a partial sale adds nothing and sells nothing twice', () => {
    const vault = guestVault('same');
    const lot = vault.addLot(input({ cost: knownCost(4000), quantity: 3 }));
    vault.sellLot(lot.lotId, {
      quantity: 2,
      unitPriceCents: 9000,
      feesCents: 1200,
      soldAt: '2026-12-10',
    });
    const text = exportLotsCsv(vault.getLots('pokemon'));
    const plan = importText(vault, text);
    expect(plan.creates).toHaveLength(0);
    expect(plan.sales).toHaveLength(0);
    expect(canApply(plan)).toBe(false);
  });

  it('a spreadsheet listing the original purchase matches the lot after a partial sale', () => {
    const vault = guestVault('sold');
    const csv =
      'card_id,card_name,variant,quantity,unit_cost,acquired_at\n' +
      'swsh7-215,Umbreon VMAX,holofoil,3,40.00,2026-03-02\n';
    applyImportPlan(vault, importText(vault, csv), 'First import');
    const [lot] = vault.getLots('pokemon');
    vault.sellLot(lot.lotId, {
      quantity: 2,
      unitPriceCents: 9000,
      feesCents: 1200,
      soldAt: '2026-12-10',
    });

    const again = importText(vault, csv);
    expect(again.existing).toBe(1);
    expect(again.creates).toHaveLength(0);
    expect(vault.getLots('pokemon').reduce((n, l) => n + l.quantity, 0)).toBe(1);
  });

  it('orders the export by code point, so two machines write the same bytes', () => {
    const vault = guestVault('order');
    for (const name of ['éclair', 'Zapdos', 'apple', 'Ábra']) {
      vault.addLot(input({ cardId: `x-${name}`, cardName: name, card: { id: `x-${name}`, name } }));
    }
    const text = exportLotsCsv(vault.getLots('pokemon'));
    const parsed = parseCsv(text);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.rows.slice(1).map((r) => r[4])).toEqual(['Zapdos', 'apple', 'Ábra', 'éclair']);
  });
});
