/**
 * Client copies of the planner's server contract (backend/src/planner/types.ts).
 * Money is integer cents; an unknown price is `null`, never 0.
 */

export type PlannerGame = 'pokemon' | 'onepiece';
export type PaletteColour =
  | 'blue'
  | 'dark'
  | 'red'
  | 'green'
  | 'yellow'
  | 'purple'
  | 'pink'
  | 'grey'
  | 'brown'
  | 'white'
  | 'gold';
export type Treatment =
  | 'holo'
  | 'full_art'
  | 'alt_art'
  | 'secret'
  | 'rainbow'
  | 'parallel'
  | 'leader';

export interface PlanPin {
  pocket: number;
  cardId: string;
  lotId: string | null;
}

export interface PlanConstraints {
  version: 1;
  game: PlannerGame;
  language: 'en' | 'ja' | null;
  pockets: 4 | 9 | 12 | number;
  budgetCents: number | null;
  maxCardCents: number | null;
  palette: PaletteColour[];
  types: string[];
  characters: string[];
  /** One Piece crews and factions; absent on plans saved before crews were read. */
  crews?: string[];
  sets: string[];
  excludeSets: string[];
  treatments: Treatment[];
  bans: string[];
  pins: PlanPin[];
  duplicates: 'none' | 'distinct_characters';
  ownership: 'owned_first' | 'ignore' | 'owned_only';
  missingPrice: 'exclude' | 'allow_unbudgeted';
  order: 'best_fit' | 'number' | 'price_low_high' | 'price_high_low';
}

export interface InterpretationItem {
  field: keyof PlanConstraints;
  phrase: string;
  value: string;
  label: string;
}

export interface Interpretation {
  constraints: PlanConstraints;
  items: InterpretationItem[];
  ignored: string[];
  openLocks: number[];
}

export interface PlannedPocket {
  pocket: number;
  kind: 'owned' | 'planned' | 'empty';
  locked: boolean;
  cardId: string | null;
  lotId: string | null;
  name: string | null;
  character: string | null;
  setId: string | null;
  setName: string | null;
  number: string | null;
  rarity: string | null;
  image: string | null;
  colours: PaletteColour[];
  priceCents: number | null;
  costCents: number | null;
  traceRef: string | null;
  observedDay: string | null;
  reason: string;
}

export interface PlanSubtotals {
  pockets: number;
  filled: number;
  empty: number;
  ownedCount: number;
  plannedCount: number;
  lockedCount: number;
  purchaseCents: number;
  purchaseUnknownCount: number;
  ownedValueCents: number;
  ownedUnknownCount: number;
  lockedCents: number;
  pageValueCents: number;
  budgetCents: number | null;
  remainingCents: number | null;
}

export interface PlanBasis {
  purpose: 'market_mark';
  label: string;
  cutoffDay: string;
  pricedAt: string;
  snapshotId: string | null;
  policyVersion: string;
}

export interface Relaxation {
  kind: 'budget' | 'card_cap' | 'filter' | 'missing_price' | 'duplicates';
  label: string;
  cents?: number;
  patch: Partial<PlanConstraints>;
}

export interface PlanExplanation {
  feasible: boolean;
  binding: 'pool' | 'budget' | 'card_cap' | 'locked_over_budget' | null;
  message: string;
  emptyPockets: number[];
  relaxations: Relaxation[];
}

export interface PlanResult {
  version: number;
  constraints: PlanConstraints;
  pockets: PlannedPocket[];
  subtotals: PlanSubtotals;
  basis: PlanBasis;
  explanation: PlanExplanation;
  score: {
    algorithm: 'greedy' | 'bounded';
    objective: number;
    greedyObjective: number;
    nodes: number;
    complete: boolean;
    symmetryPairs: number;
    symmetryMatched: number;
    distinctCharacters: number;
  };
  excluded: Array<{ cardId: string; name: string; reason: string }>;
  candidatesConsidered: number;
}

/** A plan as the binder page reads it (older callers look at `filledSlots`). */
export interface PlannerPlan extends PlanResult {
  filledSlots: number;
  totalSlots: number;
}

export interface PlanResponse {
  interpretation: Interpretation | null;
  plan: PlanResult;
  alternates: PlanResult[];
  comparison: { basePurchaseCents: number; savingsCents: number; message: string } | null;
}

export interface PlanVerification {
  subtotalsMatch: boolean;
  mismatches: Array<{
    field: keyof PlanSubtotals;
    stored: number | null;
    recomputed: number | null;
  }>;
  pricesHeld: boolean;
  priceMismatches: Array<{
    pocket: number;
    cardId: string;
    planned: number | null;
    resolved: number | null;
  }>;
  checkedPockets: number;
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

export interface PlannerOptions {
  pockets: number[];
  palette: PaletteColour[];
  treatments: Treatment[];
  pokemonTypes: string[];
  onePieceColours: string[];
  /** Sets the catalog carries (absent from older servers). */
  sets?: Array<{ id: string; name: string; game: PlannerGame }>;
  /** One Piece crews read from the catalog's sub-types; empty when it lists none. */
  crews?: string[];
}

export interface PlanRequest {
  prompt?: string;
  constraints?: PlanConstraints;
  game?: PlannerGame;
  openLocks?: number[];
  avoid?: string[];
  mode?: 'best' | 'cheaper';
  alternates?: number;
  owned?: Array<{ lotId: string; cardId: string; quantity: number }>;
}
