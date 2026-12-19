import {
  arrange,
  boundedSelect,
  buildPool,
  explain,
  fitScore,
  formatCents,
  greedySelect,
  objectiveOf,
  summarize,
  symmetryOf,
  type PlanOption,
  type SelectContext,
} from './optimizer';
import {
  PLANNER_SCHEMA_VERSION,
  type Candidate,
  type PlanBasis,
  type PlanConstraints,
  type PlannedPocket,
  type PlanResult,
  type Relaxation,
} from './types';

/** Pure: one page from priced candidates. The service does the reading. */

export interface PlanPageInput {
  constraints: PlanConstraints;
  candidates: Candidate[];
  /** Catalog rows for locked cards, whatever the filters say. */
  pinned: Candidate[];
  basis: PlanBasis;
  mode?: 'best' | 'cheaper';
  /** Card ids to steer away from (reroll); used only while the page can still fill without them. */
  avoid?: string[];
  /** Pockets the prompt asked to lock once a card is chosen for them. */
  openLocks?: number[];
  filterRelaxations?: Relaxation[];
  maxNodes?: number;
}

const BOUNDED_POOL = 160;

function emptyPocket(pocket: number, locked: boolean, reason: string): PlannedPocket {
  return {
    pocket,
    kind: 'empty',
    locked,
    cardId: null,
    lotId: null,
    name: null,
    character: null,
    setId: null,
    setName: null,
    number: null,
    rarity: null,
    image: null,
    colours: [],
    priceCents: null,
    costCents: null,
    traceRef: null,
    observedDay: null,
    reason,
  };
}

function filledPocket(
  pocket: number,
  candidate: Candidate,
  owned: boolean,
  lotId: string | null,
  locked: boolean,
  reason: string
): PlannedPocket {
  return {
    pocket,
    kind: owned ? 'owned' : 'planned',
    locked,
    cardId: candidate.cardId,
    lotId: owned ? lotId : null,
    name: candidate.name,
    character: candidate.character,
    setId: candidate.setId,
    setName: candidate.setName,
    number: candidate.number,
    rarity: candidate.rarity,
    image: candidate.image,
    colours: candidate.colours,
    priceCents: candidate.priceCents,
    costCents: owned ? 0 : candidate.priceCents,
    traceRef: candidate.quote?.traceRef || null,
    observedDay: candidate.quote?.observedDay ?? null,
    reason,
  };
}

function reasonFor(option: PlanOption, constraints: PlanConstraints): string {
  const parts: string[] = [];
  if (option.owned) parts.push('Your copy, no purchase');
  else if (option.cost == null) parts.push('No price on file, outside the budget');
  if (constraints.palette.length && option.candidate.colours.length) {
    parts.push(`${option.candidate.colours.join(' and ')} palette`);
  }
  if (option.candidate.rarity) parts.push(option.candidate.rarity);
  return parts.join(' · ');
}

