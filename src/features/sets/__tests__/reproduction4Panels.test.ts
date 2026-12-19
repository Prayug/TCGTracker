import { describe, expect, it } from 'vitest';
import type { OnePieceCard } from '../../../types/onepiece';
import type { SetTrackerCard } from '../../../services/setTrackerService';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  completionMilestones,
  customScope,
  gapsByRarity,
  summarizeScope,
  totalsOf,
  type ScopeSummary,
  type SetScope,
} from '../scope/setScope';
import { budgetPlan, completionPerDollar, rarestGaps } from '../scope/gaps';
import { binderDraftForScope, missingLine, moneyText, wantedLine } from '../scope/handoff';
import { centsText, scopeExportRows } from '../scope/scopeExport';
import { buildOnePieceSlotViews, buildPokemonSlotViews, wishKey } from '../scope/setView';
import { FROZEN_EVOLVING_SKIES, frozenEvolvingSkiesPayload } from './evolvingSkiesFrozen';

/**
 * Brief reproduction 4, attacked panel by panel: with zero owned and full
 * price coverage, every figure the set page derives under one scope (the
 * summary, the cheapest way forward, rarest gaps, completion per dollar, the
 * budget plan, the export, the binder and wishlist hand-offs) must put the
 * cost to complete at exactly the same cents as the set value. With one
 * unpriced slot, none of them may treat it as free or drop it from a count.
 */

function exportValue(rows: string[][], label: string): string | undefined {
  return rows.find((r) => r[0] === label)?.[1];
}

/** Every derived figure that names a total cost for the scope's missing slots. */
function missingCostsByPanel(summary: ScopeSummary) {
  const milestones = completionMilestones(summary, [100]);
  const gaps = rarestGaps(summary);
  const perDollar = completionPerDollar(summary);
  const everything = budgetPlan(summary, summary.valueCents);
  return {
    summary: summary.missingCostCents,
    cheapestWayToComplete: milestones[0].costCents,
    rarestGaps: gaps.reduce((sum, g) => sum + g.missingCostCents, 0),
    gapsByRarity: gapsByRarity(summary).reduce((sum, g) => sum + g.missingCostCents, 0),
    completionPerDollar: perDollar.ranked.reduce((sum, r) => sum + r.costCents, 0),
    budgetPlanAtValue: everything.spentCents,
  };
}

