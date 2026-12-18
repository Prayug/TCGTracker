/**
 * Set scope maths: which slots a set asks for, which of them a collector has,
 * and what the rest costs. Pure: no clock, no I/O, money in integer cents.
 *
 * Mirrored byte-for-byte at
 *   src/features/sets/scope/setScope.ts
 *   backend/src/services/setScope.ts
 * A test on each side fails when the two copies drift. Edit one, copy to the
 * other. (The two projects cannot import across their roots.)
 *
 * Vocabulary
 *   slot    one pocket a scope can ask for: a card in one finish, or one
 *           One Piece print. Slots come from the catalog, never from which
 *           variants happen to have a price today.
 *   pocket  the numbered-checklist position a slot belongs to. Every pocket
 *           has exactly one primary slot.
 *   lot     copies a collector holds of one card in one finish.
 */

export type ScopeKind = 'numbered' | 'master' | 'custom';

export type SlotRole = 'primary' | 'reverse' | 'finish' | 'parallel';

export const SLOT_ROLES: readonly SlotRole[] = ['primary', 'reverse', 'finish', 'parallel'];

export interface SetScope {
  kind: ScopeKind;
  /** Slot roles the scope asks for. */
  roles: SlotRole[];
  /** Rarities the scope asks for; null means every rarity. */
  rarities: string[] | null;
}

export interface ScopeSlot {
  slotId: string;
  cardId: string;
  pocket: string;
  role: SlotRole;
  /** Normalised finish key (see normalizeFinishKey); null when the catalog does not say. */
  finish: string | null;
  rarity: string | null;
  /** Latest market quote in cents; null means no price, never zero. */
  priceCents: number | null;
}

export interface ScopeLot {
  cardId: string;
  finish: string | null;
  quantity: number;
  /** Purchase date (YYYY-MM-DD…) when known; used only by the progress timeline. */
  acquiredOn?: string | null;
}

export type ScopeMatching = 'any-print' | 'exact-print';

export interface ScopeTotals {
  required: number;
  owned: number;
  missing: number;
  valueCents: number;
  pricedCount: number;
  unpricedCount: number;
  ownedValueCents: number;
  ownedUnpricedCount: number;
  missingCostCents: number;
  missingPricedCount: number;
  missingUnpricedCount: number;
}

export interface SlotStatus {
  slot: ScopeSlot;
  owned: boolean;
  /** Copies counted toward this slot. */
  copies: number;
}

export interface ScopeSummary extends ScopeTotals {
  scope: SetScope;
  matching: ScopeMatching;
  /** owned / required, 0–100. */
  completionPct: number;
  /** priced / required, 0–100. The denominator is every required slot. */
  coveragePct: number;
  /** Copies beyond the first in owned slots. */
  duplicateCopies: number;
  /** False when a missing slot has no price: the cost shown is then a floor. */
  costIsComplete: boolean;
  /** Lots that matched no card of this set. */
  unmatchedLots: number;
  byRole: Partial<Record<SlotRole, ScopeTotals>>;
  statuses: SlotStatus[];
}

// ── Keys, money ────────────────────────────────────────────────────────────

/** "Reverse Holofoil", "reverseHolofoil", "reverse_holo" → "reverseholofoil". */
export function normalizeFinishKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (!key) return null;
  if (key === 'reverseholo' || key === 'reverse') return 'reverseholofoil';
  if (key === 'holo') return 'holofoil';
  return key;
}

export function isReverseFinishKey(raw: string | null | undefined): boolean {
  const key = normalizeFinishKey(raw);
  return key != null && key.includes('reverseholo');
}

const FINISH_LABELS: Record<string, string> = {
  normal: 'Normal',
  holofoil: 'Holofoil',
  reverseholofoil: 'Reverse holo',
  unlimited: 'Unlimited',
  '1stedition': '1st Edition',
  unlimitedholofoil: 'Unlimited holo',
  '1steditionholofoil': '1st Edition holo',
  '1steditionnormal': '1st Edition',
};

