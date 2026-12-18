import type { Database } from 'sqlite3';
import { z } from 'zod';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';
import { getCardQuotes, type QuoteClock } from '../pricing/quoteService';
import { summarize, verifySubtotals } from './optimizer';
import {
  PALETTE_COLOURS,
  PLANNER_SCHEMA_VERSION,
  constraintSchema,
  type PlanBasis,
  type PlanConstraints,
  type PlannedPocket,
  type PlanSubtotals,
} from './types';

/**
 * Saved plans. Saving recomputes every subtotal from the pockets and
 * re-resolves every price at the plan's own market day; a mismatch refuses
 * the save. Loading recomputes and re-resolves again and reports what held.
 */

const cents = z.number().int().min(0).max(100_000_000);
const pocketSchema = z.object({
  pocket: z.number().int().min(0).max(11),
  kind: z.enum(['owned', 'planned', 'empty']),
  locked: z.boolean(),
  cardId: z.string().max(160).nullable(),
  lotId: z.string().max(160).nullable(),
  name: z.string().max(200).nullable(),
  character: z.string().max(200).nullable(),
  setId: z.string().max(160).nullable(),
  setName: z.string().max(200).nullable(),
  number: z.string().max(60).nullable(),
  rarity: z.string().max(80).nullable(),
  image: z.string().max(20_000).nullable(),
  colours: z.array(z.enum(PALETTE_COLOURS)).max(6),
  priceCents: cents.nullable(),
  costCents: cents.nullable(),
  traceRef: z.string().max(200).nullable(),
  observedDay: z.string().max(40).nullable(),
  reason: z.string().max(400),
});
const subtotalSchema = z.object({
  pockets: z.number().int(),
  filled: z.number().int(),
  empty: z.number().int(),
  ownedCount: z.number().int(),
  plannedCount: z.number().int(),
  lockedCount: z.number().int(),
  purchaseCents: z.number().int(),
  purchaseUnknownCount: z.number().int(),
  ownedValueCents: z.number().int(),
  ownedUnknownCount: z.number().int(),
  lockedCents: z.number().int(),
  pageValueCents: z.number().int(),
  budgetCents: z.number().int().nullable(),
  remainingCents: z.number().int().nullable(),
});
const basisSchema = z.object({
  purpose: z.literal('market_mark'),
  label: z.string().max(120),
  cutoffDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  pricedAt: z.string().max(40),
  snapshotId: z.string().max(120).nullable(),
  policyVersion: z.string().max(60),
});

export const savePlanSchema = z.object({
  name: z.string().trim().min(1).max(120),
  prompt: z.string().max(2000).optional().default(''),
  plan: z.object({
    version: z.literal(PLANNER_SCHEMA_VERSION),
    constraints: constraintSchema,
    pockets: z.array(pocketSchema).min(1).max(12),
    subtotals: subtotalSchema,
    basis: basisSchema,
  }),
});
export type SavePlanInput = z.output<typeof savePlanSchema>;

export interface PriceCheck {
  pocket: number;
  cardId: string;
  planned: number | null;
  resolved: number | null;
  plannedTrace: string | null;
  resolvedTrace: string | null;
}

export interface PlanVerification {
  /** Every subtotal equals a fresh sum of the pockets. */
  subtotalsMatch: boolean;
  mismatches: Array<{
    field: keyof PlanSubtotals;
    stored: number | null;
    recomputed: number | null;
  }>;
  /** Every pocket's price re-resolves to the same cents and trace at the plan's day. */
  pricesHeld: boolean;
  priceMismatches: PriceCheck[];
  checkedPockets: number;
  /** The same planned prints priced today, for "what has changed since". */
  today: { day: string; purchaseCents: number; unknownCount: number } | null;
}

export interface SavedPlan {
  id: number;
  binderId: number | null;
  name: string;
  prompt: string;
  createdAt: string;
  constraints: PlanConstraints;
  pockets: PlannedPocket[];
  subtotals: PlanSubtotals;
  basis: PlanBasis;
}

export class PlanStoreError extends Error {
  constructor(
    public code: 'subtotals_mismatch' | 'price_changed' | 'invalid_plan',
    message: string,
    public detail: unknown
  ) {
    super(message);
  }
}

