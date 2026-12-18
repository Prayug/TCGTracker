import type { Database } from 'sqlite3';
import { z } from 'zod';
import type { QuoteClock } from '../pricing/quoteService';
import {
  loadCardsById,
  loadCatalogRows,
  loadOwnedCopies,
  loadVocabulary,
  priceCandidates,
} from '../planner/catalog';
import { centrePocket, parseCents, parsePrompt } from '../planner/parser';
import { describeSavings, planPage } from '../planner/plan';
import {
  constraintSchema,
  type Interpretation,
  type PlanConstraints,
  type PlanResult,
  type Relaxation,
} from '../planner/types';

/**
 * The binder planner: constrained selection on real catalog ids. A prompt is
 * read deterministically into validated constraints (shown and editable);
 * candidates come from the local catalog, prices from the shared quote
 * resolver and ownership from the vault's lots. No model and no provider is
 * called.
 */

const idString = z.string().trim().min(1).max(160);

export const planRequestSchema = z.object({
  prompt: z.string().max(2000).optional(),
  /** Edited constraints; when given they win over the prompt. */
  constraints: z.unknown().optional(),
  game: z.enum(['pokemon', 'onepiece']).optional(),
  openLocks: z.array(z.number().int().min(0).max(11)).max(12).optional(),
  avoid: z.array(idString).max(60).optional(),
  mode: z.enum(['best', 'cheaper']).optional(),
  alternates: z.number().int().min(0).max(2).optional(),
  /** Guest vault lots (signed-in owners are read from the server vault instead). */
  owned: z
    .array(
      z.object({ lotId: idString, cardId: idString, quantity: z.number().int().min(1).max(9999) })
    )
    .max(2000)
    .optional(),
  /** Older clients sent a dollar budget. */
  budgetDollars: z.number().positive().max(1_000_000).optional(),
});
export type PlanRequest = z.output<typeof planRequestSchema>;

export class PlannerInputError extends Error {
  constructor(
    message: string,
    public issues: Array<{ path: string; message: string }>
  ) {
    super(message);
  }
}

export interface PlanResponse {
  interpretation: Interpretation | null;
  plan: PlanResult;
  alternates: PlanResult[];
  comparison: { basePurchaseCents: number; savingsCents: number; message: string } | null;
}

export async function interpretPrompt(
  db: Database,
  prompt: string,
  hints: { game?: 'pokemon' | 'onepiece'; pockets?: number },
  clock: QuoteClock
): Promise<Interpretation> {
  const vocabulary = await loadVocabulary(db, clock);
  return parsePrompt(prompt, vocabulary, hints);
}

function resolveConstraints(
  request: PlanRequest,
  interpretation: Interpretation | null
): PlanConstraints {
  let constraints: PlanConstraints;
  if (request.constraints !== undefined) {
    const parsed = constraintSchema.safeParse(request.constraints);
    if (!parsed.success) {
      throw new PlannerInputError(
        'The constraints are not valid',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      );
    }
    constraints = parsed.data;
  } else if (interpretation) {
    constraints = interpretation.constraints;
  } else {
    constraints = constraintSchema.parse({ game: request.game ?? 'pokemon' });
  }
  if (request.budgetDollars != null && constraints.budgetCents == null) {
    const cents = parseCents(String(request.budgetDollars));
    if (cents != null) constraints = { ...constraints, budgetCents: cents };
  }
  return constraints;
}

async function filterRelaxations(
  db: Database,
  constraints: PlanConstraints,
  need: number
): Promise<Relaxation[]> {
  const out: Relaxation[] = [];
  const tries: Array<[Partial<PlanConstraints>, string]> = [];
  if (constraints.palette.length) tries.push([{ palette: [] }, 'Drop the palette']);
  if (constraints.types.length) tries.push([{ types: [] }, 'Allow every type']);
  if (constraints.crews.length) tries.push([{ crews: [] }, 'Allow every crew']);
  if (constraints.sets.length) tries.push([{ sets: [] }, 'Allow every set']);
  if (constraints.language) tries.push([{ language: null }, 'Allow both languages']);
  if (constraints.ownership === 'owned_only')
    tries.push([{ ownership: 'owned_first' }, 'Allow buying cards']);
  for (const [patch, label] of tries) {
    const rows = await loadCatalogRows(db, { ...constraints, ...patch }, []);
    if (rows.length >= need) {
      out.push({
        kind: 'filter',
        label: `${label} (${rows.length} catalog cards would qualify)`,
        patch,
      });
    }
  }
  return out;
}

