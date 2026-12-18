import type { PokemonCard } from '../../types/pokemon';
import {
  type AnyCard,
  getCardDeltaPct,
  isOnePieceCard,
  isPokemonCard,
} from '../../utils/cardPrice';
import { finishOf, type Finish } from '../../components/collectible/finish';
import { resultQuote } from './resultQuote';

/**
 * Catalog view state lives in the URL so a filtered view can be shared,
 * bookmarked and restored with the back button.
 */
export type CatalogSort =
  | 'price-high'
  | 'price-low'
  | 'name-asc'
  | 'name-desc'
  | 'set-asc'
  | 'set-desc'
  | 'date-new'
  | 'date-old'
  | 'rarity';

/** grid = large cards, compact = dense cards, list = research table. */
export type CatalogView = 'grid' | 'compact' | 'list';
export type QuickFilter = 'all' | 'priced' | 'rising' | 'falling' | 'below-avg';
export type PriceBand = 'all' | 'under-10' | '10-50' | '50-150' | '150-plus';

/** 7- and 30-day change the catalog query measured for a card, in percent. */
export interface BrowseMove {
  change7dPct: number | null;
  change30dPct: number | null;
  /** Date of the latest quote, and the feed both ends of the change came from. */
  asOf: string | null;
  source: string | null;
}

/** A catalog result. Browse responses attach the measured movement. */
export type CatalogCard = AnyCard & { browseMove?: BrowseMove };

export interface CatalogState {
  q: string;
  lang: 'en' | 'ja';
  sort: CatalogSort;
  view: CatalogView;
  quick: QuickFilter;
  set: string;
  rarity: string;
  type: string;
  price: PriceBand;
  /** Print finish read from rarity/variant ('' = any). */
  finish: Finish | '';
  /** 'filters' while the filter panel is open: the drawer on a phone, the rail before a search. */
  panel: '' | 'filters';
}

export const DEFAULT_CATALOG_STATE: CatalogState = {
  q: '',
  lang: 'en',
  sort: 'price-high',
  view: 'grid',
  quick: 'all',
  set: '',
  rarity: '',
  type: '',
  price: 'all',
  finish: '',
  panel: '',
};

const SORTS: CatalogSort[] = [
  'price-high',
  'price-low',
  'name-asc',
  'name-desc',
  'set-asc',
  'set-desc',
  'date-new',
  'date-old',
  'rarity',
];
const QUICK: QuickFilter[] = ['all', 'priced', 'rising', 'falling', 'below-avg'];
export const FINISH_OPTIONS: Finish[] = [
  'none',
  'holo',
  'reverse',
  'textured',
  'rainbow',
  'gold',
  'illustration',
];
const FINISHES: (Finish | '')[] = [
  '',
  'none',
  'holo',
  'reverse',
  'textured',
  'rainbow',
  'gold',
  'illustration',
];
const BANDS: PriceBand[] = ['all', 'under-10', '10-50', '50-150', '150-plus'];

function oneOf<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function parseCatalogState(params: URLSearchParams): CatalogState {
  return {
    q: params.get('q') ?? '',
    lang: params.get('lang') === 'ja' ? 'ja' : 'en',
    sort: oneOf(params.get('sort'), SORTS, DEFAULT_CATALOG_STATE.sort),
    view: oneOf(params.get('view'), ['grid', 'compact', 'list'] as const, 'grid'),
    quick: oneOf(params.get('quick'), QUICK, 'all'),
    set: params.get('set') ?? '',
    rarity: params.get('rarity') ?? '',
    type: params.get('type') ?? '',
    price: oneOf(params.get('price'), BANDS, 'all'),
    finish: oneOf(params.get('finish'), FINISHES, '' as Finish | ''),
    panel: params.get('panel') === 'filters' ? 'filters' : '',
  };
}

/** Writes only non-default values, so the plain catalog URL stays `/browse`. */
export function writeCatalogState(
  base: URLSearchParams,
  patch: Partial<CatalogState>
): URLSearchParams {
  const next = new URLSearchParams(base);
  for (const [key, value] of Object.entries(patch) as [keyof CatalogState, string][]) {
    const fallback = DEFAULT_CATALOG_STATE[key];
    if (value === undefined || value === '' || value === fallback) next.delete(key);
    else next.set(key, value);
  }
  return next;
}

export const PRICE_BANDS: { value: PriceBand; label: string }[] = [
  { value: 'under-10', label: 'Under $10' },
  { value: '10-50', label: '$10 – $50' },
  { value: '50-150', label: '$50 – $150' },
  { value: '150-plus', label: '$150 and up' },
];

