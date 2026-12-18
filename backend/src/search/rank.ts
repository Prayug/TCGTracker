import { numberKey, searchKey, searchWords } from './normalize';
import type { SearchQuery } from './query';

/**
 * Ranking for catalog search. A hit's score orders matches (higher is closer);
 * `identity` marks a match that names the exact print (its id, its name with its
 * number, its set with its number, a One Piece code), which leads every sort.
 *
 * Score bands:
 *   1000 exact id or image id · 900 One Piece card number
 *   +500 the printed number asked for · 400 name exact · 300 name prefix
 *   200 name contains the query · 150 every word in the name · 100 words split
 *   between name and set · 120 set name exact or set id · 90 set name contains
 *   80 One Piece crew or type · 60 a bare number found in a name or set name
 */
export interface SearchHit {
  id: string;
  score: number;
  identity: boolean;
  /**
   * The words were found apart (in any order, or split between name and set).
   * Loose matches are listed only when nothing matched a name or set directly.
   */
  loose?: boolean;
}

export interface PokemonSearchEntry {
  id: string;
  idKey: string;
  language: string;
  nameKey: string;
  matchKey: string;
  nameWords: string[];
  setKey: string;
  setId: string;
  number: string;
  /** Rarity words ("rare secret"), read only to favour prints a descriptor names. */
  rarityKey: string;
}

export interface OnePieceSearchEntry {
  id: string;
  cardSetId: string;
  cardImageId: string;
  nameKey: string;
  nameWords: string[];
  setKey: string;
  setId: string;
  subTypesKey: string;
  rarityKey: string;
}

export function toPokemonSearchEntry(row: {
  cardId: string;
  cardName: string | null;
  matchName?: string | null;
  setId: string | null;
  setName: string | null;
  cardNumber: string | null;
  language?: string | null;
  rarity?: string | null;
}): PokemonSearchEntry {
  const nameKey = searchKey(row.cardName);
  const matchKey = searchKey(row.matchName);
  return {
    id: row.cardId,
    idKey: row.cardId.toLowerCase(),
    language: row.language || 'en',
    nameKey,
    matchKey: matchKey === nameKey ? '' : matchKey,
    nameWords: [...searchWords(row.cardName), ...searchWords(row.matchName)],
    setKey: searchKey(row.setName),
    setId: (row.setId ?? '').toLowerCase(),
    number: numberKey(row.cardNumber),
    rarityKey: searchWords(row.rarity).join(' '),
  };
}

export function toOnePieceSearchEntry(card: {
  id: string;
  cardSetId: string;
  cardImageId: string;
  name: string;
  setId: string;
  setName: string;
  subTypes?: string | null;
  rarity?: string | null;
}): OnePieceSearchEntry {
  return {
    id: card.id,
    cardSetId: card.cardSetId.toUpperCase(),
    cardImageId: card.cardImageId.toUpperCase(),
    nameKey: searchKey(card.name),
    nameWords: searchWords(card.name),
    setKey: searchKey(card.setName),
    setId: card.setId.toUpperCase(),
    subTypesKey: searchKey(card.subTypes),
    rarityKey: searchWords(card.rarity).join(' '),
  };
}

/**
 * Try the query as typed, then without its descriptor words. A relaxed match
 * ranks just under a full one; a descriptor found in the print's rarity
 * ("secret" for a Rare Secret, "sec" for SEC) lifts that print above its namesakes.
 */
function withRelaxed<E extends { rarityKey: string }>(
  q: SearchQuery,
  e: E,
  score: (query: SearchQuery, entry: E) => SearchHit | null
): SearchHit | null {
  const strict = score(q, e);
  if (strict || !q.relaxed) return strict;
  const relaxed = score(q.relaxed, e);
  if (!relaxed) return null;
  const rarityWords = e.rarityKey.split(' ');
  const named = q.descriptors.some((w) => rarityWords.includes(w));
  return { ...relaxed, score: relaxed.score - 5 + (named ? 15 : 0) };
}

/** How closely the name words match a name: 400 exact, 300 prefix, 200 contains, 150 all words. */
function nameScore(q: SearchQuery, keys: string[], words: string[]): number {
  if (!q.nameKey) return 0;
  if (keys.some((k) => k === q.nameKey)) return 400;
  if (keys.some((k) => k.startsWith(q.nameKey))) return 300;
  if (keys.some((k) => k.includes(q.nameKey))) return 200;
  const inName = (w: string) =>
    keys.some((k) => k.includes(w)) || words.some((nw) => nw.startsWith(w));
  return q.words.every(inName) ? 150 : 0;
}

