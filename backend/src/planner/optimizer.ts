import type {
  Candidate,
  Exclusion,
  PaletteColour,
  PlanConstraints,
  PlanExplanation,
  PlannedPocket,
  PlanScore,
  PlanSubtotals,
  Relaxation,
} from './types';

/**
 * Pure constrained selection for one binder page. Nothing here reads a clock,
 * a random source or the database: the same candidates and constraints give
 * the same page, byte for byte.
 *
 * Hard rules (never traded for score): pins, bans, the budget in integer
 * cents, the per-card cap, the duplicate rule, owned copies used at most
 * once, and the missing-price policy. Soft goals form the objective: theme
 * and palette fit, art treatment, character match, owned copies first,
 * character diversity and incremental cost.
 */

/** A way to fill a pocket: an owned copy (no purchase) or a purchase. */
export interface PlanOption {
  candidate: Candidate;
  owned: boolean;
  lotId: string | null;
  /** Incremental cost in cents; 0 for an owned copy; `null` when the price is unknown. */
  cost: number | null;
  /** Theme fit in [0, 1], before ownership and cost. */
  fit: number;
  value: number;
}

export interface SelectContext {
  slots: number;
  /** Cents left for purchases after locked pockets; `null` when there is no budget. */
  budget: number | null;
  distinctCharacters: boolean;
  /** Characters already on the page through locked pockets. */
  takenCharacters: Set<string>;
}

export interface Selection {
  options: PlanOption[];
  objective: number;
  nodes: number;
  complete: boolean;
}

const W_FILL = 100;
const W_DIVERSITY = 0.35;
const W_OWNED = 1.5;
const W_UNKNOWN_PENALTY = 0.75;

const PALETTE_SECONDARY = 0.8;

export function paletteFit(colours: readonly PaletteColour[], palette: readonly PaletteColour[]) {
  if (palette.length === 0) return 1;
  let best = 0;
  for (const colour of colours) {
    const at = palette.indexOf(colour);
    if (at === 0) return 1;
    if (at > 0) best = Math.max(best, PALETTE_SECONDARY);
  }
  return best;
}

const lower = (s: string) => s.toLowerCase();

export function characterMatches(candidate: Candidate, characters: readonly string[]): boolean {
  if (characters.length === 0) return true;
  const own = lower(candidate.character);
  const name = lower(candidate.name);
  return characters.some((c) => own === lower(c) || name.includes(lower(c)));
}

export function rarityDesirability(rarity: string | null): number {
  if (!rarity) return 0.3;
  const r = lower(rarity);
  if (/special illustration|special art|hyper|secret|sec\b|^sec$|rainbow/.test(r)) return 1;
  if (/illustration|alt|parallel|^sr$/.test(r)) return 0.9;
  if (/vmax|vstar|ultra|double rare|^l$/.test(r)) return 0.75;
  if (/holo|^r$/.test(r)) return 0.5;
  if (r === 'rare') return 0.4;
  if (/uncommon|^uc$/.test(r)) return 0.2;
  return 0.1;
}

/** Theme fit in [0, 1]. Components the person did not ask for are constant. */
export function fitScore(candidate: Candidate, constraints: PlanConstraints): number {
  const palette = paletteFit(candidate.colours, constraints.palette);
  const character = constraints.characters.length
    ? characterMatches(candidate, constraints.characters)
      ? 1
      : 0
    : 1;
  const treatment = constraints.treatments.length
    ? candidate.treatments.some((t) => constraints.treatments.includes(t))
      ? 1
      : 0
    : 1;
  const rarity = rarityDesirability(candidate.rarity);
  return 0.45 * palette + 0.2 * character + 0.15 * treatment + 0.2 * rarity;
}

export interface PoolResult {
  options: PlanOption[];
  excluded: Exclusion[];
  /** Options refused only because their price is unknown. */
  unknownOnly: PlanOption[];
  /** Options refused only because of the per-card cap. */
  overCap: PlanOption[];
}

