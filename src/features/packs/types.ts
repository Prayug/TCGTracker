import type { PokemonCard } from '../../types/pokemon';

/**
 * The play-money pack API, as the server reports it. Money is integer cents.
 * A null number is "not known yet" and must never be shown as 0.
 */

export type PackGame = 'pokemon' | 'onepiece';
export type PackMode = 'normal' | 'boosted';
export type PackTierName = 'starter' | 'bronze' | 'silver' | 'gold' | 'platinum';

export interface PoolSummary {
  status: 'ready' | 'warming' | 'failed';
  version: string | null;
  builtAt: string | null;
  pricesFrom: string | null;
  pricesTo: string | null;
  cards: number | null;
  refreshing: boolean;
  progress: { done: number; total: number } | null;
  message: string | null;
}

export interface CatalogBracket {
  index: number;
  minCents: number;
  maxCents: number;
  configuredPercent: number;
  candidates: number | null;
  available: boolean | null;
  effectivePercent: number | null;
  expectedValueCents: number | null;
}

export interface CatalogMode {
  brackets: CatalogBracket[];
  available: boolean | null;
  expectedValueCents: number | null;
  beatCostPercent: number | null;
  net: { p10Cents: number; p50Cents: number; p90Cents: number } | null;
  /**
   * The cheapest and dearest card the pool can deliver, not bracket edges.
   * Null while the pool is unknown; absent from servers that predate them.
   */
  lowestCents?: number | null;
  highestCents?: number | null;
}

export interface CatalogPack {
  id: string;
  name: string;
  tier: PackTierName;
  priceCents: number;
  cardsPerPack: number;
  description: string;
  modes: Record<PackMode, CatalogMode>;
}

export interface PackCatalog {
  game: PackGame;
  pool: PoolSummary;
  slabs: boolean;
  packs: CatalogPack[];
}

/**
 * One roll of the dice. The id is the seed: asking the server for the same
 * draw again returns the same pull, so a retry can never reroll.
 */
export interface PackDraw {
  drawId: string;
  packId: string;
  mode: PackMode;
  game: PackGame;
  createdAt: string;
}

/** The pulled card as the server sends it. */
export interface DrawnCard {
  id: string;
  name: string;
  number: string;
  rarity: string | null;
  set: { id: string; name: string };
  images?: { small?: string; large?: string };
  /** Raw market price in dollars. */
  marketPrice: number;
  psa10Price?: number;
  eraBand: string;
}

export interface DrawResponse {
  drawId: string;
  game: PackGame;
  packId: string;
  mode: PackMode;
  poolVersion: string;
  pricesTo: string | null;
  bracket: {
    index: number;
    minCents: number;
    maxCents: number;
    configuredPercent: number;
    effectivePercent: number;
  };
  pull: {
    kind: 'raw' | 'slab';
    identity: string;
    valueCents: number;
    rawPriceCents: number;
    grader: string | null;
    grade: string | null;
    card: DrawnCard;
  };
  repeatedBracket: boolean;
  replayed: boolean;
}

/** A resolved draw: what was pulled and from which pack. */
export interface ResolvedPull {
  draw: PackDraw;
  pack: CatalogPack;
  card: PokemonCard;
  kind: 'raw' | 'slab';
  identity: string;
  valueCents: number;
  rawPriceCents: number;
  grader: string | null;
  grade: string | null;
  bracket: DrawResponse['bracket'];
  poolVersion: string;
  pricesTo: string | null;
  repeatedBracket: boolean;
  openedAt: string;
}

export type PackRequestErrorKind =
  /** The request did not answer inside its time limit. */
  | 'timeout'
  /** The server could not be reached. */
  | 'network'
  /** The card pool is still being prepared; trying the same draw again will work. */
  | 'warming'
  /** No card in the pool fits any bracket of this pack. */
  | 'empty'
  /** The server answered with an error. */
  | 'server'
  /** The person cancelled, or the view went away. */
  | 'cancelled';

export class PackRequestError extends Error {
  constructor(
    readonly kind: PackRequestErrorKind,
    message: string,
    readonly details: { retryAfterMs?: number; pool?: PoolSummary; status?: number } = {}
  ) {
    super(message);
    this.name = 'PackRequestError';
  }

  /** Whether trying the same draw again can succeed. */
  get retryable(): boolean {
    return this.kind !== 'empty' && this.kind !== 'cancelled';
  }
}