export function scorePokemonEntry(q: SearchQuery, e: PokemonSearchEntry): SearchHit | null {
  return withRelaxed(q, e, scorePokemonOrCode);
}

/**
 * The query as typed, else with its letter-prefixed word read as the printed
 * number ("Pikachu TG05"). The second reading only answers for the print that
 * carries that number, so a set id typed with a name ("pikachu sv2") keeps its
 * set matches instead of being outranked by every namesake.
 */
function scorePokemonOrCode(q: SearchQuery, e: PokemonSearchEntry): SearchHit | null {
  const typed = scorePokemonStrict(q, e);
  if (typed || !q.coded || q.coded.number !== e.number) return typed;
  return scorePokemonStrict(q.coded, e);
}

export function scoreOnePieceEntry(q: SearchQuery, e: OnePieceSearchEntry): SearchHit | null {
  return withRelaxed(q, e, scoreOnePieceStrict);
}

function scorePokemonStrict(q: SearchQuery, e: PokemonSearchEntry): SearchHit | null {
  if (!q.raw) return null;
  if (e.idKey === q.raw.toLowerCase()) return { id: e.id, score: 1000, identity: true };

  const keys = e.matchKey ? [e.nameKey, e.matchKey] : [e.nameKey];
  const numberMatch = q.number != null && e.number === q.number;
  let base = nameScore(q, keys, e.nameWords);
  let named = base > 0;
  let loose = base === 150;

  if (!named && q.words.length > 0) {
    // Words may be split between the name and the set ("charizard base", "sv2a 201").
    const inName = (w: string) => keys.some((k) => k.includes(w));
    const inSet = (w: string) => e.setKey.includes(w) || e.setId === w;
    if (!q.words.every((w) => inName(w) || inSet(w))) return null;
    named = q.words.some(inName);
    loose = named;
    if (named) base = 100;
    else if (e.setKey === q.nameKey || q.words.includes(e.setId)) base = 120;
    else base = 90;
  }

  if (q.number != null) {
    if (numberMatch) {
      // A number with a name or a set names one print; a bare number does not.
      return { id: e.id, score: base + 500, identity: q.words.length > 0 };
    }
    if (q.words.length === 0) {
      // "151" alone: a set or a name that carries the digits.
      const digits = q.raw.replace(/\D/g, '');
      return digits && (e.setKey.includes(digits) || e.nameKey.includes(digits))
        ? { id: e.id, score: 60, identity: false }
        : null;
    }
  }
  if (base === 0) return null;
  return loose
    ? { id: e.id, score: base, identity: false, loose }
    : { id: e.id, score: base, identity: false };
}

function scoreOnePieceStrict(q: SearchQuery, e: OnePieceSearchEntry): SearchHit | null {
  if (!q.raw) return null;
  if (q.opImageId) {
    return e.cardImageId === q.opImageId ? { id: e.id, score: 1000, identity: true } : null;
  }
  if (q.opNumber) {
    if (e.cardSetId !== q.opNumber) return null;
    // Every art of the number is the print asked for; the base art leads its parallels.
    return { id: e.id, score: e.cardImageId === e.cardSetId ? 905 : 900, identity: true };
  }
  if (q.opSet && !e.cardSetId.startsWith(`${q.opSet}-`)) return null;

  let score = nameScore(q, [e.nameKey], e.nameWords);
  if (score === 0 && q.words.length > 0) {
    const inName = (w: string) => e.nameKey.includes(w);
    const inSet = (w: string) => e.setKey.includes(w);
    const inCrew = (w: string) => e.subTypesKey.includes(w);
    if (!q.words.every((w) => inName(w) || inSet(w) || inCrew(w))) return null;
    score = q.words.some(inName) ? 100 : q.words.some(inSet) ? 90 : 80;
  }
  if (q.number != null) {
    const own = numberKey(e.cardSetId.split('-').pop());
    if (own !== q.number)
      return q.words.length > 0 && score > 0 ? { id: e.id, score, identity: false } : null;
    score += 500;
  }
  if (q.opSet) score += 50;
  if (score === 0) return null;
  // Base art before its parallels when the score ties.
  if (e.cardImageId === e.cardSetId) score += 5;
  return { id: e.id, score, identity: false };
}

/** Highest score first, identity matches before everything; ties keep catalog id order. */
export function compareHits(a: SearchHit, b: SearchHit): number {
  if (a.identity !== b.identity) return a.identity ? -1 : 1;
  return b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
