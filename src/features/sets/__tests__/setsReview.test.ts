import { describe, expect, it } from 'vitest';
import type { OnePieceCard } from '../../../types/onepiece';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  completionMilestones,
  gapsByRarity,
  stableBasketHistory,
  summarizeScope,
  type SlotObservation,
} from '../scope/setScope';
import { buildOnePieceSlotViews } from '../scope/setView';
import { csvCell, scopeCsv, scopeExportRows } from '../scope/scopeExport';

/**
 * One Piece fixture: eight numbers, number 008 with two parallels the catalog
 * names alike, and number 007 with no price at all.
 */
const op = (
  number: string,
  name: string,
  rarity: string,
  marketPrice: number | undefined,
  print = number
): OnePieceCard => ({
  id: `OP-92::${print}::${name}`,
  number,
  name,
  cardImageId: print,
  marketPrice,
  rarity,
  images: { small: '', large: '' },
  set: { id: 'OP-92', name: 'Fixture Tides' },
});

const onePieceCards = (): OnePieceCard[] => [
  op('OP92-001', 'Deckhand', 'C', 0.1),
  op('OP92-002', 'Lookout', 'C', 0.2),
  op('OP92-003', 'Cook', 'C', 0.3),
  op('OP92-004', 'Gunner', 'UC', 0.5),
  op('OP92-005', 'Pilot', 'UC', 1),
  op('OP92-006', 'First Mate', 'R', 4),
  op('OP92-007', 'Stowaway', 'SR', undefined),
  op('OP92-008', 'Captain', 'SEC', 40),
  op('OP92-008', 'Captain (Parallel)', 'SEC', 300, 'OP92-008_p1'),
  op('OP92-008', 'Captain (Parallel)', 'SEC', 120, 'OP92-008_p2'),
];

describe('a One Piece set with alike-named parallels and an unpriced card', () => {
  const { views } = buildOnePieceSlotViews(onePieceCards());
  const slots = views.map((v) => v.slot);
  const viewBySlot = new Map(views.map((v) => [v.slot.slotId, v]));

  it('tells parallels the catalog names alike apart by their print', () => {
    const tags = views.filter((v) => v.slot.role === 'parallel').map((v) => v.tag);
    expect(tags).toEqual(['Parallel p1', 'Parallel p2']);
  });

  it('counts the unpriced card in every denominator and leaves it out of every sum', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    expect(numbered.required).toBe(8);
    expect(numbered.pricedCount).toBe(7);
    expect(numbered.missingUnpricedCount).toBe(1);
    expect(numbered.missingCostCents).toBe(10 + 20 + 30 + 50 + 100 + 400 + 4000);
    expect(numbered.costIsComplete).toBe(false);

    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(master.required).toBe(10);
    expect(master.missingCostCents).toBe(4610 + 30000 + 12000);
  });

  it('best completion per dollar: cheapest slots first, and complete is unknown while a slot has no price', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    expect(completionMilestones(numbered, [25, 50, 75, 100])).toEqual([
      { targetPct: 25, slotsNeeded: 2, costCents: 30 },
      { targetPct: 50, slotsNeeded: 4, costCents: 110 },
      { targetPct: 75, slotsNeeded: 6, costCents: 610 },
      { targetPct: 100, slotsNeeded: 8, costCents: null },
    ]);
    // Owning the base Captain through its parallel fills that number once.
    const withParallel = summarizeScope(
      slots,
      [{ cardId: 'OP-92::OP92-008_p1::Captain (Parallel)', finish: null, quantity: 1 }],
      NUMBERED_SCOPE
    );
    expect(withParallel.owned).toBe(1);
    expect(completionMilestones(withParallel, [50])).toEqual([
      { targetPct: 50, slotsNeeded: 3, costCents: 60 },
    ]);
  });

  it('rarest gaps keep the unpriced card as a counted gap with no cost', () => {
    const gaps = gapsByRarity(summarizeScope(slots, [], MASTER_SCOPE));
    const sr = gaps.find((g) => g.rarity === 'SR')!;
    expect(sr).toMatchObject({ missing: 1, missingPricedCount: 0, missingUnpricedCount: 1 });
    expect(sr.missingCostCents).toBe(0);
    const sec = gaps.find((g) => g.rarity === 'SEC')!;
    expect(sec).toMatchObject({ required: 3, missing: 3, missingCostCents: 46000 });
  });

  it('stable-basket history: a never-priced card and a late parallel stay out of every point', () => {
    const basket = summarizeScope(slots, [], MASTER_SCOPE).statuses.map((s) => s.slot);
    const obs: SlotObservation[] = [];
    const days = ['2026-12-01', '2026-12-02', '2026-12-03'];
    for (const s of basket) {
      if (s.priceCents == null) continue; // the Stowaway never had a price
      const late = s.cardId.includes('_p2');
      for (const [i, date] of days.entries()) {
        if (late && i < 2) continue; // the second parallel is first seen on the last day
        obs.push({ slotId: s.slotId, date, priceCents: s.priceCents + i * 10 });
      }
    }
    // 10 slots: 8 seen from day one (80%), 9 by day three (90%).
    const history = stableBasketHistory(basket, obs);
    expect(history.basketCount).toBe(10);
    expect(history.excludedNoHistory).toBe(1);
    expect(history.startDate).toBe('2026-12-03');
    expect(history.stableCount).toBe(9);
    // One point only: the rule needs two, so no line is drawn rather than a misleading one.
    expect(history.points).toHaveLength(1);
    expect(history.meetsCoverageRule).toBe(false);

    // With the late parallel priced from day one, 9 of 10 slots carry the series.
    const early = obs.concat(
      days.slice(0, 2).map((date) => ({
        slotId: basket.find((s) => s.cardId.includes('_p2'))!.slotId,
        date,
        priceCents: 12000,
      }))
    );
    const drawn = stableBasketHistory(basket, early);
    expect(drawn.startDate).toBe('2026-12-01');
    expect(drawn.stableCount).toBe(9);
    expect(drawn.points.map((p) => p.date)).toEqual(days);
    // Every point sums the same nine slots.
    const nine = basket.filter((s) => s.priceCents != null).map((s) => s.priceCents!);
    expect(drawn.points[0].valueCents).toBe(nine.reduce((a, b) => a + b, 0));
    expect(drawn.meetsCoverageRule).toBe(true);
  });

  it('the export names its scope, keeps the unpriced price blank and the parallels apart', () => {
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    const rows = scopeExportRows({
      summary: master,
      statuses: master.statuses,
      viewBySlot,
      wished: new Set(),
    });
    const stowaway = rows.find((r) => r[1] === 'Stowaway')!;
    expect(stowaway[7]).toBe('');
    expect(rows.filter((r) => r[1] === 'Captain (Parallel)').map((r) => r[3])).toEqual([
      'Parallel p1',
      'Parallel p2',
    ]);
    expect(rows).toContainEqual([
      'Scope',
      'Master set',
      'Every numbered card plus every other finish and parallel the catalog lists',
    ]);
    expect(rows).toContainEqual([
      'Cost to complete',
      '466.10',
      '1 missing with no price, not included',
    ]);
  });
});