/** Turns candidates into fill options under the hard filters. */
export function buildPool(
  candidates: readonly Candidate[],
  constraints: PlanConstraints,
  opts: { costWeight: number; costScale: number; pinnedCardIds: Set<string> }
): PoolResult {
  const bans = new Set(constraints.bans.map(lower));
  const excluded: Exclusion[] = [];
  const options: PlanOption[] = [];
  const unknownOnly: PlanOption[] = [];
  const overCap: PlanOption[] = [];
  const seen = new Set<string>();
  const sorted = [...candidates].sort((a, b) =>
    a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0
  );
  for (const candidate of sorted) {
    if (seen.has(candidate.cardId)) continue;
    seen.add(candidate.cardId);
    if (opts.pinnedCardIds.has(candidate.cardId)) continue;
    if (
      bans.has(lower(candidate.cardId)) ||
      bans.has(lower(candidate.character)) ||
      bans.has(lower(candidate.name))
    ) {
      excluded.push({ cardId: candidate.cardId, name: candidate.name, reason: 'Banned' });
      continue;
    }
    if (paletteFit(candidate.colours, constraints.palette) === 0) continue;
    if (
      constraints.crews.length &&
      candidate.game === 'onepiece' &&
      !(candidate.crews ?? []).some((crew) => constraints.crews.includes(crew))
    )
      continue;
    const ownedCopy =
      constraints.ownership === 'ignore'
        ? null
        : (candidate.owned.find((copy) => copy.available > 0) ?? null);
    if (constraints.ownership === 'owned_only' && !ownedCopy) continue;
    const fit = fitScore(candidate, constraints);
    if (ownedCopy) {
      options.push({
        candidate,
        owned: true,
        lotId: ownedCopy.lotId,
        cost: 0,
        fit,
        value: fit + (constraints.ownership === 'owned_first' ? W_OWNED : 0),
      });
      continue;
    }
    const cost = candidate.priceCents;
    const option: PlanOption = {
      candidate,
      owned: false,
      lotId: null,
      cost,
      fit,
      value:
        cost == null
          ? fit - W_UNKNOWN_PENALTY
          : fit - (opts.costWeight * cost) / Math.max(1, opts.costScale),
    };
    if (cost == null && constraints.missingPrice === 'exclude') {
      excluded.push({ cardId: candidate.cardId, name: candidate.name, reason: 'No price on file' });
      unknownOnly.push(option);
      continue;
    }
    if (cost != null && constraints.maxCardCents != null && cost > constraints.maxCardCents) {
      excluded.push({
        cardId: candidate.cardId,
        name: candidate.name,
        reason: `Over the ${formatCents(constraints.maxCardCents)} card limit`,
      });
      overCap.push(option);
      continue;
    }
    options.push(option);
  }
  return { options: sortOptions(options), excluded, unknownOnly, overCap };
}

export function sortOptions(options: PlanOption[]): PlanOption[] {
  return [...options].sort((a, b) =>
    b.value !== a.value
      ? b.value - a.value
      : a.candidate.cardId < b.candidate.cardId
        ? -1
        : a.candidate.cardId > b.candidate.cardId
          ? 1
          : 0
  );
}

