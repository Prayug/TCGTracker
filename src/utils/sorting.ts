import type { CatalogSort } from '../features/catalog/catalogFilters';
import { AnyCard } from './cardPrice';
import { resultQuote } from '../features/catalog/resultQuote';

const ONE_PIECE_RARITY_ORDER = [
  'C',
  'UC',
  'R',
  'SR',
  'SEC',
  'L',
  'SP',
  'P',
  'AAA',
  'AA',
  'SA',
  'TR',
];

/**
 * Pokémon rarity tiers, higher is scarcer. The same rules run in the catalog
 * query (backend catalogRoutes `rarityTier`); the two share test cases.
 */
const POKEMON_RARITY_TIERS: [RegExp, number][] = [
  [/prism/, 5],
  [/special illustration|hyper|rainbow|secret|gold|shining|\bstar\b|shiny ultra/, 6],
  [/illustration|ultra|vmax|vstar|shiny|radiant|amazing|trainer gallery|legend/, 5],
  [/double rare|\bex\b|\bgx\b|\bv\b|lv\.x|prime|break|\bace\b/, 4],
  [/holo/, 3],
  [/^uncommon$/, 1],
  [/^common$/, 0],
  [/\brare\b/, 2],
];

/** null for a label that is not a rarity ("Promo", blank): it sorts last, not lowest. */
export function rarityTier(
  rarity: string | undefined,
  game: 'pokemon' | 'onepiece'
): number | null {
  const label = (rarity ?? '').trim();
  if (!label) return null;
  if (game === 'onepiece') {
    const index = ONE_PIECE_RARITY_ORDER.indexOf(label);
    return index === -1 ? null : index;
  }
  const lower = label.toLowerCase();
  for (const [pattern, tier] of POKEMON_RARITY_TIERS) if (pattern.test(lower)) return tier;
  return null;
}

/**
 * The price the result row shows (its market mark when it carries one), or null.
 * An unpriced card is unknown, not $0, so the order never disagrees with the row.
 */
function knownPrice(card: AnyCard): number | null {
  return resultQuote(card).price;
}

/** Set release as a sortable day; One Piece has no dates, so its set code stands in. */
function releaseKey(card: AnyCard): string | null {
  const date = 'releaseDate' in card.set ? card.set.releaseDate : undefined;
  if (date && /^\d{4}[-/]\d{2}[-/]\d{2}/.test(date)) return date.slice(0, 10).replace(/\//g, '-');
  const code = (card.set.id || '').match(/^([A-Za-z]+)-?(\d+)/);
  return code ? `${code[1].toUpperCase()}${code[2].padStart(4, '0')}` : null;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const text = (value: string | undefined): string | null => (value ? value : null);
const ascending = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/** A missing value sorts after every known value, whichever way the sort runs. */
function missingLast<T>(a: T | null, b: T | null, known: (x: T, y: T) => number): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
  return known(a, b);
}

function primaryOrder(
  a: AnyCard,
  b: AnyCard,
  sort: CatalogSort,
  game: 'pokemon' | 'onepiece'
): number {
  switch (sort) {
    case 'price-high':
      return missingLast(knownPrice(a), knownPrice(b), (x, y) => y - x);
    case 'price-low':
      return missingLast(knownPrice(a), knownPrice(b), (x, y) => x - y);
    case 'name-asc':
      return missingLast(text(a.name), text(b.name), (x, y) => collator.compare(x, y));
    case 'name-desc':
      return missingLast(text(a.name), text(b.name), (x, y) => collator.compare(y, x));
    case 'set-asc':
      return missingLast(text(a.set?.name), text(b.set?.name), (x, y) => collator.compare(x, y));
    case 'set-desc':
      return missingLast(text(a.set?.name), text(b.set?.name), (x, y) => collator.compare(y, x));
    case 'date-new':
      return missingLast(releaseKey(a), releaseKey(b), (x, y) => ascending(y, x));
    case 'date-old':
      return missingLast(releaseKey(a), releaseKey(b), ascending);
    case 'rarity':
      return missingLast(rarityTier(a.rarity, game), rarityTier(b.rarity, game), (x, y) => y - x);
  }
}

/** The search named this print exactly (its code or image id); the server marks it. */
const exactMatch = (card: AnyCard): boolean =>
  (card as { searchMatch?: { exact?: unknown } }).searchMatch?.exact === true;

/**
 * Sorts a complete in-memory result set (One Piece, and Pokémon results from a
 * server without the catalog query). Prints the search named exactly lead every
 * sort, as they do in the catalog query. Unknown values go last in both
 * directions, and ties fall back to name then id so the order is the same on
 * every render.
 */
export function sortCards(
  cards: AnyCard[],
  sort: CatalogSort,
  game: 'pokemon' | 'onepiece' = 'pokemon'
): AnyCard[] {
  return [...cards].sort(
    (a, b) =>
      Number(exactMatch(b)) - Number(exactMatch(a)) ||
      primaryOrder(a, b, sort, game) ||
      collator.compare(a.name, b.name) ||
      ascending(a.id, b.id)
  );
}