async function checkPrices(
  pockets: readonly PlannedPocket[],
  game: 'pokemon' | 'onepiece',
  cutoffDay: string,
  clock: QuoteClock
): Promise<PriceCheck[]> {
  const filled = pockets.filter((p) => p.kind !== 'empty' && p.cardId);
  const quotes = await getCardQuotes(
    filled.map((p) => ({ game, cardId: p.cardId as string, purpose: 'market_mark' as const })),
    clock,
    cutoffDay
  );
  const out: PriceCheck[] = [];
  filled.forEach((pocket, i) => {
    const quote = quotes[i]?.quote ?? null;
    const amount = quote && quote.status === 'resolved' ? quote.amount : null;
    const resolved =
      amount && amount.currency === 'USD' && amount.scale === 2 ? amount.minor : null;
    const resolvedTrace = quote?.traceRef ?? null;
    if (resolved !== pocket.priceCents || (pocket.traceRef ?? null) !== (resolvedTrace || null)) {
      out.push({
        pocket: pocket.pocket,
        cardId: pocket.cardId as string,
        planned: pocket.priceCents,
        resolved,
        plannedTrace: pocket.traceRef,
        resolvedTrace,
      });
    }
  });
  return out;
}

function structuralCheck(pockets: readonly PlannedPocket[], count: number): string | null {
  if (pockets.length !== count) return `A ${count}-pocket page needs ${count} pockets`;
  const seenCards = new Set<string>();
  const seenLots = new Set<string>();
  for (let i = 0; i < pockets.length; i += 1) {
    const p = pockets[i];
    if (p.pocket !== i) return 'Pockets are out of order';
    if (p.kind === 'empty') {
      if (p.cardId || p.costCents != null) return `Pocket ${i + 1} is empty but carries a card`;
      continue;
    }
    if (!p.cardId) return `Pocket ${i + 1} has no card`;
    if (p.kind === 'owned' && (!p.lotId || p.costCents !== 0))
      return `Pocket ${i + 1}: an owned copy costs nothing and names its lot`;
    if (p.kind === 'planned' && p.costCents !== p.priceCents)
      return `Pocket ${i + 1}: a planned print costs its price`;
    if (seenCards.has(p.cardId)) return `Pocket ${i + 1} repeats a card`;
    seenCards.add(p.cardId);
    if (p.lotId) {
      if (seenLots.has(p.lotId)) return `Pocket ${i + 1} reuses a copy`;
      seenLots.add(p.lotId);
    }
  }
  return null;
}

