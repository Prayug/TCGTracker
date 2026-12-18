/**
 * Lots with no price in their catalog snapshot (a CSV import, a lot created
 * over the API) are marked from /api/quotes/batch for their exact print. The
 * ledger rows, the ledger totals, the shelf and the insurance inventory read
 * the same quotes, so the four agree with each other and with the server.
 */
import { describe, expect, it } from 'vitest';
import { UNKNOWN_COST, knownCost } from '@tcgtracker/shared';
import type { VaultLot, VaultLotInput } from '@tcgtracker/shared';
import type { BatchQuoteItem } from '../../../card-research/quote';
import { VaultClient } from '../../sync/vaultClient';
import type { VaultSyncApi } from '../../sync/vaultClient';
import { memoryStorage } from '../../sync/__tests__/fakeVaultServer';
import { exportInsuranceCsv, parseCsv } from '../csv';
import { applyImportPlan, buildImportPlan, readHeaders, suggestMapping } from '../importPlan';
import { groupLotsByPrint, ledgerStats, lotQuote, printKey } from '../lotModel';
import { printQuoteRequests, quoteReader, readBatchQuote } from '../serverQuotes';
import type { PrintQuoteRequest } from '../serverQuotes';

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

/** What the server's batch answers for one print, as /api/quotes/batch sends it. */
function answer(
  cardId: string,
  price: number | null,
  finish: string,
  extra: Partial<NonNullable<BatchQuoteItem['quote']>> & { currency?: string } = {}
): BatchQuoteItem {
  const { currency = 'USD', ...rest } = extra;
  const minor = price === null ? null : Math.round(price * 100);
  return {
    cardId,
    found: true,
    quote: {
      price,
      finish,
      finishDefaulted: false,
      kind: price === null ? null : 'market_mark',
      feed: price === null ? null : 'tcgcsv',
      freshness: price === null ? null : 'fresh',
      observedDay: price === null ? null : '2026-12-18',
      line: {} as NonNullable<BatchQuoteItem['quote']>['line'],
      traceRef: `qt1-${cardId}-${finish}`,
      ...rest,
      // The endpoint also sends the exact amount in minor units.
      ...({
        amount: minor === null ? null : { minor, currency, scale: 2 },
        status: price === null ? 'unknown' : 'resolved',
      } as object),
    },
  };
}

/** Answers for the requests in order, the way the endpoint aligns them. */
function answersFor(
  requests: PrintQuoteRequest[],
  table: Record<string, BatchQuoteItem>
): Map<string, ReturnType<typeof readBatchQuote>> {
  return new Map(requests.map((r) => [r.key, readBatchQuote(r, table[r.key])]));
}

const IMPORT = [
  'Card ID,Name,Finish,Qty,Price Paid,Date,Condition,Source,Notes',
  'swsh7-215,Umbreon VMAX,holofoil,3,40.00,2026-03-02,NM,purchase,show table 12',
  'swsh7-215,Umbreon VMAX,holofoil,1,0,2026-04-01,NM,gift,from Sam',
  'swsh7-215,Umbreon VMAX,holofoil,1,,,NM,,',
  'base1-4,Charizard,unlimitedHolofoil,1,250.00,2026-05-05,LP,purchase,',
].join('\r\n');

function importedVault(): VaultClient {
  const vault = guestVault('csv');
  const headers = readHeaders(IMPORT);
  if (!headers.ok) throw new Error(headers.error);
  const plan = buildImportPlan(IMPORT, suggestMapping(headers.headers), vault.getAllLots(), {
    game: 'pokemon',
    newId: (prefix) => vault.newLotId().replace(/^vault/, prefix),
  });
  applyImportPlan(vault, plan, 'Imported a file');
  return vault;
}