/** Set objective: fills first, then theme value, then distinct characters. */
export function objectiveOf(options: readonly PlanOption[], ctx: SelectContext): number {
  const characters = new Set<string>();
  let total = 0;
  for (const option of options) {
    total += W_FILL + option.value;
    characters.add(lower(option.candidate.character));
  }
  let fresh = 0;
  characters.forEach((c) => {
    if (!ctx.takenCharacters.has(c)) fresh += 1;
  });
  return round6(total + W_DIVERSITY * fresh);
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function fits(
  option: PlanOption,
  spent: number,
  characters: Set<string>,
  ctx: SelectContext
): boolean {
  if (ctx.distinctCharacters) {
    const c = lower(option.candidate.character);
    if (characters.has(c) || ctx.takenCharacters.has(c)) return false;
  }
  if (ctx.budget != null && option.cost != null && spent + option.cost > ctx.budget) return false;
  return true;
}

/** Deterministic baseline: best value first, skip what breaks a rule. */
export function greedySelect(pool: readonly PlanOption[], ctx: SelectContext): Selection {
  const chosen: PlanOption[] = [];
  const characters = new Set<string>();
  let spent = 0;
  for (const option of pool) {
    if (chosen.length >= ctx.slots) break;
    if (!fits(option, spent, characters, ctx)) continue;
    chosen.push(option);
    characters.add(lower(option.candidate.character));
    spent += option.cost ?? 0;
  }
  return {
    options: chosen,
    objective: objectiveOf(chosen, ctx),
    nodes: chosen.length,
    complete: true,
  };
}

/**
 * Bounded branch and bound over the value-sorted pool, seeded with the greedy
 * answer so it is never worse. `complete` is false when the node budget ran
 * out before the search proved its answer optimal.
 */
export function boundedSelect(
  pool: readonly PlanOption[],
  ctx: SelectContext,
  maxNodes = 200_000
): Selection {
  const greedy = greedySelect(pool, ctx);
  let best = greedy.options;
  let bestObjective = greedy.objective;
  let nodes = 0;
  let complete = true;
  const optimistic = pool.map((o) => W_FILL + o.value + W_DIVERSITY);

  const chosen: PlanOption[] = [];
  const characters: string[] = [];
  const visit = (index: number, spent: number): void => {
    if (!complete) return;
    nodes += 1;
    if (nodes > maxNodes) {
      complete = false;
      return;
    }
    const current = objectiveOf(chosen, ctx);
    if (
      current > bestObjective + 1e-9 ||
      (Math.abs(current - bestObjective) <= 1e-9 && chosen.length > 0 && lexLess(chosen, best))
    ) {
      best = [...chosen];
      bestObjective = current;
    }
    if (chosen.length >= ctx.slots || index >= pool.length) return;
    const room = ctx.slots - chosen.length;
    const taken = new Set(characters);
    for (let i = index; i < pool.length; i += 1) {
      // Optimistic bound if option i comes next: the best `room` options from i, ignoring
      // every rule. The pool is sorted by value, so later options can only do worse.
      let bound = current;
      for (let j = i, t = 0; j < pool.length && t < room; j += 1, t += 1) {
        bound += Math.max(0, optimistic[j]);
      }
      if (bound < bestObjective - 1e-9) break;
      const option = pool[i];
      if (!fits(option, spent, taken, ctx)) continue;
      chosen.push(option);
      characters.push(lower(option.candidate.character));
      visit(i + 1, spent + (option.cost ?? 0));
      chosen.pop();
      characters.pop();
      if (!complete) return;
    }
  };
  visit(0, 0);
  return { options: best, objective: bestObjective, nodes, complete };
}

function key(options: readonly PlanOption[]): string {
  return options
    .map((o) => o.candidate.cardId)
    .sort()
    .join('|');
}

function lexLess(a: readonly PlanOption[], b: readonly PlanOption[]): boolean {
  return key(a) < key(b);
}

/** Exhaustive search: every subset up to `slots`. For tests on small pools only. */
export function exactSelect(pool: readonly PlanOption[], ctx: SelectContext): Selection {
  let best: PlanOption[] = [];
  let bestObjective = objectiveOf([], ctx);
  let nodes = 0;
  const n = pool.length;
  for (let mask = 0; mask < 1 << n; mask += 1) {
    nodes += 1;
    const picked: PlanOption[] = [];
    for (let i = 0; i < n; i += 1) if (mask & (1 << i)) picked.push(pool[i]);
    if (picked.length > ctx.slots) continue;
    const characters = new Set<string>();
    let spent = 0;
    let ok = true;
    for (const option of picked) {
      if (!fits(option, spent, characters, ctx)) {
        ok = false;
        break;
      }
      characters.add(lower(option.candidate.character));
      spent += option.cost ?? 0;
    }
    if (!ok) continue;
    const value = objectiveOf(picked, ctx);
    if (
      value > bestObjective + 1e-9 ||
      (Math.abs(value - bestObjective) <= 1e-9 && picked.length && lexLess(picked, best))
    ) {
      best = picked;
      bestObjective = value;
    }
  }
  return { options: best, objective: bestObjective, nodes, complete: true };
}

/** Cheapest way to fill `slots` pockets from the options under the duplicate rule (exact). */
export function cheapestFill(
  options: readonly PlanOption[],
  slots: number,
  ctx: Pick<SelectContext, 'distinctCharacters' | 'takenCharacters'>
): { cents: number; count: number } {
  const costs: number[] = [];
  if (ctx.distinctCharacters) {
    const byCharacter = new Map<string, number>();
    for (const option of options) {
      if (option.cost == null) continue;
      const c = lower(option.candidate.character);
      if (ctx.takenCharacters.has(c)) continue;
      const prev = byCharacter.get(c);
      if (prev == null || option.cost < prev) byCharacter.set(c, option.cost);
    }
    byCharacter.forEach((cost) => costs.push(cost));
  } else {
    for (const option of options) if (option.cost != null) costs.push(option.cost);
  }
  costs.sort((a, b) => a - b);
  const take = costs.slice(0, slots);
  return { cents: take.reduce((s, c) => s + c, 0), count: take.length };
}

export function layoutColumns(pockets: number): number {
  return pockets === 4 ? 2 : 3;
}

interface Placed {
  option: PlanOption;
  pocket: number;
}

/**
 * Places the selected cards in the open pockets. `best_fit` puts the
 * strongest card in the centre, pairs cards of one colour in mirrored
 * pockets and keeps a character's cards next to each other.
 */
export function arrange(
  selected: readonly PlanOption[],
  openPockets: readonly number[],
  constraints: PlanConstraints
): Placed[] {
  const open = [...openPockets].sort((a, b) => a - b);
  if (constraints.order !== 'best_fit') {
    const ordered = [...selected].sort((a, b) => compareByOrder(a, b, constraints.order));
    return ordered.map((option, i) => ({ option, pocket: open[i] }));
  }
  const cols = layoutColumns(constraints.pockets);
  const rows = constraints.pockets / cols;
  const free = new Set(open);
  const queue = sortOptions([...selected]);
  const placed: Placed[] = [];
  const centre =
    cols % 2 === 1 && rows % 2 === 1 ? Math.floor(rows / 2) * cols + Math.floor(cols / 2) : -1;
  if (centre >= 0 && free.has(centre) && queue.length) {
    // The centre holds the card that best fits the theme, not the best bargain.
    let at = 0;
    for (let i = 1; i < queue.length; i += 1) {
      const a = queue[i];
      const b = queue[at];
      const better =
        a.fit !== b.fit
          ? a.fit > b.fit
          : (a.candidate.priceCents ?? -1) !== (b.candidate.priceCents ?? -1)
            ? (a.candidate.priceCents ?? -1) > (b.candidate.priceCents ?? -1)
            : a.candidate.cardId < b.candidate.cardId;
      if (better) at = i;
    }
    placed.push({ option: queue.splice(at, 1)[0], pocket: centre });
    free.delete(centre);
  }
  const pairSlots: Array<[number, number]> = [];
  const singleSlots: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < Math.floor(cols / 2); c += 1) {
      const a = r * cols + c;
      const b = r * cols + (cols - 1 - c);
      if (free.has(a) && free.has(b)) pairSlots.push([a, b]);
      else if (free.has(a)) singleSlots.push(a);
      else if (free.has(b)) singleSlots.push(b);
    }
    if (cols % 2 === 1) {
      const mid = r * cols + Math.floor(cols / 2);
      if (free.has(mid)) singleSlots.push(mid);
    }
  }
  // Pair cards by primary colour, strongest pairs first.
  const byColour = new Map<string, PlanOption[]>();
  for (const option of queue) {
    const colour = option.candidate.colours[0] ?? 'none';
    const list = byColour.get(colour);
    if (list) list.push(option);
    else byColour.set(colour, [option]);
  }
  const pairs: Array<[PlanOption, PlanOption]> = [];
  const singles: PlanOption[] = [];
  byColour.forEach((list) => {
    const sortedList = [...list].sort((a, b) =>
      lower(a.candidate.character) < lower(b.candidate.character)
        ? -1
        : lower(a.candidate.character) > lower(b.candidate.character)
          ? 1
          : 0
    );
    for (let i = 0; i + 1 < sortedList.length; i += 2)
      pairs.push([sortedList[i], sortedList[i + 1]]);
    if (sortedList.length % 2 === 1) singles.push(sortedList[sortedList.length - 1]);
  });
  pairs.sort(
    (x, y) => y[0].value + y[1].value - (x[0].value + x[1].value) || (key(x) < key(y) ? -1 : 1)
  );
  const remainingPairSlots = [...pairSlots];
  const leftovers: PlanOption[] = [];
  for (const pair of pairs) {
    const slot = remainingPairSlots.shift();
    if (!slot) {
      leftovers.push(pair[0], pair[1]);
      continue;
    }
    placed.push({ option: pair[0], pocket: slot[0] }, { option: pair[1], pocket: slot[1] });
  }
  const rest = [...singles, ...leftovers].sort((a, b) =>
    lower(a.candidate.character) < lower(b.candidate.character)
      ? -1
      : lower(a.candidate.character) > lower(b.candidate.character)
        ? 1
        : 0
  );
  const restSlots = [...singleSlots, ...remainingPairSlots.flat()].sort((a, b) => a - b);
  rest.forEach((option, i) => {
    if (i < restSlots.length) placed.push({ option, pocket: restSlots[i] });
  });
  return placed.sort((a, b) => a.pocket - b.pocket);
}

