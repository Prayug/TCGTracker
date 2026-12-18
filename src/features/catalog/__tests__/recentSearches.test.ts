import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_RECENT_SEARCHES,
  clearRecentSearches,
  readRecentSearches,
  recordRecentSearch,
} from '../recentSearches';

beforeEach(() => localStorage.clear());

describe('recent catalog searches', () => {
  it('keeps committed queries newest first, once each, ignoring case and spacing', () => {
    recordRecentSearch('pokemon', 'Umbreon 215');
    recordRecentSearch('pokemon', 'charizard');
    recordRecentSearch('pokemon', '  umbreon   215 ');
    expect(readRecentSearches('pokemon')).toEqual(['umbreon 215', 'charizard']);
  });

  it('replaces the newest entry when the next query extends or trims it', () => {
    recordRecentSearch('pokemon', 'charizard');
    recordRecentSearch('pokemon', 'umb');
    recordRecentSearch('pokemon', 'umbreon');
    recordRecentSearch('pokemon', 'umbreon 215');
    expect(readRecentSearches('pokemon')).toEqual(['umbreon 215', 'charizard']);
    recordRecentSearch('pokemon', 'umbreon');
    expect(readRecentSearches('pokemon')).toEqual(['umbreon', 'charizard']);
  });

  it('keeps each game apart and caps the list', () => {
    for (let i = 1; i <= MAX_RECENT_SEARCHES + 2; i += 1) recordRecentSearch('pokemon', `q${i}x`);
    recordRecentSearch('onepiece', 'OP05-119');
    expect(readRecentSearches('pokemon')).toHaveLength(MAX_RECENT_SEARCHES);
    expect(readRecentSearches('pokemon')[0]).toBe(`q${MAX_RECENT_SEARCHES + 2}x`);
    expect(readRecentSearches('onepiece')).toEqual(['OP05-119']);
  });

  it('ignores blank queries and unreadable storage, and clears one game only', () => {
    recordRecentSearch('pokemon', '   ');
    expect(readRecentSearches('pokemon')).toEqual([]);
    localStorage.setItem('tcg.catalog.recentSearches.pokemon', '{not json');
    expect(readRecentSearches('pokemon')).toEqual([]);
    recordRecentSearch('pokemon', 'pikachu');
    recordRecentSearch('onepiece', 'luffy');
    clearRecentSearches('pokemon');
    expect(readRecentSearches('pokemon')).toEqual([]);
    expect(readRecentSearches('onepiece')).toEqual(['luffy']);
  });
});