describe('reproduction 4: Evolving Skies, zero owned, full coverage', () => {
  const payload = frozenEvolvingSkiesPayload() as unknown as SetTrackerCard[];
  const { views } = buildPokemonSlotViews(payload);
  const slots = views.map((v) => v.slot);
  const viewBySlot = new Map(views.map((v) => [v.slot.slotId, v]));

  const cases: [string, SetScope, number, number][] = [
    ['numbered checklist', NUMBERED_SCOPE, 237, FROZEN_EVOLVING_SKIES.primaryCents],
    [
      'master set',
      MASTER_SCOPE,
      237 + FROZEN_EVOLVING_SKIES.reverseCount,
      FROZEN_EVOLVING_SKIES.masterCents,
    ],
    ['reverse holos only', customScope(['reverse'], null), 132, FROZEN_EVOLVING_SKIES.reverseCents],
  ];

  for (const [name, scope, required, valueCents] of cases) {
    describe(name, () => {
      const summary = summarizeScope(slots, [], scope);

      it('the summary: cost to complete equals value, every slot priced and counted', () => {
        expect(summary.required).toBe(required);
        expect(summary.missing).toBe(required);
        expect(summary.unpricedCount).toBe(0);
        expect(summary.valueCents).toBe(valueCents);
        expect(summary.missingCostCents).toBe(valueCents);
        expect(summary.costIsComplete).toBe(true);
      });

      it('every panel that totals the missing slots lands on the set value to the cent', () => {
        const costs = missingCostsByPanel(summary);
        for (const [panel, cents] of Object.entries(costs)) {
          expect({ panel, cents }).toEqual({ panel, cents: valueCents });
        }
      });

      it('rarest gaps and completion per dollar count every missing slot exactly once', () => {
        const gaps = rarestGaps(summary);
        expect(gaps.reduce((n, g) => n + g.missing.length, 0)).toBe(required);
        expect(gaps.reduce((n, g) => n + g.missingUnpricedCount, 0)).toBe(0);
        const { ranked, unpriced } = completionPerDollar(summary);
        expect(ranked.reduce((n, r) => n + r.missingPricedCount, 0)).toBe(required);
        expect(unpriced).toEqual([]);
      });

      it('a budget of exactly the value completes the scope; one cent less does not', () => {
        const full = budgetPlan(summary, valueCents);
        expect(full.ownedAfter).toBe(required);
        expect(full.leftCents).toBe(0);
        const short = budgetPlan(summary, valueCents - 1);
        expect(short.ownedAfter).toBe(required - 1);
        expect(short.spentCents).toBeLessThan(valueCents);
      });

      it('the export carries the same value and cost under the same scope label', () => {
        const rows = scopeExportRows({
          summary,
          statuses: summary.statuses,
          viewBySlot,
          wished: new Set(),
        });
        expect(exportValue(rows, 'Set value')).toBe(centsText(valueCents));
        expect(exportValue(rows, 'Cost to complete')).toBe(centsText(valueCents));
        expect(exportValue(rows, 'Missing')).toBe(String(required));
        const priced = rows
          .slice(1)
          .filter((r) => r.length === 8)
          .reduce((sum, r) => sum + Math.round(Number(r[7]) * 100), 0);
        expect(priced).toBe(valueCents);
      });

      it('the wishlist and missing lines name the same cost', () => {
        expect(missingLine(summary)).toContain(`${moneyText(valueCents)} to complete`);
        expect(missingLine(summary)).not.toContain('at least');
        const everythingWanted = totalsOf(summary.statuses);
        expect(wantedLine('Scope', everythingWanted)).toContain(`${moneyText(valueCents)} to buy`);
      });

      it('the binder hand-off has one pocket per slot and a budget of the same cents', () => {
        const draft = binderDraftForScope({
          setName: 'Evolving Skies',
          game: 'pokemon',
          summary,
          statuses: summary.statuses,
          viewBySlot,
        });
        expect(draft.slots).toHaveLength(required);
        expect(draft.budgetCents).toBe(valueCents);
        expect(draft.slots.reduce((sum, s) => sum + (s.marketPriceCents ?? 0), 0)).toBe(valueCents);
        expect(draft.themeDescription).toContain(moneyText(valueCents));
      });
    });
  }

  it('the old $43.99 gap cannot appear: no panel pairs a master value with a numbered cost', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(master.valueCents - numbered.missingCostCents).toBe(4_399);
    for (const s of [numbered, master]) {
      expect(new Set(Object.values(missingCostsByPanel(s)))).toEqual(new Set([s.valueCents]));
    }
  });
});

