import {
  HISTORY_LIMITS,
  HistoryRequestError,
  PortfolioHistoryService,
  computePortfolioHistory,
  markOn,
  type HistoryLot,
  type MarkPoint,
  type PortfolioHistory,
} from '..';

const FROM = '2026-12-01';
const TO = '2026-12-10';

function lot(over: Partial<HistoryLot> & Pick<HistoryLot, 'lotId' | 'cardId'>): HistoryLot {
  return {
    game: 'pokemon',
    cardName: over.cardId,
    variant: 'holofoil',
    condition: 'near-mint',
    quantity: 1,
    cost: { state: 'known', unitCents: 4000 },
    acquiredAt: '2026-11-01',
    createdAt: '2026-11-01T00:00:00.000Z',
    deletedAt: null,
    grade: null,
    card: { set: { id: 'swsh7', name: 'Evolving Skies', series: 'Sword & Shield' } },
    sales: [],
    ...over,
  };
}

/** One mark per listed day, in cents. */
function series(entries: Record<string, number>): MarkPoint[] {
  return Object.entries(entries)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, cents]) => ({ day, cents }));
}

function daily(from: string, to: string, cents: (i: number) => number): MarkPoint[] {
  const out: MarkPoint[] = [];
  const start = Date.parse(`${from}T00:00:00Z`);
  for (let i = 0; ; i += 1) {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    if (day > to) break;
    out.push({ day, cents: cents(i) });
  }
  return out;
}

// A: bought mid-period (Dec 4), two copies at $40 each.
const bought = lot({ lotId: 'A', cardId: 'swsh7-1', quantity: 2, acquiredAt: '2026-12-04' });
// B: held from before the window; one of three copies sold on Dec 6 for $70 less $5 fees.
const partlySold = lot({
  lotId: 'B',
  cardId: 'swsh7-2',
  quantity: 2,
  sales: [
    {
      quantity: 1,
      unitPriceCents: 7000,
      feesCents: 500,
      soldAt: '2026-12-06T15:00:00.000Z',
      realizedCents: 7000 - 500 - 4000,
      voidedAt: null,
    },
    // A reversed sale changes nothing.
    {
      quantity: 2,
      unitPriceCents: 9000,
      feesCents: 0,
      soldAt: '2026-12-03T10:00:00.000Z',
      realizedCents: 10000,
      voidedAt: '2026-12-03T11:00:00.000Z',
    },
  ],
});
// C: one copy whose print has missing marks: Dec 1-2, then nothing until Dec 8.
const gappy = lot({ lotId: 'C', cardId: 'swsh7-3', cost: { state: 'unknown' } });
// D: a slab is never marked at the raw price.
const slab = lot({
  lotId: 'D',
  cardId: 'swsh7-1',
  grade: { company: 'PSA', grade: '10', certNumber: null },
});
// E: deleted, so not in the history at all.
const deleted = lot({ lotId: 'E', cardId: 'swsh7-2', deletedAt: '2026-12-02T00:00:00.000Z' });

const marks = new Map<string, MarkPoint[]>([
  // $50 on Dec 1, rising $1 a day.
  ['pokemon|swsh7-1|holofoil', daily('2026-11-25', TO, (i) => 4400 + i * 100)],
  ['pokemon|swsh7-2|holofoil', daily('2026-11-25', TO, () => 6000)],
  [
    'pokemon|swsh7-3|holofoil',
    series({ '2026-12-01': 1000, '2026-12-02': 1100, '2026-12-08': 1500 }),
  ],
]);

function run(lots: HistoryLot[], maxStaleDays = 2): PortfolioHistory {
  return computePortfolioHistory(lots, marks, { from: FROM, to: TO, maxStaleDays });
}

function day(h: PortfolioHistory, d: string) {
  const found = h.days.find((x) => x.day === d);
  if (!found) throw new Error(`no ${d}`);
  return found;
}

const markA = (d: string) => markOn(marks.get('pokemon|swsh7-1|holofoil'), d, 2)!;

