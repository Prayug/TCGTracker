/**
 * A sale row whose lot is already in the vault is not imported (the vault's
 * record of that lot is kept), and the preview counts it instead of dropping
 * it silently, saying whether the vault already records that sale.
 */
import { describe, expect, it } from 'vitest';
import { UNKNOWN_COST, knownCost } from '@tcgtracker/shared';
import { VaultClient } from '../../sync/vaultClient';
import type { VaultSyncApi } from '../../sync/vaultClient';
import { memoryStorage } from '../../sync/__tests__/fakeVaultServer';
import { exportLotsCsv } from '../csv';
import { buildImportPlan, canApply, readHeaders, suggestMapping } from '../importPlan';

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

function plan(vault: VaultClient, text: string) {
  const headers = readHeaders(text);
  if (!headers.ok) throw new Error(headers.error);
  return buildImportPlan(text, suggestMapping(headers.headers), vault.getAllLots(), {
    game: 'pokemon',
    newId: (prefix) => vault.newLotId().replace(/^vault/, prefix),
  });
}

function sold(vault: VaultClient) {
  const lot = vault.addLot({
    game: 'pokemon',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    variant: 'holofoil',
    condition: 'near-mint',
    quantity: 3,
    cost: knownCost(4000),
    acquiredAt: '2026-03-02',
  });
  vault.sellLot(lot.lotId, {
    saleId: 'sale-a',
    quantity: 2,
    unitPriceCents: 9000,
    feesCents: 1200,
    soldAt: '2026-12-10',
  });
  return lot;
}

describe('sale rows for lots already in the vault', () => {
  it('counts the sale rows of a lot already in the vault, recorded there', () => {
    const vault = guestVault('again');
    sold(vault);
    const file = exportLotsCsv(vault.getAllLots());
    const result = plan(vault, file);
    expect(result.existing).toBe(1);
    expect(result.existingSales).toBe(1);
    expect(result.existingSalesNotRecorded).toBe(0);
    expect(result.sales).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(canApply(result)).toBe(false); // nothing new to import
  });

  it('says when such a sale is not in the vault’s record of that lot', () => {
    const vault = guestVault('extra');
    const lot = sold(vault);
    const file = [
      exportLotsCsv(vault.getAllLots()).trimEnd(),
      // A second sale typed into the exported sheet by hand.
      exportLotsCsv(vault.getAllLots())
        .split('\r\n')
        .find((line) => line.startsWith('sale,'))
        ?.replace('sale-a', 'sale-b'),
    ].join('\r\n');
    const result = plan(vault, file);
    expect(result.existingSales).toBe(2);
    expect(result.existingSalesNotRecorded).toBe(1);
    expect(result.errors).toEqual([]);
    expect(vault.getLot(lot.lotId)?.quantity).toBe(1); // the plan changed nothing
  });

  it('a sale row naming a vault lot that the file does not list is counted, not an error', () => {
    const vault = guestVault('salesonly');
    const lot = sold(vault);
    const lines = exportLotsCsv(vault.getAllLots()).split('\r\n');
    const file = [lines[0], ...lines.filter((l) => l.startsWith('sale,'))].join('\r\n');
    const result = plan(vault, file);
    expect(result.errors).toEqual([]);
    expect(result.existingSales).toBe(1);
    expect(result.existingSalesNotRecorded).toBe(0);
    expect(vault.getLot(lot.lotId)?.quantity).toBe(1);
  });

  it('a sale for a lot neither in the file nor in the vault is still an error', () => {
    const vault = guestVault('orphan');
    vault.addLot({
      game: 'pokemon',
      cardId: 'swsh7-94',
      cardName: 'Umbreon V',
      variant: 'holofoil',
      condition: 'near-mint',
      quantity: 1,
      cost: UNKNOWN_COST,
    });
    const file = [
      'record,lot_id,game,card_id,card_name,quantity,sale_id,sale_unit_price,sale_fees,sold_at',
      'sale,vault-nowhere,pokemon,swsh7-94,Umbreon V,1,sale-x,12.00,0.00,2026-12-01',
    ].join('\r\n');
    const result = plan(vault, file);
    expect(result.existingSales).toBe(0);
    expect(result.errors).toEqual([
      { line: 2, message: 'Sale for lot vault-nowhere, which is not in this file.' },
    ]);
  });
});
