import { z } from 'zod';

/**
 * The planner's validated constraint schema. A prompt is parsed into this
 * shape deterministically; the person can edit every field before planning,
 * and any optional model layer would have to produce the same shape.
 */
export const PLANNER_SCHEMA_VERSION = 1;

export const PALETTE_COLOURS = [
  'blue',
  'dark',
  'red',
  'green',
  'yellow',
  'purple',
  'pink',
  'grey',
  'brown',
  'white',
  'gold',
] as const;
export type PaletteColour = (typeof PALETTE_COLOURS)[number];

export const TREATMENTS = [
  'holo',
  'full_art',
  'alt_art',
  'secret',
  'rainbow',
  'parallel',
  'leader',
] as const;
export type Treatment = (typeof TREATMENTS)[number];

export const POCKET_COUNTS = [4, 9, 12] as const;

const id = z.string().trim().min(1).max(160);

export const pinSchema = z.object({
  pocket: z.number().int().min(0).max(11),
  cardId: id,
  /** A specific owned copy; omitted for a planned print. */
  lotId: id.nullable().default(null),
});

export const constraintSchema = z
  .object({
    version: z.literal(PLANNER_SCHEMA_VERSION).default(PLANNER_SCHEMA_VERSION),
    game: z.enum(['pokemon', 'onepiece']).default('pokemon'),
    /** `null` means any language the catalog carries for the game. */
    language: z.enum(['en', 'ja']).nullable().default(null),
    pockets: z
      .number()
      .int()
      .refine((n) => (POCKET_COUNTS as readonly number[]).includes(n), 'Pockets must be 4, 9 or 12')
      .default(9),
    /** Hard cap on what the page costs to buy, in integer cents. */
    budgetCents: z.number().int().min(0).max(100_000_000).nullable().default(null),
    /** Hard cap on any single purchase, in integer cents. */
    maxCardCents: z.number().int().min(0).max(100_000_000).nullable().default(null),
    /** Soft: the palette to optimise for, most important first. */
    palette: z.array(z.enum(PALETTE_COLOURS)).max(6).default([]),
    /** Hard: Pokémon energy types or One Piece card colours, as the catalog spells them. */
    types: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
    /** Soft: characters to feature (matched on the catalog name without its suffix). */
    characters: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
    /** Hard (One Piece): crews and factions from the card's sub-types ("Straw Hat Crew"). */
    crews: z.array(z.string().trim().min(1).max(60)).max(6).default([]),
    /** Hard: only these set ids, when any. */
    sets: z.array(id).max(12).default([]),
    excludeSets: z.array(id).max(24).default([]),
    /** Soft: preferred art treatments. */
    treatments: z.array(z.enum(TREATMENTS)).max(7).default([]),
    /** Hard: card ids or character names never to use. */
    bans: z.array(id).max(200).default([]),
    /** Locked pockets. */
    pins: z.array(pinSchema).max(12).default([]),
    /** `none`: a print at most once. `distinct_characters`: a character at most once. */
    duplicates: z.enum(['none', 'distinct_characters']).default('none'),
    ownership: z.enum(['owned_first', 'ignore', 'owned_only']).default('owned_first'),
    /** A card with no price is left out, or allowed and kept outside the budget check. */
    missingPrice: z.enum(['exclude', 'allow_unbudgeted']).default('exclude'),
    order: z.enum(['best_fit', 'number', 'price_low_high', 'price_high_low']).default('best_fit'),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<number>();
    for (const pin of value.pins) {
      if (pin.pocket >= value.pockets) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['pins'],
          message: `Pocket ${pin.pocket + 1} is outside a ${value.pockets}-pocket page`,
        });
      }
      if (seen.has(pin.pocket)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['pins'],
          message: `Pocket ${pin.pocket + 1} is locked twice`,
        });
      }
      seen.add(pin.pocket);
    }
  });

export type PlanConstraints = z.output<typeof constraintSchema>;
export type PlanPin = z.output<typeof pinSchema>;

export const DEFAULT_CONSTRAINTS: PlanConstraints = constraintSchema.parse({});

