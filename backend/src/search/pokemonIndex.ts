import { getDb } from '../db/database';
import { allDbRows, getDbRow } from '../utils/dbAsync';
import type { SearchQuery } from './query';
import {
  compareHits,
  scorePokemonEntry,
  toPokemonSearchEntry,
  type PokemonSearchEntry,
  type SearchHit,
} from './rank';

/**
 * A rebuildable in-memory side index over `catalog_cards`: one normalised entry
 * per card (name, matching English name, set, number), so a search scores keys in
 * memory instead of scanning the table through chains of SQL replace() calls.
 *
 * The index is rebuilt when the catalog's row count or newest row changes, and at
 * least every ten minutes so in-place renames are picked up too.
 */

interface IndexRow {
  cardId: string;
  cardName: string | null;
  matchName: string | null;
  setId: string | null;
  setName: string | null;
  cardNumber: string | null;
  language: string | null;
  rarity: string | null;
}

interface IndexState {
  stamp: string;
  builtAt: number;
  byLanguage: Map<string, PokemonSearchEntry[]>;
}

const MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Keep the matches worth listing: loose matches only count when nothing matched
 * a name directly, the same rule the catalog query has always applied.
 */
export function rankHits(hits: SearchHit[]): SearchHit[] {
  const direct = hits.some((h) => !h.loose);
  const kept = direct ? hits.filter((h) => !h.loose) : hits;
  return kept.sort(compareHits);
}

export function createPokemonSearchIndex(deps: { now: () => number }) {
  let state: IndexState | null = null;
  let building: Promise<IndexState> | null = null;

  async function readStamp(): Promise<string> {
    const row = await getDbRow<{ n: number; maxRow: number | null }>(
      getDb(),
      'SELECT COUNT(*) AS n, MAX(rowid) AS maxRow FROM catalog_cards'
    );
    return `${row?.n ?? 0}|${row?.maxRow ?? 0}`;
  }

  async function build(stamp: string): Promise<IndexState> {
    const rows = await allDbRows<IndexRow>(
      getDb(),
      `SELECT cardId, cardName, matchName, setId, setName, cardNumber, rarity,
              COALESCE(language, 'en') AS language
       FROM catalog_cards`
    );
    const byLanguage = new Map<string, PokemonSearchEntry[]>();
    for (const row of rows) {
      if (!row.cardId) continue;
      const entry = toPokemonSearchEntry(row);
      const list = byLanguage.get(entry.language) ?? [];
      list.push(entry);
      byLanguage.set(entry.language, list);
    }
    return { stamp, builtAt: deps.now(), byLanguage };
  }

  async function current(): Promise<IndexState> {
    const stamp = await readStamp();
    if (state && state.stamp === stamp && deps.now() - state.builtAt < MAX_AGE_MS) return state;
    if (!building) {
      building = build(stamp).finally(() => {
        building = null;
      });
    }
    state = await building;
    return state;
  }

  /** Ranked matches for one catalog language, closest first. */
  async function search(query: SearchQuery, language: string): Promise<SearchHit[]> {
    if (!query.raw) return [];
    const { byLanguage } = await current();
    const hits: SearchHit[] = [];
    for (const entry of byLanguage.get(language) ?? []) {
      const hit = scorePokemonEntry(query, entry);
      if (hit) hits.push(hit);
    }
    return rankHits(hits);
  }

  return { search };
}