function compareByOrder(a: PlanOption, b: PlanOption, order: PlanConstraints['order']): number {
  const ca = a.candidate;
  const cb = b.candidate;
  if (order === 'number') {
    if (ca.setId !== cb.setId) return ca.setId < cb.setId ? -1 : 1;
    if (ca.numberSort !== cb.numberSort) return ca.numberSort - cb.numberSort;
  } else {
    const pa = ca.priceCents ?? Number.POSITIVE_INFINITY;
    const pb = cb.priceCents ?? Number.POSITIVE_INFINITY;
    if (pa !== pb)
      return order === 'price_low_high'
        ? pa - pb
        : ca.priceCents == null
          ? 1
          : cb.priceCents == null
            ? -1
            : pb - pa;
  }
  return ca.cardId < cb.cardId ? -1 : ca.cardId > cb.cardId ? 1 : 0;
}

/** Mirrored pairs on the page and how many share a primary colour. */
export function symmetryOf(pockets: readonly PlannedPocket[], count: number) {
  const cols = layoutColumns(count);
  const rows = count / cols;
  let pairs = 0;
  let matched = 0;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < Math.floor(cols / 2); c += 1) {
      const a = pockets[r * cols + c];
      const b = pockets[r * cols + (cols - 1 - c)];
      if (!a || !b || a.kind === 'empty' || b.kind === 'empty') continue;
      pairs += 1;
      if ((a.colours[0] ?? 'none') === (b.colours[0] ?? 'none')) matched += 1;
    }
  }
  return { pairs, matched };
}