/** One reading of the prompt: the words it came from and what they became. */
export interface InterpretationItem {
  field: keyof PlanConstraints;
  phrase: string;
  value: string;
  label: string;
}

export interface Interpretation {
  constraints: PlanConstraints;
  items: InterpretationItem[];
  /** Words the parser could not use, shown so the person can fix them. */
  ignored: string[];
  /** Pins the prompt asked for that still need a card (for example "a locked centre"). */
  openLocks: number[];
}

/** Where a candidate's price came from. */
export interface CandidateQuote {
  purpose: string;
  kind: string | null;
  feed: string | null;
  observedDay: string | null;
  traceRef: string;
  line: string;
}

export interface OwnedCopy {
  lotId: string;
  /** Copies not already in a pocket elsewhere. */
  available: number;
}

export interface Candidate {
  cardId: string;
  game: 'pokemon' | 'onepiece';
  language: string;
  name: string;
  character: string;
  setId: string;
  setName: string;
  number: string;
  numberSort: number;
  rarity: string | null;
  treatments: Treatment[];
  colours: PaletteColour[];
  types: string[];
  /** One Piece sub-types (crews and factions); empty for Pokémon. */
  crews?: string[];
  image: string | null;
  /** Integer cents at the plan's basis; `null` when unknown, never 0 for unknown. */
  priceCents: number | null;
  quote: CandidateQuote | null;
  owned: OwnedCopy[];
}

export type PocketKind = 'owned' | 'planned' | 'empty';

export interface PlannedPocket {
  pocket: number;
  kind: PocketKind;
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
  /** Market price at the basis (owned pockets too, for information). */
  priceCents: number | null;
  /** What filling the pocket costs: 0 for an owned copy, the price for a planned print, `null` when unknown. */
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
  /** Planned prints with a price: what the page costs to buy. */
  purchaseCents: number;
  /** Planned prints with no price (only under `allow_unbudgeted`). */
  purchaseUnknownCount: number;
  /** Market value of owned copies used (no purchase). */
  ownedValueCents: number;
  ownedUnknownCount: number;
  /** Cost of locked planned prints (part of purchaseCents). */
  lockedCents: number;
  /** Market value of every priced pocket on the page. */
  pageValueCents: number;
  budgetCents: number | null;
  /** budget minus purchase; negative only when locked pockets alone exceed the budget. */
  remainingCents: number | null;
}

export interface PlanBasis {
  purpose: 'market_mark';
  label: string;
  /** Market day every price was resolved at. */
  cutoffDay: string;
  /** When the plan was made (injected clock). */
  pricedAt: string;
  snapshotId: string | null;
  policyVersion: string;
}

export interface Relaxation {
  kind: 'budget' | 'card_cap' | 'filter' | 'missing_price' | 'duplicates';
  /** Plain description of the smallest change that fills the page. */
  label: string;
  /** For budget and card cap: the new value in cents. */
  cents?: number;
  /** The constraint field to change and the value that fills the page. */
  patch: Partial<PlanConstraints>;
}

export interface PlanExplanation {
  feasible: boolean;
  /** The constraint that stops the page filling, when one does. */
  binding: 'pool' | 'budget' | 'card_cap' | 'locked_over_budget' | null;
  message: string;
  emptyPockets: number[];
  relaxations: Relaxation[];
}

export interface PlanScore {
  algorithm: 'greedy' | 'bounded';
  objective: number;
  greedyObjective: number;
  nodes: number;
  complete: boolean;
  symmetryPairs: number;
  symmetryMatched: number;
  distinctCharacters: number;
}

export interface Exclusion {
  cardId: string;
  name: string;
  reason: string;
}

export interface PlanResult {
  version: number;
  constraints: PlanConstraints;
  pockets: PlannedPocket[];
  subtotals: PlanSubtotals;
  basis: PlanBasis;
  explanation: PlanExplanation;
  score: PlanScore;
  /** Cards that matched the theme but were left out, with the rule that excluded them. */
  excluded: Exclusion[];
  candidatesConsidered: number;
}
