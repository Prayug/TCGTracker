import { pokemonApi } from '../../services/pokemonApi';
import { onePieceApi } from '../../services/onepieceApi';
import type { show } from '@tcgtracker/shared';

/**
 * The one place the show page searches the catalog. Today it calls the same
 * catalog search the Browse page uses; when the shared search function lands
 * this file is the only thing that changes.
 */

export interface ShowSearchHit {
  game: show.ShowGame;
  cardId: string;
  name: string;
  number: string | null;
  setId: string | null;
  setName: string | null;
  images: { small?: string; large?: string } | null;
  language: string | null;
}

/** "215/203", "#215", "OP05-119" and plain names all narrow the same list. */
export function matchesNumber(hit: ShowSearchHit, term: string): boolean {
  const wanted = term.trim().toLowerCase().replace(/^#/, '').split('/')[0];
  if (!wanted || !hit.number) return false;
  const have = hit.number.toLowerCase().split('/')[0];
  return have === wanted || have.replace(/^0+/, '') === wanted.replace(/^0+/, '');
}

const MAX_HITS = 24;

export async function searchShowCatalog(
  game: show.ShowGame,
  term: string
): Promise<ShowSearchHit[]> {
  const trimmed = term.trim();
  if (trimmed.length < 2) return [];
  // "Umbreon 215": search the name, then keep the matching number first.
  const numberPart = /(?:^|\s)#?([A-Za-z]{0,3}\d{1,3}[A-Za-z0-9-]*)(?:\/\d+)?$/.exec(trimmed);
  const namePart = numberPart ? trimmed.slice(0, numberPart.index).trim() : trimmed;
  const query = namePart.length >= 2 ? namePart : trimmed;

  let hits: ShowSearchHit[];
  if (game === 'onepiece') {
    const cards = await onePieceApi.searchCards(query);
    hits = cards.map((card) => ({
      game,
      cardId: card.id,
      name: card.name,
      number: card.number ?? null,
      setId: card.set?.id ?? null,
      setName: card.set?.name ?? null,
      images: card.images ?? null,
      language: null,
    }));
  } else {
    const cards = await pokemonApi.searchCards(query, undefined, 60, 'all');
    hits = cards.map((card) => ({
      game,
      cardId: card.id,
      name: card.name,
      number: card.number ?? null,
      setId: card.set?.id ?? null,
      setName: card.set?.name ?? null,
      images: card.images ?? null,
      language: (card as { language?: string }).language ?? null,
    }));
  }
  if (numberPart && namePart.length >= 2) {
    const wanted = numberPart[1];
    const exact = hits.filter((hit) => matchesNumber(hit, wanted));
    if (exact.length > 0) hits = [...exact, ...hits.filter((hit) => !exact.includes(hit))];
  }
  return hits.slice(0, MAX_HITS);
}