/** Collector wording for a finish key; unknown keys are shown as given. */
export function finishLabel(raw: string | null | undefined): string | null {
  const key = normalizeFinishKey(raw);
  if (key == null) return null;
  return FINISH_LABELS[key] ?? String(raw);
}

/** Dollars from an API payload → integer cents. Missing, zero and negative are unknown. */
export function dollarsToCents(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const cents = Math.round(value * 100);
  return cents > 0 ? cents : null;
}

export function centsToDollars(cents: number): number {
  return cents / 100;
}

// ── Scopes ─────────────────────────────────────────────────────────────────

export const NUMBERED_SCOPE: SetScope = { kind: 'numbered', roles: ['primary'], rarities: null };

export const MASTER_SCOPE: SetScope = {
  kind: 'master',
  roles: ['primary', 'reverse', 'finish', 'parallel'],
  rarities: null,
};

export function customScope(roles: SlotRole[], rarities: string[] | null): SetScope {
  const picked = SLOT_ROLES.filter((r) => roles.includes(r));
  const rare = rarities && rarities.length > 0 ? [...rarities].sort() : null;
  return { kind: 'custom', roles: picked.length > 0 ? picked : ['primary'], rarities: rare };
}

export function availableRoles(slots: ScopeSlot[]): SlotRole[] {
  const seen = new Set<SlotRole>();
  for (const s of slots) seen.add(s.role);
  return SLOT_ROLES.filter((r) => seen.has(r));
}

export function availableRarities(slots: ScopeSlot[]): string[] {
  const seen = new Set<string>();
  for (const s of slots) if (s.rarity) seen.add(s.rarity);
  return [...seen].sort();
}

const RARITY_SEPARATOR = '~';

/**
 * Read a scope from URL-style parameters: `scope`, and for custom scopes
 * `parts` (comma-separated roles) and `rarity` (`~`-separated names).
 * Anything unrecognised falls back to the numbered checklist.
 */
export function parseScope(get: (key: string) => string | null | undefined): SetScope {
  const kind = get('scope');
  if (kind === 'master') return MASTER_SCOPE;
  if (kind !== 'custom') return NUMBERED_SCOPE;
  const parts = (get('parts') || '')
    .split(',')
    .map((p) => p.trim())
    .filter((p): p is SlotRole => (SLOT_ROLES as readonly string[]).includes(p));
  const rarities = (get('rarity') || '')
    .split(RARITY_SEPARATOR)
    .map((r) => r.trim())
    .filter(Boolean);
  return customScope(parts, rarities.length > 0 ? rarities : null);
}

/** The parameters that reproduce a scope; the numbered checklist needs none. */
export function scopeToParams(scope: SetScope): Record<string, string> {
  if (scope.kind === 'numbered') return {};
  if (scope.kind === 'master') return { scope: 'master' };
  const out: Record<string, string> = { scope: 'custom', parts: scope.roles.join(',') };
  if (scope.rarities && scope.rarities.length > 0) {
    out.rarity = scope.rarities.join(RARITY_SEPARATOR);
  }
  return out;
}

export function scopeLabel(scope: SetScope): string {
  if (scope.kind === 'master') return 'Master set';
  if (scope.kind === 'custom') return 'Custom scope';
  return 'Numbered checklist';
}

export function roleLabel(role: SlotRole, count = 2): string {
  const plural = count !== 1;
  switch (role) {
    case 'reverse':
      return plural ? 'reverse holos' : 'reverse holo';
    case 'finish':
      return plural ? 'other finishes' : 'other finish';
    case 'parallel':
      return plural ? 'parallels' : 'parallel';
    default:
      return plural ? 'numbered cards' : 'numbered card';
  }
}

/** "237 numbered cards + 132 reverse holos" for the slots a scope asks for. */
export function describeScopeSlots(summary: Pick<ScopeSummary, 'byRole' | 'required'>): string {
  const parts: string[] = [];
  for (const role of SLOT_ROLES) {
    const n = summary.byRole[role]?.required ?? 0;
    if (n > 0) parts.push(`${n} ${roleLabel(role, n)}`);
  }
  return parts.length > 0 ? parts.join(' + ') : 'no slots';
}

