/**
 * Splitting one bundle price across the cards bought with it.
 *
 * Every cent of the bundle lands on exactly one copy. A card with no weight is
 * never given a silent zero or a silent equal share: the allocation is refused
 * until the collector chooses for it.
 */

import { allocate, formatCents, type Cents } from '../cost';
import { assertQuantity, assertShowCents } from './types';

/**
 * The collector's choice for one line.
 * - `manual`: this line cost exactly this much in total. 0 is a real answer (thrown in free).
 * - `own-weight`: weigh it by this per-copy value, their own estimate.
 * - `equal-share`: give each copy an even share of the bundle.
 */
export type AllocationChoice =
  | { kind: 'manual'; totalCents: Cents }
  | { kind: 'own-weight'; unitCents: Cents }
  | { kind: 'equal-share' };

export interface AllocationLine {
  itemId: string;
  quantity: number;
  /** Defensible weight for one copy: its reference value. `null`: there is none. */
  weightUnitCents: Cents | null;
  choice?: AllocationChoice | null;
}

export type AllocationBasis = 'reference-weight' | 'own-weight' | 'manual' | 'equal-share';

/** Copies of one line that cost the same. A line splits in two when its total does not divide evenly. */
export interface AllocatedLot {
  quantity: number;
  unitCents: Cents;
}

export interface AllocatedLine {
  itemId: string;
  quantity: number;
  totalCents: Cents;
  basis: AllocationBasis;
  /** Weight the share was computed from, for the whole line. `null` for manual and equal shares. */
  weightCents: Cents | null;
  /** Per-copy costs that sum to `totalCents` exactly. */
  lots: AllocatedLot[];
}

export type BundleAllocation =
  | {
      status: 'ok';
      totalCents: Cents;
      lines: AllocatedLine[];
      /** Cents set by manual choices and equal shares before the weights were applied. */
      fixedCents: Cents;
      /** Cents spread by weight. */
      weightedCents: Cents;
    }
  | {
      /** Some lines have no weight and no choice. Nothing was allocated. */
      status: 'needs-choice';
      missingItemIds: string[];
      message: string;
    }
  | {
      status: 'invalid';
      reason:
        | 'no-lines'
        | 'fixed-exceeds-total'
        | 'fixed-short-of-total'
        | 'no-weight-for-remainder'
        | 'duplicate-item';
      /** How far the fixed amounts are from the bundle price, when that is the problem. */
      differenceCents: Cents | null;
      message: string;
    };

/**
 * `quantity` copies sharing `totalCents`: the first `total % quantity` copies
 * carry one extra cent, so the per-copy costs sum to the total exactly.
 */
export function splitAcrossCopies(totalCents: Cents, quantity: number): AllocatedLot[] {
  assertShowCents(totalCents, 'line total');
  assertQuantity(quantity, 'quantity');
  const base = Math.floor(totalCents / quantity);
  const extra = totalCents - base * quantity;
  if (extra === 0) return [{ quantity, unitCents: base }];
  return [
    { quantity: extra, unitCents: base + 1 },
    { quantity: quantity - extra, unitCents: base },
  ];
}

/**
 * Allocate a bundle price in integer cents.
 *
 * Manual amounts and equal shares come off the top. What is left is spread
 * over the remaining lines in proportion to weight x quantity by the largest
 * remainder method: each line gets its floor share and the leftover cents go
 * one each to the largest fractional remainders, earliest line first on ties.
 */
