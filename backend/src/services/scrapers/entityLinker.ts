/**
 * Ties a scraped item to the thing it is about.
 *
 * An item is linked to one card only when its text names that card exactly
 * and unambiguously (name plus set, or name plus collector number). A bare
 * character name stays a character-level item that applies to every card of
 * that character. An item that names nothing stays market-level and is never
 * pinned to an arbitrary card.
 */
import type { EntityType, LinkedSignal } from './signalHygiene';
import type { ScrapedSignal } from './types';

export interface CatalogCard {
  cardId: string;
  cardName: string;
  setName: string;
  cardNumber: string | null;
}

export interface EntityCatalog {
  /** Every set name on file. */
  sets: string[];
  /** Cards whose name equals `name`, ignoring case, optionally within one set. */
  findCards(name: string, setName: string | null): Promise<CatalogCard[]>;
}

/** Characters collectors follow by name across many printings. */
export const TRACKED_CHARACTERS = [
  'Charizard',
  'Pikachu',
  'Mewtwo',
  'Mew',
  'Lugia',
  'Umbreon',
  'Espeon',
  'Sylveon',
  'Eevee',
  'Rayquaza',
  'Arceus',
  'Giratina',
  'Palkia',
  'Dialga',
  'Darkrai',
  'Gengar',
  'Greninja',
  'Lucario',
  'Gardevoir',
  'Blastoise',
  'Venusaur',
  'Snorlax',
  'Dragonite',
  'Gyarados',
  'Celebi',
  'Latias',
  'Latios',
  'Zekrom',
  'Reshiram',
  'Luffy',
  'Zoro',
  'Nami',
  'Sanji',
  'Shanks',
  'Yamato',
  'Kaido',
  'Nico Robin',
  'Boa Hancock',
  'Trafalgar Law',
] as const;

const NAME_SUFFIX = /^\s+(vmax|vstar|v-union|gx|ex|v)\b/i;
/** Set names too generic to recognise from running text. */
const GENERIC_SET_NAMES = new Set(['base', 'promo', 'promos', 'gym', 'legends', 'energy', 'gold']);

export function normalizeName(text: string): string {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(' ');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findPhrase(text: string, phrase: string): RegExpExecArray | null {
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(phrase).replace(/\\?\s+/g, '[\\s.\\-]+')}(?![\\p{L}\\p{N}])`,
    'iu'
  );
  return pattern.exec(text);
}

function findSet(text: string, sets: string[]): string | null {
  const candidates = sets
    .filter((name) => {
      const normalized = normalizeName(name);
      return normalized.length >= 5 && !GENERIC_SET_NAMES.has(normalized);
    })
    .sort((a, b) => b.length - a.length);
  for (const name of candidates) {
    if (findPhrase(text, name)) return name;
  }
  return null;
}

function findCharacter(text: string): { character: string; phrase: string } | null {
  // Longest first so "Mewtwo" is never read as "Mew".
  const names = [...TRACKED_CHARACTERS].sort((a, b) => b.length - a.length);
  for (const character of names) {
    const match = findPhrase(text, character);
    if (!match) continue;
    const suffix = NAME_SUFFIX.exec(text.slice(match.index + match[0].length));
    return { character, phrase: suffix ? `${character} ${suffix[1]}` : character };
  }
  return null;
}

function link(
  signal: ScrapedSignal,
  entityType: EntityType,
  entityKey: string,
  fields: Pick<ScrapedSignal, 'cardId' | 'cardName' | 'setName'>
): LinkedSignal {
  return {
    ...signal,
    cardId: fields.cardId,
    cardName: fields.cardName,
    setName: fields.setName,
    entityType,
    entityKey,
  };
}

export async function linkSignal(
  signal: ScrapedSignal,
  catalog: EntityCatalog
): Promise<LinkedSignal> {
  const text = `${signal.title} ${signal.summary ?? ''}`;
  const set =
    (signal.setName &&
      catalog.sets.find((name) => normalizeName(name) === normalizeName(signal.setName!))) ||
    findSet(text, catalog.sets);

  // A release is about the set itself, even when the headline names a mascot.
  if (signal.sourceType === 'set_release') {
    const name = set || signal.setName?.trim();
    return name
      ? link(signal, 'set', `set:${normalizeName(name)}`, { setName: name })
      : link(signal, 'market', 'market', {});
  }

  const named = findCharacter(text);
  if (named) {
    const collectorNumber = /(?<![\d/])(\d{1,3})\s?\/\s?\d{1,3}(?![\d/])/.exec(text)?.[1] ?? null;
    let cards = await catalog.findCards(named.phrase, set || null);
    if (collectorNumber) {
      // A number that matches no candidate means a print we do not hold was
      // meant (a secret rare of the same name, say), not the one we do.
      const wanted = collectorNumber.replace(/^0+/, '');
      cards = cards.filter((card) => card.cardNumber?.replace(/^0+/, '') === wanted);
    }
    // One exact match, anchored by a set or a number, is a card. Anything
    // looser would be a guess about which printing was meant.
    if (cards.length === 1 && (set || collectorNumber)) {
      const card = cards[0];
      return link(signal, 'card', `card:${card.cardId}`, {
        cardId: card.cardId,
        cardName: card.cardName,
        setName: card.setName,
      });
    }
    return link(signal, 'character', `character:${normalizeName(named.character)}`, {
      cardName: named.character,
      setName: set || undefined,
    });
  }

  if (set) return link(signal, 'set', `set:${normalizeName(set)}`, { setName: set });
  return link(signal, 'market', 'market', {});
}