/** One line saying what a scope asks for, in collector terms. */
export function scopeDescription(scope: SetScope): string {
  if (scope.kind === 'numbered') return 'One of every numbered card, in any finish';
  if (scope.kind === 'master') {
    return 'Every numbered card plus every other finish and parallel the catalog lists';
  }
  const parts = scope.roles.map((r) => roleLabel(r)).join(' + ');
  const text = parts.charAt(0).toUpperCase() + parts.slice(1);
  return scope.rarities ? `${text}; ${scope.rarities.join(', ')} only` : text;
}

export function slotsInScope(slots: ScopeSlot[], scope: SetScope): ScopeSlot[] {
  const roles = new Set<SlotRole>(scope.roles);
  const rarities = scope.rarities ? new Set(scope.rarities) : null;
  return slots.filter(
    (s) => roles.has(s.role) && (rarities == null || (s.rarity != null && rarities.has(s.rarity)))
  );
}

/**
 * A scope that asks for one slot per pocket is filled by any print of that
 * number. As soon as a scope asks for a second finish, each copy fills only
 * the slot of its own finish.
 */
export function matchingFor(scope: SetScope): ScopeMatching {
  return scope.roles.length === 1 && scope.roles[0] === 'primary' ? 'any-print' : 'exact-print';
}

// ── Holdings ───────────────────────────────────────────────────────────────

function lotCopies(lot: ScopeLot): number {
  return Number.isFinite(lot.quantity) && lot.quantity > 0 ? Math.floor(lot.quantity) : 0;
}

/**
 * Put every lot in exactly one slot: the slot of its own finish when the
 * catalog has one, otherwise the card's primary slot. A reverse-holo copy
 * therefore never fills the standard pocket as well, and two lots of the same
 * finish stack in one slot instead of spilling into the next.
 */
export function assignLots(
  slots: ScopeSlot[],
  lots: ScopeLot[]
): { copiesBySlot: Map<string, number>; unmatchedLots: number } {
  const byCard = new Map<string, ScopeSlot[]>();
  for (const slot of slots) {
    const list = byCard.get(slot.cardId);
    if (list) list.push(slot);
    else byCard.set(slot.cardId, [slot]);
  }

  const copiesBySlot = new Map<string, number>();
  let unmatchedLots = 0;
  for (const lot of lots) {
    const copies = lotCopies(lot);
    if (copies === 0) continue;
    const cardSlots = byCard.get(lot.cardId);
    if (!cardSlots) {
      unmatchedLots++;
      continue;
    }
    const finish = normalizeFinishKey(lot.finish);
    const reverse = finish != null && isReverseFinishKey(finish);
    const target =
      (finish != null ? cardSlots.find((s) => s.finish === finish) : undefined) ??
      (reverse ? cardSlots.find((s) => s.role === 'reverse') : undefined) ??
      cardSlots.find((s) => s.role === 'primary') ??
      cardSlots[0];
    copiesBySlot.set(target.slotId, (copiesBySlot.get(target.slotId) ?? 0) + copies);
  }
  return { copiesBySlot, unmatchedLots };
}

function emptyTotals(): ScopeTotals {
  return {
    required: 0,
    owned: 0,
    missing: 0,
    valueCents: 0,
    pricedCount: 0,
    unpricedCount: 0,
    ownedValueCents: 0,
    ownedUnpricedCount: 0,
    missingCostCents: 0,
    missingPricedCount: 0,
    missingUnpricedCount: 0,
  };
}

function addToTotals(totals: ScopeTotals, slot: ScopeSlot, owned: boolean): void {
  const price = slot.priceCents != null && slot.priceCents > 0 ? slot.priceCents : null;
  totals.required++;
  if (owned) totals.owned++;
  else totals.missing++;
  if (price == null) {
    totals.unpricedCount++;
    if (owned) totals.ownedUnpricedCount++;
    else totals.missingUnpricedCount++;
    return;
  }
  totals.pricedCount++;
  totals.valueCents += price;
  if (owned) {
    totals.ownedValueCents += price;
  } else {
    totals.missingCostCents += price;
    totals.missingPricedCount++;
  }
}