/** Every subtotal, recomputed from the pockets alone. */
export function summarize(
  pockets: readonly PlannedPocket[],
  budgetCents: number | null
): PlanSubtotals {
  let purchaseCents = 0;
  let purchaseUnknownCount = 0;
  let ownedValueCents = 0;
  let ownedUnknownCount = 0;
  let lockedCents = 0;
  let pageValueCents = 0;
  let ownedCount = 0;
  let plannedCount = 0;
  let lockedCount = 0;
  let filled = 0;
  for (const pocket of pockets) {
    if (pocket.locked) lockedCount += 1;
    if (pocket.kind === 'empty') continue;
    filled += 1;
    if (pocket.priceCents != null) pageValueCents += pocket.priceCents;
    if (pocket.kind === 'owned') {
      ownedCount += 1;
      if (pocket.priceCents == null) ownedUnknownCount += 1;
      else ownedValueCents += pocket.priceCents;
    } else {
      plannedCount += 1;
      if (pocket.costCents == null) purchaseUnknownCount += 1;
      else {
        purchaseCents += pocket.costCents;
        if (pocket.locked) lockedCents += pocket.costCents;
      }
    }
  }
  return {
    pockets: pockets.length,
    filled,
    empty: pockets.length - filled,
    ownedCount,
    plannedCount,
    lockedCount,
    purchaseCents,
    purchaseUnknownCount,
    ownedValueCents,
    ownedUnknownCount,
    lockedCents,
    pageValueCents,
    budgetCents,
    remainingCents: budgetCents == null ? null : budgetCents - purchaseCents,
  };
}

/** Compares stored subtotals with a fresh recomputation; returns the fields that differ. */
export function verifySubtotals(
  stored: PlanSubtotals,
  pockets: readonly PlannedPocket[]
): Array<{ field: keyof PlanSubtotals; stored: number | null; recomputed: number | null }> {
  const fresh = summarize(pockets, stored.budgetCents);
  const out: Array<{
    field: keyof PlanSubtotals;
    stored: number | null;
    recomputed: number | null;
  }> = [];
  (Object.keys(fresh) as Array<keyof PlanSubtotals>).forEach((field) => {
    if (stored[field] !== fresh[field])
      out.push({ field, stored: stored[field], recomputed: fresh[field] });
  });
  return out;
}