describe('CSV export is safe to open in a spreadsheet', () => {
  it('shows a would-be formula as text', () => {
    expect(csvCell('=HYPERLINK("http://example.invalid","x")')).toBe(
      `"'=HYPERLINK(""http://example.invalid"",""x"")"`
    );
    expect(csvCell('+SUM(A1:A9)')).toBe(`"'+SUM(A1:A9)"`);
    expect(csvCell('-2+3')).toBe(`"'-2+3"`);
    expect(csvCell('@cmd')).toBe(`"'@cmd"`);
    expect(csvCell('\tTab')).toBe(`"'\tTab"`);
    expect(csvCell('\rReturn')).toBe(`"'\rReturn"`);
  });

  it('leaves ordinary values exactly as they are, quoted', () => {
    expect(csvCell('Umbreon VMAX')).toBe('"Umbreon VMAX"');
    expect(csvCell('8028.98')).toBe('"8028.98"');
    expect(csvCell('')).toBe('""');
    expect(csvCell('Pikachu, "Surfing"')).toBe('"Pikachu, ""Surfing"""');
  });

  it('protects a hostile card name all the way through the export', () => {
    const cards = onePieceCards();
    cards[0] = op('OP92-001', '=cmd|" /C calc"!A0', 'C', 0.1);
    const { views } = buildOnePieceSlotViews(cards);
    const slots = views.map((v) => v.slot);
    const summary = summarizeScope(slots, [], NUMBERED_SCOPE);
    const csv = scopeCsv(
      scopeExportRows({
        summary,
        statuses: summary.statuses,
        viewBySlot: new Map(views.map((v) => [v.slot.slotId, v])),
        wished: new Set(),
      })
    );
    const lines = csv.split('\r\n');
    expect(lines[1]).toBe(
      `"OP92-001","'=cmd|"" /C calc""!A0","C","Numbered card","no","0","no","0.10"`
    );
    expect(csv.endsWith('\r\n')).toBe(true);
    // No cell anywhere starts with a formula character once its quote is opened.
    for (const line of lines) expect(line).not.toMatch(/(^|,)"[=+\-@]/);
  });
});