export function planPage(input: PlanPageInput): PlanResult {
  const { constraints, basis } = input;
  const mode = input.mode ?? 'best';
  const pockets: Array<PlannedPocket | null> = Array.from(
    { length: constraints.pockets },
    () => null
  );
  const pinnedById = new Map(input.pinned.map((c) => [c.cardId, c]));
  const usedLots = new Map<string, number>();
  const takenCharacters = new Set<string>();
  const pinnedCardIds = new Set<string>();
  let lockedCost = 0;

  for (const pin of [...constraints.pins].sort((a, b) => a.pocket - b.pocket)) {
    const candidate = pinnedById.get(pin.cardId);
    pinnedCardIds.add(pin.cardId);
    if (!candidate) {
      pockets[pin.pocket] = emptyPocket(pin.pocket, true, 'The locked card is not in the catalog');
      continue;
    }
    takenCharacters.add(candidate.character.toLowerCase());
    const copy = pin.lotId ? candidate.owned.find((c) => c.lotId === pin.lotId) : undefined;
    const used = copy ? (usedLots.get(copy.lotId) ?? 0) : 0;
    const owned = !!copy && copy.available - used > 0 && constraints.ownership !== 'ignore';
    if (owned && copy) usedLots.set(copy.lotId, used + 1);
    if (!owned && candidate.priceCents != null) lockedCost += candidate.priceCents;
    pockets[pin.pocket] = filledPocket(
      pin.pocket,
      candidate,
      owned,
      copy?.lotId ?? null,
      true,
      owned
        ? 'Locked · your copy'
        : candidate.priceCents == null
          ? 'Locked · no price on file'
          : 'Locked'
    );
  }

  // Copies used by locked pockets are no longer free for the rest of the page.
  const candidates = input.candidates.map((c) =>
    c.owned.some((copy) => usedLots.has(copy.lotId))
      ? {
          ...c,
          owned: c.owned.map((copy) => ({
            ...copy,
            available: copy.available - (usedLots.get(copy.lotId) ?? 0),
          })),
        }
      : c
  );

  const openPockets = pockets.map((p, i) => (p ? -1 : i)).filter((i) => i >= 0);
  const budgetLeft = constraints.budgetCents == null ? null : constraints.budgetCents - lockedCost;
  const costScale = budgetLeft != null && budgetLeft > 0 ? budgetLeft : 5000;
  const pool = buildPool(candidates, constraints, {
    // With a budget, spend it on better-fitting cards; without one, lean cheaper.
    costWeight: mode === 'cheaper' ? 4 : budgetLeft != null ? 0.3 : 0.6,
    costScale,
    pinnedCardIds,
  });
  const ctx: SelectContext = {
    slots: openPockets.length,
    budget: budgetLeft == null ? null : Math.max(0, budgetLeft),
    distinctCharacters: constraints.duplicates === 'distinct_characters',
    takenCharacters,
  };

  let options = pool.options;
  if (input.avoid?.length) {
    // Steer away from each avoided card in turn, keeping only the ones the
    // page can do without (a reroll never leaves a pocket open to be different).
    const fullFill = greedySelect(options, ctx).options.length;
    let kept = new Set<string>();
    for (const cardId of input.avoid) {
      const trial = new Set([...kept, cardId]);
      const steered = options.filter((o) => !trial.has(o.candidate.cardId));
      if (greedySelect(steered, ctx).options.length >= fullFill) kept = trial;
    }
    options = options.filter((o) => !kept.has(o.candidate.cardId));
  }

  const greedy = greedySelect(options, ctx);
  const bounded = boundedSelect(options.slice(0, BOUNDED_POOL), ctx, input.maxNodes ?? 150_000);
  const useBounded = bounded.objective >= greedy.objective;
  const chosen = useBounded ? bounded : greedy;

  const placed = arrange(chosen.options, openPockets, constraints);
  const lockSet = new Set(input.openLocks ?? []);
  for (const { option, pocket } of placed) {
    pockets[pocket] = filledPocket(
      pocket,
      option.candidate,
      option.owned,
      option.lotId,
      lockSet.has(pocket),
      reasonFor(option, constraints)
    );
  }
  const emptyPockets: number[] = [];
  const filled = pockets.map((p, i) => {
    if (p) return p;
    emptyPockets.push(i);
    return emptyPocket(i, false, 'Open: nothing else fits the rules');
  });

  const subtotals = summarize(filled, constraints.budgetCents);
  const explanation = explain({
    constraints,
    pool: { ...pool, options },
    ctx,
    openPockets,
    emptyPockets,
    lockedCost,
    filterRelaxations: input.filterRelaxations ?? [],
  });
  if (!explanation.feasible) {
    for (const i of emptyPockets) filled[i] = { ...filled[i], reason: explanation.message };
  }
  const symmetry = symmetryOf(filled, constraints.pockets);
  return {
    version: PLANNER_SCHEMA_VERSION,
    constraints,
    pockets: filled,
    subtotals,
    basis,
    explanation,
    score: {
      algorithm: useBounded ? 'bounded' : 'greedy',
      objective: chosen.objective,
      greedyObjective: greedy.objective,
      nodes: bounded.nodes,
      complete: bounded.complete,
      symmetryPairs: symmetry.pairs,
      symmetryMatched: symmetry.matched,
      distinctCharacters: new Set(
        filled.filter((p) => p.character).map((p) => (p.character as string).toLowerCase())
      ).size,
    },
    excluded: pool.excluded.slice(0, 24),
    candidatesConsidered: input.candidates.length,
  };
}

/** Card ids a reroll should steer away from: the unlocked planned picks. */
export function rerollAvoid(plan: PlanResult): string[] {
  return plan.pockets
    .filter((p) => p.kind === 'planned' && !p.locked && p.cardId)
    .map((p) => p.cardId as string);
}

export function describeSavings(base: PlanResult, cheaper: PlanResult): string {
  const saved = base.subtotals.purchaseCents - cheaper.subtotals.purchaseCents;
  if (saved <= 0) return 'This page is already the cheapest way to fill it under these rules.';
  return `Saves ${formatCents(saved)}: ${formatCents(cheaper.subtotals.purchaseCents)} to buy instead of ${formatCents(base.subtotals.purchaseCents)}.`;
}

export { fitScore, objectiveOf };