describe('reproduction 4 with one unpriced reverse holo: unknown is never free', () => {
  const payload = frozenEvolvingSkiesPayload() as unknown as SetTrackerCard[];
  const card = payload.find((c) => c.id === 'swsh7-7')!;
  const reverse = card.finishes!.find((f) => f.role === 'reverse')!;
  const reverseCents = Math.round((reverse.price as number) * 100);
  reverse.price = null;
  const { views } = buildPokemonSlotViews(payload);
  const slots = views.map((v) => v.slot);
  const viewBySlot = new Map(views.map((v) => [v.slot.slotId, v]));
  const summary = summarizeScope(slots, [], MASTER_SCOPE);
  const knownCents = FROZEN_EVOLVING_SKIES.masterCents - reverseCents;

  it('stays in every denominator and out of every sum', () => {
    expect(summary.required).toBe(369);
    expect(summary.unpricedCount).toBe(1);
    expect(summary.valueCents).toBe(knownCents);
    expect(summary.missingCostCents).toBe(knownCents);
    expect(summary.costIsComplete).toBe(false);
    expect(summary.coveragePct).toBeCloseTo((368 / 369) * 100, 10);
  });

  it('completion stays unknown in the cheapest way forward and out of reach of any budget', () => {
    expect(completionMilestones(summary, [100])[0].costCents).toBeNull();
    const plan = budgetPlan(summary, 100_000_000);
    expect(plan.ownedAfter).toBe(368);
    expect(plan.unpricedMissing).toBe(1);
    expect(plan.spentCents).toBe(knownCents);
  });

  it('rarest gaps and completion per dollar keep it as a counted gap with no cost', () => {
    const gaps = rarestGaps(summary);
    expect(gaps.reduce((n, g) => n + g.missingUnpricedCount, 0)).toBe(1);
    expect(gaps.reduce((n, g) => n + g.missing.length, 0)).toBe(369);
    const { ranked } = completionPerDollar(summary);
    expect(ranked.reduce((n, r) => n + r.missingUnpricedCount, 0)).toBe(1);
    expect(ranked.reduce((sum, r) => sum + r.costCents, 0)).toBe(knownCents);
  });

  it('the export leaves its price blank and says the cost is a floor', () => {
    const rows = scopeExportRows({
      summary,
      statuses: summary.statuses,
      viewBySlot,
      wished: new Set(),
    });
    const row = rows.find((r) => r[1] === card.name && r[3] === 'Reverse holo')!;
    expect(row[7]).toBe('');
    expect(rows.find((r) => r[0] === 'Cost to complete')).toEqual([
      'Cost to complete',
      centsText(knownCents),
      '1 missing with no price, not included',
    ]);
    expect(missingLine(summary)).toContain(`at least ${moneyText(knownCents)}`);
  });

  it('the binder pocket for it carries no price rather than a zero', () => {
    const draft = binderDraftForScope({
      setName: 'Evolving Skies',
      game: 'pokemon',
      summary,
      statuses: summary.statuses,
      viewBySlot,
    });
    const pocket = draft.slots.find((s) => JSON.parse(s.cardSnapshot).cardName.includes('Reverse'));
    expect(pocket).toBeDefined();
    const unpriced = draft.slots.filter((s) => s.marketPriceCents === undefined);
    expect(unpriced).toHaveLength(1);
    expect(JSON.parse(unpriced[0].cardSnapshot).marketPrice).toBeNull();
  });
});

describe('binder hand-off of part of a scope (a budget plan, a rarest gap)', () => {
  const payload = frozenEvolvingSkiesPayload() as unknown as SetTrackerCard[];
  const { views } = buildPokemonSlotViews(payload);
  const slots = views.map((v) => v.slot);
  const viewBySlot = new Map(views.map((v) => [v.slot.slotId, v]));
  const summary = summarizeScope(slots, [], MASTER_SCOPE);
  const plan = budgetPlan(summary, 5_00);
  const part = `what ${moneyText(500)} buys, cheapest first`;
  const draft = binderDraftForScope({
    setName: 'Evolving Skies',
    game: 'pokemon',
    summary,
    statuses: plan.slots,
    viewBySlot,
    part,
  });

  it('budgets the part it holds, not the whole scope', () => {
    expect(plan.slots.length).toBeGreaterThan(0);
    expect(draft.slots).toHaveLength(plan.slots.length);
    expect(draft.budgetCents).toBe(plan.spentCents);
  });

  it('says what part of which scope it is, with that part’s own count and cost', () => {
    expect(draft.name).toContain(part);
    expect(draft.themeDescription).toContain('Master set');
    expect(draft.themeDescription).toContain(`${plan.slots.length} pockets`);
    expect(draft.themeDescription).toContain(moneyText(plan.spentCents));
    expect(draft.themeDescription).not.toContain(moneyText(summary.missingCostCents));
  });

  it('each pocket names its exact print, finish included', () => {
    const reverse = draft.slots
      .map((s) => JSON.parse(s.cardSnapshot))
      .find((snap) => snap.finish === 'reverseHolofoil');
    expect(reverse).toBeDefined();
    expect(reverse.cardName).toMatch(/Reverse holo/);
  });
});