/**
 * Count, value, cost and price coverage of one scope. Every figure uses the
 * same slots, so valueCents === ownedValueCents + missingCostCents always,
 * and with nothing owned the cost to complete equals the value.
 */
export function summarizeScope(
  slots: ScopeSlot[],
  lots: ScopeLot[],
  scope: SetScope
): ScopeSummary {
  const matching = matchingFor(scope);
  const { copiesBySlot, unmatchedLots } = assignLots(slots, lots);

  const copiesByPocket = new Map<string, number>();
  if (matching === 'any-print') {
    for (const slot of slots) {
      const n = copiesBySlot.get(slot.slotId) ?? 0;
      if (n > 0) copiesByPocket.set(slot.pocket, (copiesByPocket.get(slot.pocket) ?? 0) + n);
    }
  }

  const totals = emptyTotals();
  const byRole: Partial<Record<SlotRole, ScopeTotals>> = {};
  const statuses: SlotStatus[] = [];
  let duplicateCopies = 0;

  for (const slot of slotsInScope(slots, scope)) {
    const copies =
      matching === 'any-print'
        ? (copiesByPocket.get(slot.pocket) ?? 0)
        : (copiesBySlot.get(slot.slotId) ?? 0);
    const owned = copies > 0;
    if (copies > 1) duplicateCopies += copies - 1;
    addToTotals(totals, slot, owned);
    let roleTotals = byRole[slot.role];
    if (!roleTotals) {
      roleTotals = emptyTotals();
      byRole[slot.role] = roleTotals;
    }
    addToTotals(roleTotals, slot, owned);
    statuses.push({ slot, owned, copies });
  }

  return {
    ...totals,
    scope,
    matching,
    completionPct: totals.required > 0 ? (totals.owned / totals.required) * 100 : 0,
    coveragePct: totals.required > 0 ? (totals.pricedCount / totals.required) * 100 : 0,
    duplicateCopies,
    costIsComplete: totals.missingUnpricedCount === 0,
    unmatchedLots,
    byRole,
    statuses,
  };
}

/**
 * Counts, value and cost of any group of slot statuses taken from a summary
 * (a filter, a wishlist), by the same rules as the summary itself.
 */
export function totalsOf(statuses: SlotStatus[]): ScopeTotals {
  const totals = emptyTotals();
  for (const status of statuses) addToTotals(totals, status.slot, status.owned);
  return totals;
}

export interface RarityGap extends ScopeTotals {
  /** Rarity as the catalog names it; null for slots with no rarity. */
  rarity: string | null;
}

/**
 * The scope split by rarity, for the rarities that still have a missing slot,
 * scarcest rarity in the scope first. Each row keeps the same counts, cost and
 * priced/unpriced split as the scope's own totals.
 */
export function gapsByRarity(summary: Pick<ScopeSummary, 'statuses'>): RarityGap[] {
  const byRarity = new Map<string | null, ScopeTotals>();
  for (const status of summary.statuses) {
    const rarity = status.slot.rarity || null;
    let totals = byRarity.get(rarity);
    if (!totals) {
      totals = emptyTotals();
      byRarity.set(rarity, totals);
    }
    addToTotals(totals, status.slot, status.owned);
  }
  return [...byRarity.entries()]
    .filter(([, totals]) => totals.missing > 0)
    .map(([rarity, totals]) => ({ rarity, ...totals }))
    .sort(
      (a, b) =>
        a.required - b.required ||
        Number(a.rarity == null) - Number(b.rarity == null) ||
        ((a.rarity ?? '') < (b.rarity ?? '') ? -1 : (a.rarity ?? '') > (b.rarity ?? '') ? 1 : 0)
    );
}

export interface CompletionMilestone {
  /** Target share of the scope, 0–100. */
  targetPct: number;
  /** Missing slots still needed to reach it; 0 when already there. */
  slotsNeeded: number;
  /** Cheapest way there in cents; null when it needs a slot with no price. */
  costCents: number | null;
}