export async function savePlan(
  db: Database,
  userId: number,
  input: SavePlanInput,
  clock: QuoteClock,
  binderId: number | null = null
): Promise<{ plan: SavedPlan; verification: PlanVerification }> {
  const { plan } = input;
  const pockets = plan.pockets as PlannedPocket[];
  const problem = structuralCheck(pockets, plan.constraints.pockets);
  if (problem) throw new PlanStoreError('invalid_plan', problem, null);
  const mismatches = verifySubtotals(plan.subtotals, pockets);
  if (mismatches.length) {
    throw new PlanStoreError(
      'subtotals_mismatch',
      'The subtotals do not match the pockets',
      mismatches
    );
  }
  const priceMismatches = await checkPrices(
    pockets,
    plan.constraints.game,
    plan.basis.cutoffDay,
    clock
  );
  if (priceMismatches.length) {
    throw new PlanStoreError(
      'price_changed',
      'A price no longer resolves to the planned amount; plan again',
      priceMismatches
    );
  }
  const subtotals = summarize(pockets, plan.constraints.budgetCents);
  const createdAt = clock.now().toISOString();
  const { lastID } = await runDb(
    db,
    `INSERT INTO binder_plans (user_id, binder_id, name, game, prompt, schema_version, constraints_json,
       pockets_json, subtotals_json, basis_purpose, basis_label, priced_day, priced_at, snapshot_id,
       policy_version, budget_cents, purchase_cents, owned_value_cents, page_value_cents,
       unknown_price_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      binderId,
      input.name,
      plan.constraints.game,
      input.prompt,
      PLANNER_SCHEMA_VERSION,
      JSON.stringify(plan.constraints),
      JSON.stringify(pockets),
      JSON.stringify(subtotals),
      plan.basis.purpose,
      plan.basis.label,
      plan.basis.cutoffDay,
      plan.basis.pricedAt,
      plan.basis.snapshotId,
      plan.basis.policyVersion,
      plan.constraints.budgetCents,
      subtotals.purchaseCents,
      subtotals.ownedValueCents,
      subtotals.pageValueCents,
      subtotals.purchaseUnknownCount + subtotals.ownedUnknownCount,
      createdAt,
    ]
  );
  const loaded = await loadPlan(db, userId, lastID, clock);
  if (!loaded) throw new PlanStoreError('invalid_plan', 'The plan was not stored', null);
  return loaded;
}

interface PlanRow {
  id: number;
  binder_id: number | null;
  name: string;
  prompt: string | null;
  constraints_json: string;
  pockets_json: string;
  subtotals_json: string;
  basis_purpose: string;
  basis_label: string;
  priced_day: string;
  priced_at: string;
  snapshot_id: string | null;
  policy_version: string;
  created_at: string;
}

function fromRow(row: PlanRow): SavedPlan {
  return {
    id: row.id,
    binderId: row.binder_id,
    name: row.name,
    prompt: row.prompt ?? '',
    createdAt: row.created_at,
    constraints: constraintSchema.parse(JSON.parse(row.constraints_json)),
    pockets: JSON.parse(row.pockets_json) as PlannedPocket[],
    subtotals: JSON.parse(row.subtotals_json) as PlanSubtotals,
    basis: {
      purpose: 'market_mark',
      label: row.basis_label,
      cutoffDay: row.priced_day,
      pricedAt: row.priced_at,
      snapshotId: row.snapshot_id,
      policyVersion: row.policy_version,
    },
  };
}

export async function loadPlan(
  db: Database,
  userId: number,
  planId: number,
  clock: QuoteClock
): Promise<{ plan: SavedPlan; verification: PlanVerification } | null> {
  const row = await getDbRow<PlanRow>(
    db,
    'SELECT * FROM binder_plans WHERE id = ? AND user_id = ?',
    [planId, userId]
  );
  if (!row) return null;
  const plan = fromRow(row);
  const mismatches = verifySubtotals(plan.subtotals, plan.pockets);
  const priceMismatches = await checkPrices(
    plan.pockets,
    plan.constraints.game,
    plan.basis.cutoffDay,
    clock
  );
  const planned = plan.pockets.filter((p) => p.kind === 'planned' && p.cardId);
  const todayQuotes = await getCardQuotes(
    planned.map((p) => ({
      game: plan.constraints.game,
      cardId: p.cardId as string,
      purpose: 'market_mark' as const,
    })),
    clock
  );
  let purchaseCents = 0;
  let unknownCount = 0;
  let todayDay: string | null = null;
  todayQuotes.forEach((q) => {
    const quote = q?.quote ?? null;
    if (quote) todayDay = quote.cutoffDay;
    const amount = quote && quote.status === 'resolved' ? quote.amount : null;
    if (amount && amount.currency === 'USD' && amount.scale === 2) purchaseCents += amount.minor;
    else unknownCount += 1;
  });
  return {
    plan,
    verification: {
      subtotalsMatch: mismatches.length === 0,
      mismatches,
      pricesHeld: priceMismatches.length === 0,
      priceMismatches,
      checkedPockets: plan.pockets.filter((p) => p.kind !== 'empty').length,
      today: todayDay ? { day: todayDay, purchaseCents, unknownCount } : null,
    },
  };
}

export async function listPlans(db: Database, userId: number): Promise<SavedPlan[]> {
  const rows = await allDbRows<PlanRow>(
    db,
    'SELECT * FROM binder_plans WHERE user_id = ? ORDER BY id DESC LIMIT 50',
    [userId]
  );
  return rows.map(fromRow);
}

export async function linkPlanToBinder(
  db: Database,
  userId: number,
  planId: number,
  binderId: number
) {
  await runDb(db, 'UPDATE binder_plans SET binder_id = ? WHERE id = ? AND user_id = ?', [
    binderId,
    planId,
    userId,
  ]);
}
