import type { PlannedPocket, PlanSubtotals } from './types';

/**
 * Every subtotal, recomputed from the pockets alone. The same rules as the
 * server's `summarize` (backend/src/planner/optimizer.ts), which recomputes
 * and compares them again on save and on reload.
 */
export function summarizePockets(
  pockets: readonly PlannedPocket[],
  budgetCents: number | null
): PlanSubtotals {
  const out: PlanSubtotals = {
    pockets: pockets.length,
    filled: 0,
    empty: 0,
    ownedCount: 0,
    plannedCount: 0,
    lockedCount: 0,
    purchaseCents: 0,
    purchaseUnknownCount: 0,
    ownedValueCents: 0,
    ownedUnknownCount: 0,
    lockedCents: 0,
    pageValueCents: 0,
    budgetCents,
    remainingCents: null,
  };
  for (const pocket of pockets) {
    if (pocket.locked) out.lockedCount += 1;
    if (pocket.kind === 'empty') continue;
    out.filled += 1;
    if (pocket.priceCents != null) out.pageValueCents += pocket.priceCents;
    if (pocket.kind === 'owned') {
      out.ownedCount += 1;
      if (pocket.priceCents == null) out.ownedUnknownCount += 1;
      else out.ownedValueCents += pocket.priceCents;
    } else {
      out.plannedCount += 1;
      if (pocket.costCents == null) out.purchaseUnknownCount += 1;
      else {
        out.purchaseCents += pocket.costCents;
        if (pocket.locked) out.lockedCents += pocket.costCents;
      }
    }
  }
  out.empty = pockets.length - out.filled;
  out.remainingCents = budgetCents == null ? null : budgetCents - out.purchaseCents;
  return out;
}

/** "$1,234.50"; the caller shows unknown amounts as words, never through this. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
}

/** "Dec 18, 2026" from a market day, read as a calendar date (no timezone shift). */
export function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return `${months[m - 1]} ${d}, ${y}`;
}