export const QUICK_FILTERS: {
  value: Exclude<QuickFilter, 'all'>;
  label: string;
  pokemonOnly: boolean;
}[] = [
  { value: 'priced', label: 'Has market price', pokemonOnly: false },
  { value: 'rising', label: 'Rising this week', pokemonOnly: true },
  { value: 'falling', label: 'Falling this week', pokemonOnly: true },
  // The value predates the measure: it now means down 8% or more over 30 days.
  { value: 'below-avg', label: 'Down over 30 days', pokemonOnly: true },
];

/**
 * The price the result row shows (its market mark when it carries one). A price only
 * counts if it is a real positive quote. Unpriced is not "under $10".
 */
export function knownPrice(card: AnyCard): number | null {
  return resultQuote(card).price;
}

export function inPriceBand(price: number | null, band: PriceBand): boolean {
  if (band === 'all') return true;
  if (price == null) return false;
  switch (band) {
    case 'under-10':
      return price < 10;
    case '10-50':
      return price >= 10 && price < 50;
    case '50-150':
      return price >= 50 && price < 150;
    case '150-plus':
      return price >= 150;
  }
}

/** The card's type facet: Pokémon energy types, or One Piece colour. */
export function cardTypes(card: AnyCard): string[] {
  if (isPokemonCard(card)) return card.types ?? [];
  if (isOnePieceCard(card)) return card.cardColor ? [card.cardColor] : [];
  return [];
}

/**
 * A card's measured change over a window. Catalog results carry the change in
 * TCGplayer market price against the same feed 7 and 30 days earlier; results
 * from the older search only have the Cardmarket trend against its averages.
 * null means the change is not known, which is not the same as no change.
 */
export function cardMove(card: CatalogCard, window: '7d' | '30d'): number | null {
  if (card.browseMove) {
    return window === '7d' ? card.browseMove.change7dPct : card.browseMove.change30dPct;
  }
  return isPokemonCard(card) ? getCardDeltaPct(card as PokemonCard, window) : null;
}

/**
 * Quick filters are defined by observable movement only; a card whose
 * movement is unknown never matches a movement filter.
 */
export function matchesQuick(card: CatalogCard, quick: QuickFilter): boolean {
  if (quick === 'all') return true;
  if (quick === 'priced') return knownPrice(card) != null;
  const d7 = cardMove(card, '7d');
  const d30 = cardMove(card, '30d');
  if (quick === 'rising') return d7 != null && d7 >= 5;
  if (quick === 'falling') return d7 != null && d7 <= -5;
  if (quick === 'below-avg') return d30 != null && d30 <= -8;
  return true;
}

export function applyCatalogFilters(cards: AnyCard[], state: CatalogState): AnyCard[] {
  return cards.filter((card) => {
    if (state.set && card.set?.name !== state.set) return false;
    if (state.rarity && (card.rarity || '') !== state.rarity) return false;
    if (state.type && !cardTypes(card).includes(state.type)) return false;
    if (!inPriceBand(knownPrice(card), state.price)) return false;
    if (state.finish && finishOf(card as PokemonCard) !== state.finish) return false;
    return matchesQuick(card, state.quick);
  });
}

export interface FacetOption {
  value: string;
  /** Cards with this value in the current search. Absent when it has not been counted. */
  count?: number;
}

export interface CatalogFacets {
  sets: FacetOption[];
  rarities: FacetOption[];
  types: FacetOption[];
  finishes: FacetOption[];
}

function tally(values: string[]): { value: string; count: number }[] {
  const map = new Map<string, number>();
  for (const v of values) if (v) map.set(v, (map.get(v) ?? 0) + 1);
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

export function facetOptions(cards: AnyCard[]): CatalogFacets {
  return {
    sets: tally(cards.map((c) => c.set?.name ?? '')),
    rarities: tally(cards.map((c) => c.rarity ?? '')),
    types: tally(cards.flatMap(cardTypes)),
    finishes: tally(cards.map((c) => finishOf(c as PokemonCard))),
  };
}

/** Any filter that narrows results, including the quick movement chips. */
export function hasActiveFilters(state: CatalogState): boolean {
  return activeFacetCount(state) > 0 || state.quick !== 'all';
}

export const CLEARED_FILTERS = {
  set: '',
  rarity: '',
  type: '',
  price: 'all',
  quick: 'all',
  finish: '',
} satisfies Partial<CatalogState>;

export function activeFacetCount(state: CatalogState): number {
  return [
    state.set,
    state.rarity,
    state.type,
    state.price !== 'all' ? state.price : '',
    state.finish,
  ].filter(Boolean).length;
}