/**
 * Cheapest cost to reach each completion target by filling the least
 * expensive missing slots first. A target that cannot be reached without an
 * unpriced slot has an unknown cost.
 */
export function completionMilestones(
  summary: Pick<ScopeSummary, 'required' | 'owned' | 'statuses'>,
  targets: number[]
): CompletionMilestone[] {
  const prices: number[] = [];
  for (const status of summary.statuses) {
    if (!status.owned && status.slot.priceCents != null && status.slot.priceCents > 0) {
      prices.push(status.slot.priceCents);
    }
  }
  prices.sort((a, b) => a - b);
  const running: number[] = [];
  let total = 0;
  for (const price of prices) {
    total += price;
    running.push(total);
  }

  return targets.map((targetPct) => {
    const goal = Math.ceil((summary.required * targetPct) / 100);
    const slotsNeeded = Math.max(0, goal - summary.owned);
    let costCents: number | null;
    if (slotsNeeded === 0) costCents = 0;
    else if (slotsNeeded > prices.length) costCents = null;
    else costCents = running[slotsNeeded - 1];
    return { targetPct, slotsNeeded, costCents };
  });
}

// ── Slots from the catalog ─────────────────────────────────────────────────

export interface CatalogFinishInput {
  slotId: string;
  role: SlotRole;
  finish: string | null;
  /** Dollars; null, zero or missing is unknown. */
  price: number | null | undefined;
}

export interface CatalogCardInput {
  id: string;
  rarity?: string | null;
  /** Catalog-defined slots. Payloads from before slots existed omit them. */
  finishes?: CatalogFinishInput[] | null;
  /** Legacy primary price in dollars, read only when `finishes` is absent. */
  marketPrice?: number | null;
  /** Legacy reverse-holo price in dollars, read only when `finishes` is absent. */
  reverseMarketPrice?: number | null;
}

/** True when a payload carries catalog-defined slots for its cards. */
export function hasCatalogSlots(cards: CatalogCardInput[]): boolean {
  return cards.length > 0 && cards.every((c) => Array.isArray(c.finishes) && c.finishes.length > 0);
}

/**
 * Slots of a card from an older payload with no `finishes`: the card itself,
 * plus a reverse slot when a reverse price came with it. That reverse slot
 * exists only because it is priced; callers should say so (hasCatalogSlots).
 */
function legacyFinishes(card: CatalogCardInput): CatalogFinishInput[] {
  const finishes: CatalogFinishInput[] = [
    { slotId: `${card.id}::primary`, role: 'primary', finish: null, price: card.marketPrice },
  ];
  if (dollarsToCents(card.reverseMarketPrice) != null) {
    finishes.push({
      slotId: `${card.id}::reverse`,
      role: 'reverse',
      finish: 'reverseholofoil',
      price: card.reverseMarketPrice,
    });
  }
  return finishes;
}

/** Pokémon: one pocket per catalog card; its finishes are the slots. */
export function slotsFromCatalogCards(cards: CatalogCardInput[]): ScopeSlot[] {
  const slots: ScopeSlot[] = [];
  for (const card of cards) {
    const finishes =
      card.finishes && card.finishes.length > 0 ? card.finishes : legacyFinishes(card);
    for (const f of finishes) {
      slots.push({
        slotId: f.slotId,
        cardId: card.id,
        pocket: card.id,
        role: f.role,
        finish: normalizeFinishKey(f.finish),
        rarity: card.rarity || null,
        priceCents: dollarsToCents(f.price),
      });
    }
  }
  return slots;
}

export interface CatalogPrintInput {
  id: string;
  /** Checklist number shared by a card and its parallels, e.g. OP01-001. */
  number: string;
  rarity?: string | null;
  /** Dollars; null, zero or missing is unknown. */
  price: number | null | undefined;
  /** True for a parallel, alternate art or other variant print of the number. */
  variant: boolean;
  /** Stable order within a number (image id or catalog id). */
  sortKey: string;
}

/**
 * True when a print is a parallel, alternate art or other variant of its
 * number: its image id differs from the number or, with no image id, its name
 * carries a parenthetical other than the number itself ("(001)").
 */