describe('a One Piece set with parallels, zero owned, full coverage', () => {
  const card = (
    id: string,
    number: string,
    name: string,
    rarity: string,
    marketPrice: number | null
  ): OnePieceCard =>
    ({
      id,
      number,
      name,
      rarity,
      marketPrice,
      cardImageId: id.split('::')[1],
      images: { small: '', large: '' },
      set: { id: 'OP-91', name: 'Test Tides' },
    }) as unknown as OnePieceCard;
  const prints = [
    card('OP-91::OP91-001::Captain', 'OP91-001', 'Captain', 'L', 1.5),
    card('OP-91::OP91-001_p1::Captain (Parallel)', 'OP91-001', 'Captain (Parallel)', 'L', 60),
    card('OP-91::OP91-002::Navigator', 'OP91-002', 'Navigator', 'SR', 4),
    card('OP-91::OP91-002_p1::Navigator (Parallel)', 'OP91-002', 'Navigator (Parallel)', 'SR', 25),
    card(
      'OP-91::OP91-002_p2::Navigator (Parallel)',
      'OP91-002',
      'Navigator (Parallel)',
      'SR',
      31.07
    ),
    card('OP-91::OP91-003::Cook', 'OP91-003', 'Cook', 'C', 0.1),
  ];
  const { views } = buildOnePieceSlotViews(prints);
  const slots = views.map((v) => v.slot);
  const viewBySlot = new Map(views.map((v) => [v.slot.slotId, v]));

  it('numbered: one pocket per number; master: every parallel is its own slot', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(numbered.required).toBe(3);
    expect(numbered.valueCents).toBe(150 + 400 + 10);
    expect(master.required).toBe(6);
    expect(master.valueCents).toBe(150 + 6000 + 400 + 2500 + 3107 + 10);
    for (const s of [numbered, master]) {
      expect(new Set(Object.values(missingCostsByPanel(s)))).toEqual(new Set([s.valueCents]));
    }
  });

  it('two parallels of one number named alike stay two slots with two prices in the export', () => {
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    const rows = scopeExportRows({
      summary: master,
      statuses: master.statuses,
      viewBySlot,
      wished: new Set(),
    });
    const navigatorParallels = rows.filter((r) => r[1] === 'Navigator (Parallel)');
    expect(navigatorParallels.map((r) => r[7]).sort()).toEqual(['25.00', '31.07']);
    expect(new Set(navigatorParallels.map((r) => r[3])).size).toBe(2);
  });

  it('a print the archive prices at 0 is unknown and counted, not a free slot', () => {
    const zeroed = prints.map((p) =>
      p.id.endsWith('_p2::Navigator (Parallel)') ? ({ ...p, marketPrice: 0 } as OnePieceCard) : p
    );
    const built = buildOnePieceSlotViews(zeroed);
    const master = summarizeScope(
      built.views.map((v) => v.slot),
      [],
      MASTER_SCOPE
    );
    expect(master.unpricedCount).toBe(1);
    expect(master.costIsComplete).toBe(false);
    expect(budgetPlan(master, 1_000_000).ownedAfter).toBe(5);
    expect(completionMilestones(master, [100])[0].costCents).toBeNull();
  });

  it('wanting a parallel keys it by its own print, never by the base card', () => {
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    const keys = master.statuses.map((s) => wishKey(s.slot));
    expect(new Set(keys).size).toBe(6);
  });
});
