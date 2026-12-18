/**
 * The Holdings, By set and Portfolio tabs read the same marks as the ledger,
 * the shelf and the insurance inventory. Before, a CSV-imported vault showed
 * "No price · 4 unpriced holdings" there while the ledger said $4,446.00.
 */
import { describe, expect, it } from 'vitest';
import { knownCost, lotToLegacyVaultEntry } from '@tcgtracker/shared';
import type { VaultLot } from '@tcgtracker/shared';
import type { VaultCard } from '../../../../types/pokemon';
import { summarizePortfolio } from '../../../../utils/portfolio';
import { holdingMarketValue } from '../../../../utils/vaultCost';
import { VaultClient } from '../../sync/vaultClient';
import type { VaultSyncApi } from '../../sync/vaultClient';
import { memoryStorage } from '../../sync/__tests__/fakeVaultServer';
import { applyImportPlan, buildImportPlan, readHeaders, suggestMapping } from '../importPlan';
import { ledgerStats } from '../lotModel';
import { markHoldings } from '../markedHoldings';
import { quoteReader } from '../serverQuotes';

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

const IMPORT = [
  'Card ID,Name,Finish,Qty,Price Paid,Date,Condition,Source,Notes',
  'swsh7-215,Umbreon VMAX,holofoil,3,40.00,2026-03-02,NM,purchase,show table 12',
  'swsh7-215,Umbreon VMAX,holofoil,1,0,2026-04-01,NM,gift,from Sam',
  'swsh7-215,Umbreon VMAX,holofoil,1,,,NM,,',
  'base1-4,Charizard,unlimitedHolofoil,1,250.00,2026-05-05,LP,purchase,',
].join('\r\n');

function importedLots(): VaultLot[] {
  const vault = guestVault('held');
  const headers = readHeaders(IMPORT);
  if (!headers.ok) throw new Error(headers.error);
  const plan = buildImportPlan(IMPORT, suggestMapping(headers.headers), vault.getAllLots(), {
    game: 'pokemon',
    newId: (prefix) => vault.newLotId().replace(/^vault/, prefix),
  });
  applyImportPlan(vault, plan, 'Imported a file');
  return vault.getLots('pokemon');
}

/** The holdings the Vault page reads: one legacy entry per lot, as the store projects them. */
const holdingsOf = (lots: VaultLot[]) => lots.map((l) => lotToLegacyVaultEntry(l) as VaultCard);

const live = new Map([
  ['pokemon|swsh7-215|holofoil', { unitCents: 148200, source: 'tcgcsv Holofoil', asOf: null }],
]);

describe('holdings marked like the ledger', () => {
  it('values imported lots with the ledger’s quotes, to the cent', () => {
    const lots = importedLots();
    const quoteFor = quoteReader(live);
    // The defect: the legacy reading has no price for a lot without a snapshot.
    expect(summarizePortfolio(holdingsOf(lots)).unpricedEntries).toBe(4);

    const summary = summarizePortfolio(markHoldings(holdingsOf(lots), lots, quoteFor));
    const stats = ledgerStats(lots, quoteFor);
    expect(stats.marketValueCents).toBe(5 * 148200);
    expect(Math.round(summary.marketValue * 100)).toBe(stats.marketValueCents);
    // The LP Charizard has no quote in either place, and is not counted as $0 value.
    expect(summary.unpricedEntries).toBe(1);
  });

  it('a played copy or a slab is unquoted in Holdings too, even with a saved price', () => {
    const vault = guestVault('cond');
    const card = {
      id: 'swsh7-215',
      name: 'Umbreon VMAX',
      tcgplayer: { prices: { holofoil: { market: 1400 } } },
    };
    const base = {
      game: 'pokemon' as const,
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      variant: 'holofoil',
      quantity: 1,
      cost: knownCost(1000),
      card,
    };
    vault.addLot({ ...base, condition: 'lightly-played' });
    vault.addLot({
      ...base,
      condition: 'near-mint',
      grade: { company: 'PSA', grade: '10', certNumber: null },
    });
    const lots = vault.getLots('pokemon');
    const marked = markHoldings(holdingsOf(lots), lots, quoteReader(live));
    for (const vc of marked) expect(holdingMarketValue(vc)).toBe(0);
    expect(ledgerStats(lots, quoteReader(live)).marketValueCents).toBeNull();
  });

  it('the mark is for display only: it is not a field that could be saved', () => {
    const lots = importedLots();
    const [marked] = markHoldings(holdingsOf(lots), lots, quoteReader(live));
    expect(holdingMarketValue(marked)).toBeGreaterThan(0);
    expect(JSON.stringify(marked)).toBe(JSON.stringify(holdingsOf(lots)[0]));
    // A copy made to save an edit carries the stored reading, not the mark.
    expect(holdingMarketValue({ ...marked })).toBe(0);
  });

  it('an entry with no lot behind it keeps the legacy reading', () => {
    const lots = importedLots();
    const stray = { ...holdingsOf(lots)[0], id: 'not-a-lot' } as VaultCard;
    expect(markHoldings([stray], lots, quoteReader(live))[0]).toBe(stray);
  });
});