describe('marking lots that carry no price snapshot', () => {
  it('a CSV import has no snapshot price, so the client alone leaves it unquoted', () => {
    const lots = importedVault().getLots('pokemon');
    expect(lots).toHaveLength(4);
    for (const lot of lots) expect(lotQuote(lot)).toBeNull();
  });

  it('asks once per exact print, never for a slab, a played copy or a sold-out lot', () => {
    const vault = importedVault();
    vault.addLot({
      game: 'pokemon',
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      variant: 'holofoil',
      condition: 'near-mint',
      quantity: 1,
      cost: UNKNOWN_COST,
      grade: { company: 'PSA', grade: '10', certNumber: null },
    });
    const sameIdOtherGame = vault.addLot({
      game: 'onepiece',
      cardId: 'swsh7-215',
      cardName: 'Not the same card',
      variant: null,
      condition: 'near-mint',
      quantity: 1,
      cost: UNKNOWN_COST,
    });
    const requests = printQuoteRequests([...vault.getLots('pokemon'), sameIdOtherGame]);
    // Three Umbreon lots are one print; the slab and the LP Charizard are not asked for.
    expect(requests).toEqual([
      {
        key: 'onepiece|swsh7-215|',
        game: 'onepiece',
        cardId: 'swsh7-215',
        finish: null,
      },
      {
        key: 'pokemon|swsh7-215|holofoil',
        game: 'pokemon',
        cardId: 'swsh7-215',
        finish: 'holofoil',
      },
    ]);
  });

  it('the server-valued example: ledger rows, totals, shelf and insurance export agree to the cent', () => {
    const vault = importedVault();
    // Sell two of the three $40 copies: three Umbreon copies are left.
    const bought = vault
      .getLots('pokemon')
      .find((l) => l.cost.state === 'known' && l.cost.unitCents === 4000) as VaultLot;
    vault.sellLot(bought.lotId, {
      quantity: 2,
      unitPriceCents: 9000,
      feesCents: 1200,
      soldAt: '2026-12-10',
    });
    const lots = vault.getLots('pokemon');
    const requests = printQuoteRequests(lots);
    const quoteFor = quoteReader(
      answersFor(requests, {
        'pokemon|swsh7-215|holofoil': answer('swsh7-215', 1482, 'holofoil'),
      })
    );

    const stats = ledgerStats(lots, quoteFor);
    expect(stats.marketValueCents).toBe(444600); // 3 x $1,482.00, what /vault/stats says
    expect(stats.quotedCopies).toBe(3);
    expect(stats.unquotedCopies).toBe(1); // the LP Charizard: never at the Near Mint price
    expect(stats.knownBasisCents).toBe(4000 + 0 + 25000);
    // Comparable: the $40 copy and the $0 gift; the unknown-cost copy is not.
    expect(stats.comparableCopies).toBe(2);
    expect(stats.unrealizedCents).toBe(2 * 148200 - 4000);

    const groups = groupLotsByPrint(lots, quoteFor);
    const umbreon = groups.find((g) => g.cardId === 'swsh7-215');
    const charizard = groups.find((g) => g.cardId === 'base1-4');
    expect(umbreon?.valueCents).toBe(444600);
    expect(umbreon?.quotedCopies).toBe(3);
    expect(charizard?.valueCents).toBeNull();
    const rowsTotal = groups.reduce((n, g) => n + (g.valueCents ?? 0), 0);
    expect(rowsTotal).toBe(stats.marketValueCents);

    const csv = parseCsv(exportInsuranceCsv(lots, quoteFor));
    if (!csv.ok) throw new Error('unreadable');
    const header = csv.rows[0];
    const total = csv.rows[csv.rows.length - 1];
    expect(total[header.indexOf('total_value')]).toBe('4446.00');
    expect(total[0]).toBe('Total of quoted copies (3 of 4; 1 without a quote)');
    const charizardRow = csv.rows.find((r) => r[0] === 'Charizard') as string[];
    expect(charizardRow[header.indexOf('unit_value')]).toBe('');
    expect(charizardRow[header.indexOf('value_basis')]).toBe('No current quote');
  });

  it('never takes another finish, a defaulted finish or another card', () => {
    const reverse: PrintQuoteRequest = {
      key: 'pokemon|swsh7-215|reverseHolofoil',
      game: 'pokemon',
      cardId: 'swsh7-215',
      finish: 'reverseHolofoil',
    };
    expect(readBatchQuote(reverse, answer('swsh7-215', 1482, 'holofoil'))).toBeNull();
    expect(
      readBatchQuote(reverse, answer('swsh7-215', 30, 'reverseholofoil', { finishDefaulted: true }))
    ).toBeNull();
    expect(readBatchQuote(reverse, answer('swsh7-94', 30, 'reverseholofoil'))).toBeNull();
    expect(readBatchQuote(reverse, answer('swsh7-215', 30, 'reverseholofoil'))).toEqual({
      unitCents: 3000,
      source: 'tcgcsv Reverse Holofoil',
      asOf: '2026-12-18',
    });
    // "unlimitedHolofoil" and "holofoil" name the same print.
    const unlimited: PrintQuoteRequest = {
      key: 'pokemon|base1-4|unlimitedHolofoil',
      game: 'pokemon',
      cardId: 'base1-4',
      finish: 'unlimitedHolofoil',
    };
    expect(readBatchQuote(unlimited, answer('base1-4', 486, 'holofoil'))?.unitCents).toBe(48600);
    // A lot with no recorded finish is marked at the card's default print, like the server does.
    const plain: PrintQuoteRequest = {
      key: 'pokemon|swsh7-215|',
      game: 'pokemon',
      cardId: 'swsh7-215',
      finish: null,
    };
    expect(
      readBatchQuote(plain, answer('swsh7-215', 1482, 'holofoil', { finishDefaulted: true }))
        ?.unitCents
    ).toBe(148200);
  });

  it('an unknown, zero, negative, non-dollar or missing answer stays unknown, never $0', () => {
    const request: PrintQuoteRequest = {
      key: 'pokemon|swsh7-152|holofoil',
      game: 'pokemon',
      cardId: 'swsh7-152',
      finish: 'holofoil',
    };
    expect(readBatchQuote(request, answer('swsh7-152', null, 'holofoil'))).toBeNull();
    expect(readBatchQuote(request, answer('swsh7-152', 0, 'holofoil'))).toBeNull();
    expect(readBatchQuote(request, answer('swsh7-152', -4, 'holofoil'))).toBeNull();
    expect(
      readBatchQuote(request, answer('swsh7-152', 1200, 'holofoil', { currency: 'JPY' }))
    ).toBeNull();
    expect(readBatchQuote(request, undefined)).toBeNull();
    expect(
      readBatchQuote(request, { cardId: 'swsh7-152', found: false, error: 'Card not found.' })
    ).toBeNull();
    expect(
      readBatchQuote(request, {
        cardId: 'swsh7-152',
        found: false,
        ambiguous: true,
        candidates: [],
      })
    ).toBeNull();

    const vault = guestVault('unknown');
    vault.addLot({
      game: 'pokemon',
      cardId: 'swsh7-152',
      cardName: 'Unpriced',
      variant: 'holofoil',
      condition: 'near-mint',
      quantity: 2,
      cost: knownCost(500),
    });
    const lots = vault.getLots('pokemon');
    const quoteFor = quoteReader(
      answersFor(printQuoteRequests(lots), {
        'pokemon|swsh7-152|holofoil': answer('swsh7-152', null, 'holofoil'),
      })
    );
    const stats = ledgerStats(lots, quoteFor);
    expect(stats.marketValueCents).toBeNull();
    expect(stats.unquotedCopies).toBe(2);
    expect(stats.unrealizedCents).toBeNull(); // not a $10 loss
  });

  it('a One Piece image id the server settled to its catalog id is the same card', () => {
    const request: PrintQuoteRequest = {
      key: 'onepiece|OP05-119|',
      game: 'onepiece',
      cardId: 'OP05-119',
      finish: null,
    };
    const settled = {
      ...answer('OP-05::OP05-119::Monkey.D.Luffy', 45.63, 'normal', { finishDefaulted: true }),
      requestedId: 'OP05-119',
    };
    expect(readBatchQuote(request, settled)?.unitCents).toBe(4563);
  });

  it('prefers the live quote to the price saved with the card, and falls back to it', () => {
    const vault = guestVault('snap');
    const withSnapshot: Omit<VaultLotInput, 'lotId'> = {
      game: 'pokemon',
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      variant: 'holofoil',
      condition: 'near-mint',
      quantity: 1,
      cost: UNKNOWN_COST,
      card: {
        id: 'swsh7-215',
        name: 'Umbreon VMAX',
        tcgplayer: { updatedAt: '2026/10/01', prices: { holofoil: { market: 900 } } },
      },
    };
    const lot = vault.addLot(withSnapshot);
    const live = quoteReader(
      new Map([
        [
          printKey(lot),
          readBatchQuote(printQuoteRequests([lot])[0], answer('swsh7-215', 1482, 'holofoil')),
        ],
      ])
    );
    expect(live(lot)?.unitCents).toBe(148200);
    // The server has nothing (or the request failed): the saved price, as the server itself does.
    const none = quoteReader(new Map([[printKey(lot), null]]));
    expect(none(lot)?.unitCents).toBe(90000);
    expect(quoteReader(new Map())(lot)?.unitCents).toBe(90000);
  });

  it('a slab or a played copy is never marked from a raw answer, even for its own print', () => {
    const vault = guestVault('slab');
    const base = {
      game: 'pokemon' as const,
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      variant: 'holofoil',
      quantity: 1,
      cost: knownCost(1000),
    };
    const slab = vault.addLot({
      ...base,
      condition: 'near-mint',
      grade: { company: 'PSA', grade: '10', certNumber: null },
    });
    const played = vault.addLot({ ...base, condition: 'heavily-played' });
    const quoteFor = quoteReader(
      new Map([['pokemon|swsh7-215|holofoil', { unitCents: 148200, source: 'tcgcsv', asOf: null }]])
    );
    expect(quoteFor(slab)).toBeNull();
    expect(quoteFor(played)).toBeNull();
  });

  it('reads a condition written in other words the way the server does', () => {
    // A lot written over the API keeps its condition text as sent. The server
    // marks anything that is not a played or damaged grade as Near Mint, so the
    // client asks for and marks the same lots, and no others.
    const vault = guestVault('words');
    const base = {
      game: 'pokemon' as const,
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      variant: 'holofoil',
      quantity: 1,
      cost: knownCost(1000),
    };
    const quoteFor = quoteReader(
      new Map([['pokemon|swsh7-215|holofoil', { unitCents: 148200, source: 'tcgcsv', asOf: null }]])
    );
    for (const condition of ['NM', 'Near Mint', 'near_mint', 'Mint', 'raw', 'near-mint']) {
      const lot = vault.addLot({ ...base, condition });
      expect(quoteFor(lot)?.unitCents, condition).toBe(148200);
    }
    const unmarked = [
      'LP',
      'Lightly Played',
      'mp',
      'Moderately-Played',
      'HP',
      'DMG',
      'Damaged',
    ].map((condition) => vault.addLot({ ...base, cardId: 'swsh7-216', condition }));
    for (const lot of unmarked) expect(quoteFor(lot), lot.condition).toBeNull();
    expect(printQuoteRequests(unmarked)).toEqual([]);
  });
});
