import { buildApiUrl } from '../../config/env';
import { proxyImageUrl } from '../../services/pokemonApi';
import type { AnyCard } from '../../utils/cardPrice';
import { queryContainsCjk } from '../../utils/scriptDetection';

/**
 * The one catalog search other surfaces call: the command palette, Card Show
 * Mode, trade and binder pickers. It asks the same server search the catalog
 * page uses, so a query finds the same prints everywhere:
 *
 * - names with accents, punctuation, spacing or kana the catalog spells
 *   differently ("ho oh", "flabebe", "ぶらっきー");
 * - a name or set with a printed number ("Umbreon 215", "Charizard 4/102",
 *   "sv2a 201") and exact ids ("swsh7-215");
 * - One Piece codes ("OP05-119" lists every art of the number, "OP05-119_p1"
 *   one art) and a set code with a name ("Luffy OP05").
 *
 * Results come closest first; `exact` marks the prints the query named exactly.
 * Each print is its own result: a Japanese printing, an English printing and
 * every One Piece parallel art are listed separately, never collapsed.
 */
export interface CatalogSearchHit {
  card: AnyCard;
  /** The query named this print exactly (its id, its name or set with its number, a code). */
  exact: boolean;
}

export interface CatalogSearchOptions {
  /** Pokémon catalog language; Japanese script in the query always searches Japanese. */
  language?: 'en' | 'ja';
  /** Most results to return (default 20, at most 100). */
  limit?: number;
  signal?: AbortSignal;
}

/** One Piece needs two characters to search; shorter queries return nothing. */
export const MIN_ONE_PIECE_QUERY = 2;

interface SearchedCard {
  searchMatch?: { exact?: boolean };
  images?: { small?: string; large?: string };
}

function toHit(card: SearchedCard): CatalogSearchHit {
  return { card: card as unknown as AnyCard, exact: card.searchMatch?.exact === true };
}

async function getJson(url: URL, signal?: AbortSignal): Promise<{ data?: SearchedCard[] }> {
  const response = await fetch(url.toString(), { signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Catalog search failed (${response.status})`);
  return (await response.json()) as { data?: SearchedCard[] };
}

export async function searchCatalog(
  game: 'pokemon' | 'onepiece',
  query: string,
  options: CatalogSearchOptions = {}
): Promise<CatalogSearchHit[]> {
  const q = query.trim();
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 100);
  if (!q) return [];

  if (game === 'onepiece') {
    if (q.length < MIN_ONE_PIECE_QUERY) return [];
    const url = new URL(buildApiUrl('/api/cards/onepiece'), window.location.origin);
    url.searchParams.set('query', q);
    url.searchParams.set('limit', String(limit));
    const body = await getJson(url, options.signal);
    return (body.data ?? []).slice(0, limit).map(toHit);
  }

  const url = new URL(buildApiUrl('/api/cards/browse'), window.location.origin);
  url.searchParams.set('query', q);
  url.searchParams.set('language', queryContainsCjk(q) ? 'ja' : (options.language ?? 'en'));
  url.searchParams.set('sort', 'relevance');
  url.searchParams.set('limit', String(limit));
  const body = await getJson(url, options.signal);
  return (body.data ?? []).map((card) =>
    toHit({
      ...card,
      images: {
        ...card.images,
        small: proxyImageUrl(card.images?.small) ?? '',
        large: proxyImageUrl(card.images?.large) ?? '',
      },
    })
  );
}
