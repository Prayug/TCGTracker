/**
 * What goes into the compact sample database used by the end-to-end suite.
 *
 * The identifiers below are catalog identities, chosen because each one covers
 * a state the app has to handle. No prices live here: every figure in the
 * sample is copied unchanged from the source snapshot.
 */

export interface SampleSpec {
  /** Whole Pokemon sets: every print, every finish, every table. */
  sets: string[];
  /** Individual Pokemon cards copied with their complete rows. */
  cards: Array<{ cardId: string; why: string }>;
  /** One Piece card numbers that must be present with all their parallel arts. */
  onePieceNumbers: Array<{ cardSetId: string; minPrints: number; why: string }>;
  /**
   * Every Nth print (ordered by identifier) that has a quote of at least
   * `cohortMinPrice` on the latest date keeps its full raw price history, so
   * the mover and market summary endpoints see prints from across the catalog.
   */
  cohortStride: number;
  cohortMinPrice: number;
  /**
   * Latest N dates of raw and canonical history kept for every print. A print
   * outside the curated list and the cohort therefore has exactly N
   * observations in the sample.
   */
  catalogTailDates: number;
  /**
   * Latest N raw prediction runs kept for every card, on top of every run for
   * the curated cards. Each run adds about 12 MB.
   */
  latestPredictionRuns: number;
  /** One Piece: every print keeps its last N observations... */
  onePieceTailPerPrint: number;
  /** ...and every Nth print (ordered by catalog id) keeps its full history. */
  onePieceCohortStride: number;
}

export const DEFAULT_SAMPLE_SPEC: SampleSpec = {
  sets: ['swsh7'],
  cards: [
    { cardId: 'swsh7-215', why: 'Umbreon VMAX alt art: the reconciliation card (also in swsh7)' },
    { cardId: 'base1-4', why: 'Base Set Charizard 4/102, holo' },
    { cardId: 'tcgcsv-42382', why: 'Base Set Charizard, unlimited listing' },
    { cardId: 'tcgcsv-106999', why: 'Base Set Charizard, shadowless listing' },
    { cardId: 'base4-4', why: 'Base Set 2 Charizard reprint' },
    { cardId: 'base2-10', why: 'slab-heavy: the deepest graded history in the snapshot' },
    { cardId: 'base6-3', why: 'holo and reverse holo of the same number' },
    { cardId: 'sv2a-006', why: 'Japanese 151 Charizard ex' },
    { cardId: 'sv2a-201', why: 'Japanese 151 Charizard ex, special art' },
    { cardId: 'sv2a-205', why: 'Japanese 151 Mew ex, special art' },
    { cardId: 'sv2a-025', why: 'Japanese 151 Pikachu, four finishes' },
    { cardId: 'sv8a-217', why: 'Japanese Umbreon ex' },
    { cardId: 'mc-446', why: 'Japanese Umbreon ex, deck print' },
    { cardId: 'e1-103', why: 'Japanese e-card Charizard' },
    { cardId: 's12a-262', why: 'Japanese Arceus VSTAR with two name keys' },
    { cardId: 'sv4a-349', why: 'Japanese card with raw history and no slab data' },
    { cardId: 'sv8a-001', why: 'Japanese card with two observations, the last one weeks old' },
    { cardId: 'ex6-114', why: 'sparse: under three weeks of raw history' },
    { cardId: 'neo3-65', why: 'sparse: about a month of raw history on a vintage holo' },
    { cardId: 'svp-196', why: 'sparse: a recent promo with under six weeks of history' },
    { cardId: 'smp-SM158', why: 'mapped print with no price observation at all' },
    { cardId: 'swsh9tg-TG07', why: 'one finish priced, two finishes never priced' },
  ],
  onePieceNumbers: [
    { cardSetId: 'OP05-119', minPrints: 6, why: 'Luffy with base, alt art, manga and SP prints' },
    { cardSetId: 'ST03-008', minPrints: 6, why: 'Trafalgar Law: the most parallel arts' },
    { cardSetId: 'OP01-016', minPrints: 4, why: 'Nami with many promo parallels' },
  ],
  cohortStride: 250,
  cohortMinPrice: 1,
  catalogTailDates: 1,
  latestPredictionRuns: 0,
  onePieceTailPerPrint: 8,
  onePieceCohortStride: 20,
};

/**
 * Tables that hold account, collection or scan data. They are created empty in
 * the sample and the build fails if any of them ends up with a row.
 */
export const PERSONAL_TABLES = [
  'users',
  'user_collections',
  'portfolio_lots',
  'user_watchlists',
  'price_alerts',
  'binders',
  'binder_slots',
  'trades',
  'grading_results',
  'grading_feedback',
  'saved_ebay_deals',
  'deal_watch_alerts',
  'deal_watch_state',
  'buy_thesis_backtests',
] as const;