export async function planBinderPage(
  db: Database,
  userId: number | null,
  request: PlanRequest,
  clock: QuoteClock
): Promise<PlanResponse> {
  const interpretation =
    request.constraints === undefined && request.prompt
      ? await interpretPrompt(db, request.prompt, { game: request.game }, clock)
      : null;
  const constraints = resolveConstraints(request, interpretation);
  const openLocks = (request.openLocks ?? interpretation?.openLocks ?? []).filter(
    (p) => p < constraints.pockets && !constraints.pins.some((pin) => pin.pocket === p)
  );

  const owned = await loadOwnedCopies(
    db,
    userId,
    constraints.game,
    userId ? undefined : request.owned
  );
  const ownedIds = Array.from(owned.keys());
  const pinIds = constraints.pins.map((p) => p.cardId);
  const [rows, pinnedRows] = await Promise.all([
    loadCatalogRows(db, constraints, ownedIds),
    loadCardsById(db, constraints.game, pinIds),
  ]);
  const pinSet = new Set(pinIds);
  const all = [...rows.filter((r) => !pinSet.has(r.cardId)), ...pinnedRows];
  const { candidates: priced, basis } = await priceCandidates(all, owned, clock);
  const candidates = priced.filter((c) => !pinSet.has(c.cardId));
  const pinned = priced.filter((c) => pinSet.has(c.cardId));

  const base = { constraints, candidates, pinned, basis, openLocks, avoid: request.avoid };
  let best = planPage({ ...base, mode: 'best' });
  if (!best.explanation.feasible && best.explanation.binding === 'pool') {
    const relax = await filterRelaxations(
      db,
      constraints,
      best.explanation.emptyPockets.length + best.subtotals.filled
    );
    if (relax.length) best = planPage({ ...base, mode: 'best', filterRelaxations: relax });
  }

  let plan = best;
  let comparison: PlanResponse['comparison'] = null;
  if (request.mode === 'cheaper') {
    plan = planPage({ ...base, mode: 'cheaper', filterRelaxations: [] });
    const saved = best.subtotals.purchaseCents - plan.subtotals.purchaseCents;
    if (plan.subtotals.filled < best.subtotals.filled || saved <= 0) plan = best;
    comparison = {
      basePurchaseCents: best.subtotals.purchaseCents,
      savingsCents: Math.max(0, best.subtotals.purchaseCents - plan.subtotals.purchaseCents),
      message: describeSavings(best, plan),
    };
  }

  // Alternates: the same rules without one of the plan's purchases, the
  // priciest first, so each alternate swaps a card that matters.
  const alternates: PlanResult[] = [];
  const seen = new Set([signature(plan)]);
  const byPrice = plan.pockets
    .filter((p) => p.kind === 'planned' && !p.locked && p.cardId)
    .sort(
      (a, b) =>
        (b.priceCents ?? 0) - (a.priceCents ?? 0) ||
        ((a.cardId as string) < (b.cardId as string) ? -1 : 1)
    )
    .map((p) => p.cardId as string);
  for (const cardId of byPrice) {
    if (alternates.length >= (request.alternates ?? 0)) break;
    const alt = planPage({ ...base, mode: 'best', avoid: [...(request.avoid ?? []), cardId] });
    const sig = signature(alt);
    if (seen.has(sig) || alt.subtotals.filled < plan.subtotals.filled) continue;
    seen.add(sig);
    alternates.push(alt);
  }

  return { interpretation, plan, alternates, comparison };
}

function signature(plan: PlanResult): string {
  return plan.pockets.map((p) => `${p.cardId ?? '-'}:${p.lotId ?? ''}`).join('|');
}

export { centrePocket };
