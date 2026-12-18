import type { ScopeSummary, SlotRole, SlotStatus } from './setScope';

/**
 * Derived figures for the missing part of a scope: the rarest gaps, where a
 * dollar closes the most slots, and what a budget buys. Money is integer
 * cents. A slot with no price is never read as free: it is counted, named and
 * left out of every sum, so a figure built on priced slots says how many it
 * could not include.
 */

type Statuses = Pick<ScopeSummary, 'statuses'>;

const ROLE_SUFFIX: Partial<Record<SlotRole, string>> = {
  reverse: 'reverse holo',
  parallel: 'parallel',
  finish: 'other finish',
};

/** The group a slot is filed under: its rarity, with the print kind when it is not the numbered card. */
export function gapGroupOf(status: SlotStatus): string {
  const rarity = status.slot.rarity || 'No rarity listed';
  const suffix = ROLE_SUFFIX[status.slot.role];
  return suffix ? `${rarity}, ${suffix}` : rarity;
}

const byNumberThenId = (a: SlotStatus, b: SlotStatus) =>
  a.slot.pocket.localeCompare(b.slot.pocket, undefined, { numeric: true }) ||
  (a.slot.slotId < b.slot.slotId ? -1 : a.slot.slotId > b.slot.slotId ? 1 : 0);

export interface RarestGap {
  group: string;
  /** Slots of this group in the scope. Fewer slots: rarer. */
  required: number;
  /** Slots of the group you hold. */
  owned: number;
  /** Copies you hold across the group's slots. */
  copies: number;
  /** The group's missing slots, in checklist order. */
  missing: SlotStatus[];
  missingCostCents: number;
  missingPricedCount: number;
  missingUnpricedCount: number;
}

/**
 * The groups that still have a gap, rarest first: fewest slots in the scope,
 * then fewest copies held, then name. "No rarity listed" goes last.
 */
export function rarestGaps(summary: Statuses): RarestGap[] {
  const groups = new Map<string, RarestGap>();
  for (const status of summary.statuses) {
    const key = gapGroupOf(status);
    let gap = groups.get(key);
    if (!gap) {
      gap = {
        group: key,
        required: 0,
        owned: 0,
        copies: 0,
        missing: [],
        missingCostCents: 0,
        missingPricedCount: 0,
        missingUnpricedCount: 0,
      };
      groups.set(key, gap);
    }
    gap.required++;
    gap.copies += status.copies;
    if (status.owned) {
      gap.owned++;
      continue;
    }
    gap.missing.push(status);
    if (status.slot.priceCents != null && status.slot.priceCents > 0) {
      gap.missingCostCents += status.slot.priceCents;
      gap.missingPricedCount++;
    } else {
      gap.missingUnpricedCount++;
    }
  }
  const unlisted = (g: RarestGap) => (g.group.startsWith('No rarity listed') ? 1 : 0);
  return [...groups.values()]
    .filter((g) => g.missing.length > 0)
    .map((g) => ({ ...g, missing: [...g.missing].sort(byNumberThenId) }))
    .sort(
      (a, b) =>
        unlisted(a) - unlisted(b) ||
        a.required - b.required ||
        a.copies - b.copies ||
        a.group.localeCompare(b.group)
    );
}

export interface CompletionValue {
  group: string;
  /** Missing slots in the group, priced or not. */
  missing: number;
  missingPricedCount: number;
  missingUnpricedCount: number;
  /** Cost of the priced missing slots. */
  costCents: number;
  /** Average cost of one priced missing slot, rounded to the cent. */
  centsPerSlot: number;
  /** Completion points the priced missing slots add, per $100 spent on them. */
  pointsPerHundredDollars: number;
}

/**
 * Where a dollar closes the most of the scope: each group's priced missing
 * slots, cheapest per slot first. Groups whose missing slots have no price
 * at all are not ranked (their cost is unknown) and are returned separately.
 */
export function completionPerDollar(summary: Pick<ScopeSummary, 'statuses' | 'required'>): {
  ranked: CompletionValue[];
  unpriced: { group: string; missing: number }[];
} {
  const ranked: CompletionValue[] = [];
  const unpriced: { group: string; missing: number }[] = [];
  for (const gap of rarestGaps(summary)) {
    if (gap.missingPricedCount === 0) {
      unpriced.push({ group: gap.group, missing: gap.missing.length });
      continue;
    }
    const points = summary.required > 0 ? (gap.missingPricedCount / summary.required) * 100 : 0;
    ranked.push({
      group: gap.group,
      missing: gap.missing.length,
      missingPricedCount: gap.missingPricedCount,
      missingUnpricedCount: gap.missingUnpricedCount,
      costCents: gap.missingCostCents,
      centsPerSlot: Math.round(gap.missingCostCents / gap.missingPricedCount),
      pointsPerHundredDollars:
        gap.missingCostCents > 0 ? (points * 10000) / gap.missingCostCents : 0,
    });
  }
  ranked.sort(
    (a, b) =>
      a.centsPerSlot - b.centsPerSlot ||
      b.missingPricedCount - a.missingPricedCount ||
      a.group.localeCompare(b.group)
  );
  unpriced.sort((a, b) => a.group.localeCompare(b.group));
  return { ranked, unpriced };
}

export interface BudgetPlan {
  budgetCents: number;
  /** The slots the budget buys, cheapest first (ties by number). */
  slots: SlotStatus[];
  spentCents: number;
  leftCents: number;
  ownedBefore: number;
  ownedAfter: number;
  required: number;
  /** Missing slots with no price: never bought by a plan, never counted as free. */
  unpricedMissing: number;
  /** Priced missing slots the budget does not reach. */
  priceyLeft: number;
}

/**
 * What a budget buys toward the scope at today's prices: the cheapest priced
 * missing slots, one copy each, until the next one would not fit.
 */
export function budgetPlan(
  summary: Pick<ScopeSummary, 'statuses' | 'required' | 'owned'>,
  budgetCents: number
): BudgetPlan {
  const budget = Math.max(0, Math.round(budgetCents));
  const missing = summary.statuses.filter((s) => !s.owned);
  const priced = missing
    .filter((s) => s.slot.priceCents != null && s.slot.priceCents > 0)
    .sort((a, b) => (a.slot.priceCents ?? 0) - (b.slot.priceCents ?? 0) || byNumberThenId(a, b));
  const slots: SlotStatus[] = [];
  let spent = 0;
  for (const status of priced) {
    const price = status.slot.priceCents ?? 0;
    if (spent + price > budget) break;
    spent += price;
    slots.push(status);
  }
  return {
    budgetCents: budget,
    slots,
    spentCents: spent,
    leftCents: budget - spent,
    ownedBefore: summary.owned,
    ownedAfter: summary.owned + slots.length,
    required: summary.required,
    unpricedMissing: missing.length - priced.length,
    priceyLeft: priced.length - slots.length,
  };
}

/** Whole-percent completion for a count, floored so 99.6% never reads as complete. */
export function completionPercent(owned: number, required: number): number {
  if (required <= 0) return 0;
  return Math.floor((owned / required) * 100);
}