describe('portfolio history engine', () => {
  const h = run([bought, partlySold, gappy, slab, deleted]);

  it('values each day from held copies and that day’s mark', () => {
    // Dec 1: B holds 3 copies at $60, C 1 copy at $10; A not bought yet, D unmarkable.
    expect(day(h, '2026-12-01').valueCents).toBe(3 * 6000 + 1000);
    expect(day(h, '2026-12-01').heldCopies).toBe(3 + 1 + 1);
    expect(day(h, '2026-12-01').markedCopies).toBe(4);
    // Dec 4: A arrives (2 copies); C still uses its Dec 2 mark (2 days old, the limit).
    expect(day(h, '2026-12-04').valueCents).toBe(2 * markA('2026-12-04') + 3 * 6000 + 1100);
    // Dec 6: one copy of B sold.
    expect(day(h, '2026-12-06').valueCents).toBe(2 * markA('2026-12-06') + 2 * 6000);
    // Dec 10: C is marked again from its Dec 8 observation.
    expect(day(h, '2026-12-10').valueCents).toBe(2 * markA('2026-12-10') + 2 * 6000 + 1500);
  });

  it('a lot bought mid-period enters as an acquisition and a deposit on its day', () => {
    expect(day(h, '2026-12-03').valueCents).toBe(3 * 6000 + 1100);
    const d4 = day(h, '2026-12-04');
    expect(d4.acquiredCopies).toBe(2);
    expect(d4.depositsCents).toBe(8000);
    expect(d4.acquisitionsCents).toBe(2 * markA('2026-12-04'));
    // From the next day its value changes only by market movement.
    expect(day(h, '2026-12-05').movementCents).toBe(
      2 * (markA('2026-12-05') - markA('2026-12-04'))
    );
  });

  it('a partial sale records proceeds, fees and realized result, and the exit at the last mark', () => {
    const d6 = day(h, '2026-12-06');
    expect(d6.soldCopies).toBe(1);
    expect(d6.proceedsCents).toBe(7000);
    expect(d6.feesCents).toBe(500);
    expect(d6.realizedCents).toBe(2500);
    expect(d6.exitsCents).toBe(6000);
    expect(d6.heldCopies).toBe(2 + 2 + 1 + 1);
    // The reversed sale on Dec 3 left nothing behind.
    expect(day(h, '2026-12-03').soldCopies).toBe(0);
    expect(day(h, '2026-12-03').exitsCents).toBe(0);
  });

  it('missing marks become coverage changes, never interpolated or read from a later day', () => {
    // C lost its mark on Dec 5 (Dec 2 + 2 days) and regained it on Dec 8.
    expect(day(h, '2026-12-05').coverageCents).toBe(-1100);
    expect(day(h, '2026-12-08').coverageCents).toBe(1500);
    for (const d of ['2026-12-05', '2026-12-06', '2026-12-07']) {
      expect(day(h, d).markedCopies).toBe(day(h, d).heldCopies - 2);
    }
    // No mark exists before the first observation.
    expect(markOn(marks.get('pokemon|swsh7-3|holofoil'), '2026-11-30', 30)).toBeNull();
    // Between observations the earlier one is used only while it is fresh.
    expect(markOn(marks.get('pokemon|swsh7-3|holofoil'), '2026-12-04', 2)).toBe(1100);
    expect(markOn(marks.get('pokemon|swsh7-3|holofoil'), '2026-12-05', 2)).toBeNull();
  });

  it('every day’s change splits exactly into acquisitions, exits, movement and coverage', () => {
    for (let i = 1; i < h.days.length; i += 1) {
      const d = h.days[i];
      const change = d.valueCents - h.days[i - 1].valueCents;
      expect(d.acquisitionsCents - d.exitsCents + d.movementCents + d.coverageCents).toBe(change);
    }
    const t = h.totals;
    expect(t.acquisitionsCents - t.exitsCents + t.movementCents + t.coverageCents).toBe(
      t.endValueCents - t.startValueCents
    );
  });

  it('attribution by card, set, era and language adds up to the totals', () => {
    for (const dim of ['card', 'set', 'era', 'language'] as const) {
      const rows = h.attribution[dim];
      const sum = (pick: (r: (typeof rows)[number]) => number) =>
        rows.reduce((n, r) => n + pick(r), 0);
      expect(sum((r) => r.endValueCents - r.startValueCents)).toBe(
        h.totals.endValueCents - h.totals.startValueCents
      );
      expect(sum((r) => r.movementCents)).toBe(h.totals.movementCents);
      expect(sum((r) => r.realizedCents)).toBe(h.totals.realizedCents);
    }
    expect(h.attribution.set.map((r) => r.label)).toEqual(['Evolving Skies']);
    expect(h.attribution.era.map((r) => r.label)).toEqual(['Sword & Shield']);
    expect(h.attribution.language.map((r) => r.label)).toEqual(['English']);
    expect(h.attribution.card).toHaveLength(3);
  });

  it('reports what it could not value instead of counting it as zero', () => {
    expect(h.unmarkableCopies).toBe(1);
    expect(h.deletedLots).toBe(1);
    expect(h.firstMarkedDay).toBe(FROM);
    // An unknown-cost acquisition is counted, not deposited as $0.
    const late = run([
      lot({ lotId: 'F', cardId: 'swsh7-2', acquiredAt: '2026-12-09', cost: { state: 'unknown' } }),
    ]);
    expect(day(late, '2026-12-09').unknownCostCopies).toBe(1);
    expect(day(late, '2026-12-09').depositsCents).toBe(0);
    // A sale from a lot with unknown cost has an unknown result.
    const unknownSale = run([
      lot({
        lotId: 'G',
        cardId: 'swsh7-2',
        cost: { state: 'unknown' },
        quantity: 0,
        sales: [
          {
            quantity: 1,
            unitPriceCents: 5000,
            feesCents: 0,
            soldAt: '2026-12-05T00:00:00Z',
            realizedCents: null,
            voidedAt: null,
          },
        ],
      }),
    ]);
    expect(unknownSale.totals.unknownRealizedSales).toBe(1);
    expect(unknownSale.totals.realizedCents).toBe(0);
    // With no dated marks at all there is no reconstructed day.
    expect(run([slab]).firstMarkedDay).toBeNull();
  });

  it('a lot with no acquired date counts from the day it was recorded', () => {
    const undated = run([
      lot({
        lotId: 'H',
        cardId: 'swsh7-2',
        acquiredAt: null,
        createdAt: '2026-12-07T09:00:00.000Z',
      }),
    ]);
    expect(undated.undatedLots).toBe(1);
    expect(day(undated, '2026-12-06').heldCopies).toBe(0);
    expect(day(undated, '2026-12-07').acquisitionsCents).toBe(6000);
  });
});