export function formatCents(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  const rest = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}$${dollars}.${rest}`;
}

export interface ExplainInput {
  constraints: PlanConstraints;
  pool: PoolResult;
  ctx: SelectContext;
  openPockets: number[];
  emptyPockets: number[];
  lockedCost: number;
  /** Extra catalog cards a dropped filter would admit, counted by the caller. */
  filterRelaxations: Relaxation[];
}

/** Why the page is not full, and the smallest change that would fill it. */
export function explain(input: ExplainInput): PlanExplanation {
  const { constraints, pool, ctx, emptyPockets } = input;
  if (emptyPockets.length === 0) {
    return {
      feasible: true,
      binding: null,
      message: 'Every pocket is filled within the rules.',
      emptyPockets,
      relaxations: [],
    };
  }
  const need = input.openPockets.length;
  const relaxations: Relaxation[] = [];
  const budget = constraints.budgetCents;
  if (budget != null && input.lockedCost > budget) {
    const fill = cheapestFill(pool.options, need, ctx);
    const cents = input.lockedCost + fill.cents;
    relaxations.push({
      kind: 'budget',
      label: `Raise the budget to ${formatCents(cents)}`,
      cents,
      patch: { budgetCents: cents },
    });
    return {
      feasible: false,
      binding: 'locked_over_budget',
      message: `The locked pockets cost ${formatCents(input.lockedCost)}, more than the ${formatCents(budget)} budget. Nothing else was bought.`,
      emptyPockets,
      relaxations,
    };
  }
  const distinctCount = ctx.distinctCharacters
    ? new Set(
        pool.options
          .map((o) => lower(o.candidate.character))
          .filter((c) => !ctx.takenCharacters.has(c))
      ).size
    : pool.options.length;
  if (distinctCount < need) {
    if (pool.unknownOnly.length && distinctCount + pool.unknownOnly.length >= need) {
      relaxations.push({
        kind: 'missing_price',
        label: `Allow ${pool.unknownOnly.length} card${pool.unknownOnly.length === 1 ? '' : 's'} with no price, kept outside the budget`,
        patch: { missingPrice: 'allow_unbudgeted' },
      });
    }
    if (ctx.distinctCharacters && pool.options.length >= need) {
      relaxations.push({
        kind: 'duplicates',
        label: 'Allow a character twice (still no repeated print)',
        patch: { duplicates: 'none' },
      });
    }
    if (pool.overCap.length && constraints.maxCardCents != null) {
      const caps = pool.overCap.map((o) => o.cost as number).sort((a, b) => a - b);
      const cap = caps[Math.min(caps.length, need - distinctCount) - 1];
      relaxations.push({
        kind: 'card_cap',
        label: `Raise the card limit to ${formatCents(cap)}`,
        cents: cap,
        patch: { maxCardCents: cap },
      });
    }
    relaxations.push(...input.filterRelaxations);
    return {
      feasible: false,
      binding: 'pool',
      message: `Only ${distinctCount} card${distinctCount === 1 ? '' : 's'} fit the rules for ${need} open pocket${need === 1 ? '' : 's'}.`,
      emptyPockets,
      relaxations,
    };
  }
  // Enough cards exist; money is what stops the page.
  const fill = cheapestFill(pool.options, need, ctx);
  if (budget != null && ctx.budget != null && fill.count >= need && fill.cents > ctx.budget) {
    const cents = input.lockedCost + fill.cents;
    relaxations.push({
      kind: 'budget',
      label: `Raise the budget by ${formatCents(cents - budget)} to ${formatCents(cents)}`,
      cents,
      patch: { budgetCents: cents },
    });
    if (pool.unknownOnly.length) {
      relaxations.push({
        kind: 'missing_price',
        label: 'Allow cards with no price, kept outside the budget',
        patch: { missingPrice: 'allow_unbudgeted' },
      });
    }
    return {
      feasible: false,
      binding: 'budget',
      message: `Filling ${need === constraints.pockets ? `all ${need} pockets` : `the ${need} unlocked pocket${need === 1 ? '' : 's'}`} as cheaply as the rules allow costs ${formatCents(fill.cents)}; ${formatCents(Math.max(0, ctx.budget))} is left in the budget.`,
      emptyPockets,
      relaxations,
    };
  }
  return {
    feasible: false,
    binding: 'pool',
    message: 'Some pockets stay open under these rules.',
    emptyPockets,
    relaxations: input.filterRelaxations,
  };
}

export type { PlanScore };
