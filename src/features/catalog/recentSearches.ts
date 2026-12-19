/**
 * Recent catalog searches, newest first, kept per game in this browser.
 *
 * The catalog commits a query after a typing pause, so a slow typist commits
 * "umb" before "umbreon". A query that extends or trims the newest entry
 * replaces it instead of stacking every prefix.
 */
export type CatalogGame = 'pokemon' | 'onepiece';

export const MAX_RECENT_SEARCHES = 6;

const keyFor = (game: CatalogGame) => `tcg.catalog.recentSearches.${game}`;

export function readRecentSearches(game: CatalogGame): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(keyFor(game)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((q): q is string => typeof q === 'string' && q.trim() !== '')
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

/** Adds a committed query and returns the new list. Blank queries change nothing. */
export function recordRecentSearch(game: CatalogGame, query: string): string[] {
  const q = query.trim().replace(/\s+/g, ' ');
  const current = readRecentSearches(game);
  if (!q) return current;
  const lower = q.toLowerCase();
  const head = current[0]?.toLowerCase();
  const rest =
    head && (lower.startsWith(head) || head.startsWith(lower)) ? current.slice(1) : current;
  const next = [q, ...rest.filter((r) => r.toLowerCase() !== lower)].slice(0, MAX_RECENT_SEARCHES);
  try {
    localStorage.setItem(keyFor(game), JSON.stringify(next));
  } catch {
    // Storage full or blocked: the list simply is not kept.
  }
  return next;
}

export function clearRecentSearches(game: CatalogGame): void {
  try {
    localStorage.removeItem(keyFor(game));
  } catch {
    // Nothing to clear when storage is blocked.
  }
}