describe('PortfolioHistoryService', () => {
  const now = () => new Date('2026-12-10T12:00:00.000Z');

  it('caches by scope and window and stays within its bounds', async () => {
    const loadMarks = jest.fn(async () => marks);
    const service = new PortfolioHistoryService({ loadMarks, now, maxEntries: 2 });
    const first = await service.compute('u1:v5', 'pokemon', [bought, partlySold], 10);
    expect(first.cached).toBe(false);
    expect(first.history.from).toBe(FROM);
    expect(first.history.to).toBe(TO);
    const again = await service.compute('u1:v5', 'pokemon', [bought, partlySold], 10);
    expect(again.cached).toBe(true);
    expect(loadMarks).toHaveBeenCalledTimes(1);
    // A new collection version is a new answer.
    await service.compute('u1:v6', 'pokemon', [bought], 10);
    await service.compute('u1:v7', 'pokemon', [bought], 10);
    expect(loadMarks).toHaveBeenCalledTimes(3);
    expect(service.cacheSize).toBe(2);
  });

  it('clamps the window and refuses collections over the lot limit', async () => {
    expect(PortfolioHistoryService.clampDays('9999')).toBe(HISTORY_LIMITS.maxDays);
    expect(PortfolioHistoryService.clampDays('1')).toBe(HISTORY_LIMITS.minDays);
    expect(PortfolioHistoryService.clampDays('abc')).toBe(HISTORY_LIMITS.defaultDays);
    const service = new PortfolioHistoryService({ loadMarks: async () => new Map(), now });
    const many = Array.from({ length: HISTORY_LIMITS.maxLots + 1 }, (_, i) =>
      lot({ lotId: `L${i}`, cardId: 'swsh7-9' })
    );
    await expect(service.compute('u1:v1', 'pokemon', many, 30)).rejects.toBeInstanceOf(
      HistoryRequestError
    );
  });

  it('asks for marks only for the requested game and markable copies', async () => {
    const loadMarks = jest.fn(async () => new Map<string, MarkPoint[]>());
    const service = new PortfolioHistoryService({ loadMarks, now });
    const op = lot({
      lotId: 'O',
      game: 'onepiece',
      cardId: 'OP-05::OP05-119_p1::Luffy',
      variant: null,
    });
    const opImageId = lot({ lotId: 'P', game: 'onepiece', cardId: 'OP05-119', variant: null });
    await service.compute('u2:v1', 'onepiece', [op, opImageId, bought, slab], 30);
    expect(loadMarks).toHaveBeenCalledWith(
      [
        {
          key: 'onepiece|OP-05::OP05-119_p1::Luffy',
          game: 'onepiece',
          cardId: op.cardId,
          variant: null,
        },
      ],
      '2026-11-04',
      TO
    );
  });
});