export function isVariantPrint(print: {
  number?: string | null;
  imageId?: string | null;
  name?: string | null;
}): boolean {
  const imageId = (print.imageId || '').toLowerCase();
  const number = (print.number || '').toLowerCase();
  if (imageId && number) return imageId !== number;
  return /\((?!\d+\))[^)]+\)/.test(print.name || '');
}

/**
 * One Piece: every print is its own catalog card. Each number is a pocket;
 * its base print is the primary slot and every other print is a parallel
 * slot. When a number has no base print in this set, its first print stands
 * in so the number still has a pocket.
 */
export function slotsFromPrints(prints: CatalogPrintInput[]): ScopeSlot[] {
  const groups = new Map<string, CatalogPrintInput[]>();
  for (const print of prints) {
    const key = print.number || print.id;
    const list = groups.get(key);
    if (list) list.push(print);
    else groups.set(key, [print]);
  }

  const slots: ScopeSlot[] = [];
  for (const [pocket, list] of groups) {
    const ordered = [...list].sort(
      (a, b) =>
        Number(a.variant) - Number(b.variant) ||
        (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    ordered.forEach((print, i) => {
      slots.push({
        slotId: print.id,
        cardId: print.id,
        pocket,
        role: i === 0 ? 'primary' : 'parallel',
        finish: null,
        rarity: print.rarity || null,
        priceCents: dollarsToCents(print.price),
      });
    });
  }
  return slots;
}

// ── Stable-basket history ──────────────────────────────────────────────────

export interface SlotObservation {
  slotId: string;
  /** YYYY-MM-DD. */
  date: string;
  priceCents: number;
}

export interface BasketHistoryPoint {
  date: string;
  valueCents: number;
}

export interface BasketHistory {
  points: BasketHistoryPoint[];
  /** Slots asked for. */
  basketCount: number;
  /** Slots summed at every point. The same slots at every point. */
  stableCount: number;
  /** Slots with at least one price observation in the window. */
  observedCount: number;
  /** Slots with no price observation in the window. */
  excludedNoHistory: number;
  /** Slots first observed after the series starts. */
  excludedLateStart: number;
  /** stableCount / basketCount, 0–100. */
  slotCoveragePct: number;
  /**
   * Share of the basket's value today that the stable slots carry, 0–100;
   * null when no slot of the basket has a price today.
   */
  valueCoveragePct: number | null;
  /** Both coverages reach the threshold and there are at least two points. */
  meetsCoverageRule: boolean;
  startDate: string | null;
}

/** A basket history is only drawn when the stable slots cover this share. */
export const BASKET_MIN_COVERAGE = 0.9;

/**
 * History of one fixed basket of slots. The series starts on the first day
 * at least `minCoverage` of the basket had been observed, sums exactly the
 * slots observed by then on every later day (a price holds until the next
 * observation), and leaves late or never-priced slots out for the whole
 * series, so a point never moves because the basket's membership changed.
 */
export function stableBasketHistory(
  basket: ScopeSlot[],
  observations: SlotObservation[],
  minCoverage: number = BASKET_MIN_COVERAGE
): BasketHistory {
  const wanted = new Map<string, ScopeSlot>();
  for (const slot of basket) wanted.set(slot.slotId, slot);
  const basketCount = wanted.size;

  const series = new Map<string, Map<string, number>>();
  for (const o of observations) {
    if (!wanted.has(o.slotId) || !(o.priceCents > 0) || !o.date) continue;
    let byDate = series.get(o.slotId);
    if (!byDate) {
      byDate = new Map<string, number>();
      series.set(o.slotId, byDate);
    }
    byDate.set(o.date, Math.round(o.priceCents));
  }

  const firstSeen: { slotId: string; date: string }[] = [];
  for (const [slotId, byDate] of series) {
    let first: string | null = null;
    for (const date of byDate.keys()) if (first == null || date < first) first = date;
    if (first != null) firstSeen.push({ slotId, date: first });
  }
  firstSeen.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const excludedNoHistory = basketCount - firstSeen.length;
  const needed = Math.max(1, Math.ceil(basketCount * minCoverage));
  const empty: BasketHistory = {
    points: [],
    basketCount,
    stableCount: 0,
    observedCount: firstSeen.length,
    excludedNoHistory,
    excludedLateStart: 0,
    slotCoveragePct: 0,
    valueCoveragePct: null,
    meetsCoverageRule: false,
    startDate: null,
  };
  if (basketCount === 0 || firstSeen.length < needed) return empty;

  const startDate = firstSeen[needed - 1].date;
  const stable = firstSeen.filter((f) => f.date <= startDate).map((f) => f.slotId);
  const stableSet = new Set(stable);

  const dates = new Set<string>([startDate]);
  for (const slotId of stable) {
    for (const date of series.get(slotId)!.keys()) if (date > startDate) dates.add(date);
  }
  const sortedDates = [...dates].sort();

  // Seed each stable slot with its last observation on or before the start.
  const last = new Map<string, number>();
  for (const slotId of stable) {
    let seedDate: string | null = null;
    for (const [date, price] of series.get(slotId)!) {
      if (date <= startDate && (seedDate == null || date > seedDate)) {
        seedDate = date;
        last.set(slotId, price);
      }
    }
  }

  const points: BasketHistoryPoint[] = [];
  for (const date of sortedDates) {
    if (date > startDate) {
      for (const slotId of stable) {
        const price = series.get(slotId)!.get(date);
        if (price !== undefined) last.set(slotId, price);
      }
    }
    let valueCents = 0;
    for (const slotId of stable) valueCents += last.get(slotId) ?? 0;
    points.push({ date, valueCents });
  }

  let todayAll = 0;
  let todayStable = 0;
  for (const slot of wanted.values()) {
    if (slot.priceCents == null || slot.priceCents <= 0) continue;
    todayAll += slot.priceCents;
    if (stableSet.has(slot.slotId)) todayStable += slot.priceCents;
  }
  const valueCoveragePct = todayAll > 0 ? (todayStable / todayAll) * 100 : null;
  const slotCoveragePct = (stable.length / basketCount) * 100;

  return {
    points,
    basketCount,
    stableCount: stable.length,
    observedCount: firstSeen.length,
    excludedNoHistory,
    excludedLateStart: firstSeen.length - stable.length,
    slotCoveragePct,
    valueCoveragePct,
    meetsCoverageRule:
      points.length >= 2 &&
      stable.length >= needed &&
      (valueCoveragePct == null || valueCoveragePct >= minCoverage * 100),
    startDate,
  };
}

// ── Progress as holdings changed ───────────────────────────────────────────

export interface ProgressPoint {
  date: string;
  owned: number;
  required: number;
}

export interface ProgressTimeline {
  points: ProgressPoint[];
  /** Slots filled by lots with no usable purchase date. */
  undatedOwned: number;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/**
 * Slots filled over time, by the purchase dates of the lots held today.
 * Separate from price history: this moves only when holdings change.
 */
export function progressTimeline(
  slots: ScopeSlot[],
  lots: ScopeLot[],
  scope: SetScope
): ProgressTimeline {
  const undated: ScopeLot[] = [];
  const dated: { day: string; lot: ScopeLot }[] = [];
  for (const lot of lots) {
    const day = lot.acquiredOn && ISO_DAY.test(lot.acquiredOn) ? lot.acquiredOn.slice(0, 10) : null;
    if (day) dated.push({ day, lot });
    else undated.push(lot);
  }
  dated.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

  const baseline = summarizeScope(slots, undated, scope);
  const points: ProgressPoint[] = [];
  const held = [...undated];
  let previous = baseline.owned;
  let i = 0;
  while (i < dated.length) {
    const day = dated[i].day;
    while (i < dated.length && dated[i].day === day) {
      held.push(dated[i].lot);
      i++;
    }
    const owned = summarizeScope(slots, held, scope).owned;
    if (owned !== previous || points.length === 0) {
      points.push({ date: day, owned, required: baseline.required });
      previous = owned;
    }
  }
  return { points, undatedOwned: baseline.owned };
}
