import { buildOnePieceCatalogId } from '../services/onePieceCatalogId';
import { parseSearchQuery } from './query';
import {
  compareHits,
  scoreOnePieceEntry,
  toOnePieceSearchEntry,
  type OnePieceSearchEntry,
  type SearchHit,
} from './rank';

/** The OPTCG catalog fields search reads. */
export interface OnePieceSearchSource {
  card_set_id: string;
  card_image_id: string;
  card_name: string;
  set_id: string;
  set_name: string;
  sub_types?: string | null;
  rarity?: string | null;
}

/** What a result says about how it matched; `exact` results name the print asked for. */
export interface SearchMatch {
  exact: boolean;
  score: number;
}

// The provider hands back one array per catalog load, so its keys are built once per load.
const entriesByCatalog = new WeakMap<readonly OnePieceSearchSource[], OnePieceSearchEntry[]>();

function entriesFor(cards: readonly OnePieceSearchSource[]): OnePieceSearchEntry[] {
  let entries = entriesByCatalog.get(cards);
  if (!entries) {
    entries = cards.map((raw) =>
      toOnePieceSearchEntry({
        id: buildOnePieceCatalogId(raw),
        cardSetId: raw.card_set_id ?? '',
        cardImageId: raw.card_image_id ?? '',
        name: raw.card_name ?? '',
        setId: raw.set_id ?? '',
        setName: raw.set_name ?? '',
        subTypes: raw.sub_types,
        rarity: raw.rarity,
      })
    );
    entriesByCatalog.set(cards, entries);
  }
  return entries;
}

/**
 * One Piece catalog cards matching a query, closest first: an image id or card
 * number ("OP05-119_p1", "OP05-119") lists exactly those arts, base art first; a
 * set code narrows names ("Luffy OP05"). Card effect text is never searched, so a
 * card that mentions Luffy does not answer "Luffy".
 */
export function rankOnePieceCatalog<T extends OnePieceSearchSource>(
  cards: readonly T[],
  query: string
): Array<{ card: T; match: SearchMatch }> {
  const parsed = parseSearchQuery(query);
  const entries = entriesFor(cards);
  const found: Array<{ card: T; hit: SearchHit }> = [];
  entries.forEach((entry, i) => {
    const hit = scoreOnePieceEntry(parsed, entry);
    if (hit) found.push({ card: cards[i], hit });
  });
  return found
    .sort((a, b) => compareHits(a.hit, b.hit))
    .map(({ card, hit }) => ({ card, match: { exact: hit.identity, score: hit.score } }));
}