export function allocateBundle(
  totalCents: Cents,
  lines: readonly AllocationLine[]
): BundleAllocation {
  assertShowCents(totalCents, 'bundle price');
  if (lines.length === 0) {
    return {
      status: 'invalid',
      reason: 'no-lines',
      differenceCents: null,
      message: 'There are no cards to allocate the bundle price to.',
    };
  }
  const seen = new Set<string>();
  for (const line of lines) {
    assertQuantity(line.quantity, `quantity of ${line.itemId}`);
    if (line.weightUnitCents != null) assertShowCents(line.weightUnitCents, 'weight');
    if (line.choice?.kind === 'manual') assertShowCents(line.choice.totalCents, 'manual amount');
    if (line.choice?.kind === 'own-weight') assertShowCents(line.choice.unitCents, 'own weight');
    if (seen.has(line.itemId)) {
      return {
        status: 'invalid',
        reason: 'duplicate-item',
        differenceCents: null,
        message: `${line.itemId} appears twice in this bundle.`,
      };
    }
    seen.add(line.itemId);
  }

  const missingItemIds = lines
    .filter((line) => line.weightUnitCents == null && line.choice == null)
    .map((line) => line.itemId);
  if (missingItemIds.length > 0) {
    return {
      status: 'needs-choice',
      missingItemIds,
      message:
        missingItemIds.length === 1
          ? 'One card has no price to weigh it by. Choose what it cost, or how to share the bundle with it.'
          : `${missingItemIds.length} cards have no price to weigh them by. Choose what each cost, or how to share the bundle with them.`,
    };
  }

  const totalCopies = lines.reduce((sum, line) => sum + line.quantity, 0);
  // Equal shares are an even split of the whole bundle over every copy.
  const perCopy = allocate(
    totalCents,
    lines.map((line) => line.quantity)
  );
  const fixed = lines.map((line, index): Cents | null => {
    if (line.choice?.kind === 'manual') return line.choice.totalCents;
    if (line.choice?.kind === 'equal-share') return totalCopies === 0 ? 0 : perCopy[index];
    return null;
  });
  const fixedCents = fixed.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (fixedCents > totalCents) {
    return {
      status: 'invalid',
      reason: 'fixed-exceeds-total',
      differenceCents: fixedCents - totalCents,
      message: `The amounts you set add up to ${formatCents(fixedCents - totalCents)} more than the bundle price.`,
    };
  }

  const weightedCents = totalCents - fixedCents;
  const weightedIndexes = lines.map((_, index) => index).filter((index) => fixed[index] === null);
  const weights = weightedIndexes.map((index) => {
    const line = lines[index];
    const unit =
      line.choice?.kind === 'own-weight' ? line.choice.unitCents : (line.weightUnitCents as Cents);
    return unit * line.quantity;
  });

  if (weightedIndexes.length === 0 && weightedCents > 0) {
    return {
      status: 'invalid',
      reason: 'fixed-short-of-total',
      differenceCents: weightedCents,
      message: `The amounts you set leave ${formatCents(weightedCents)} of the bundle price on no card.`,
    };
  }
  if (weightedCents > 0 && weights.every((weight) => weight === 0)) {
    return {
      status: 'invalid',
      reason: 'no-weight-for-remainder',
      differenceCents: weightedCents,
      message: `${formatCents(weightedCents)} is left to share and every remaining card has a weight of zero. Set an amount for one of them.`,
    };
  }

  const shares = weightedIndexes.length > 0 ? allocate(weightedCents, weights) : [];
  const out: AllocatedLine[] = lines.map((line, index) => {
    const at = weightedIndexes.indexOf(index);
    const total = at === -1 ? (fixed[index] as Cents) : shares[at];
    const basis: AllocationBasis =
      line.choice?.kind === 'manual'
        ? 'manual'
        : line.choice?.kind === 'equal-share'
          ? 'equal-share'
          : line.choice?.kind === 'own-weight'
            ? 'own-weight'
            : 'reference-weight';
    return {
      itemId: line.itemId,
      quantity: line.quantity,
      totalCents: total,
      basis,
      weightCents: at === -1 ? null : weights[at],
      lots: splitAcrossCopies(total, line.quantity),
    };
  });
  return { status: 'ok', totalCents, lines: out, fixedCents, weightedCents };
}

/** Budget after spending. Overspending is reported, never clamped away. */
export function budgetAfter(
  budgetCents: Cents,
  spentCents: Cents
): { budgetCents: Cents; spentCents: Cents; leftCents: Cents; overCents: Cents } {
  assertShowCents(budgetCents, 'budget');
  assertShowCents(spentCents, 'spent');
  return {
    budgetCents,
    spentCents,
    leftCents: Math.max(0, budgetCents - spentCents),
    overCents: Math.max(0, spentCents - budgetCents),
  };
}
