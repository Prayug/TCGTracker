import type { Database } from 'sqlite3';
import { pricing } from '@tcgtracker/shared';
import { allDbRows } from '../utils/dbAsync';
import { getCardQuotes, defaultCutoff, type QuoteClock } from '../pricing/quoteService';
import type { ParserVocabulary } from './parser';
import type {
  Candidate,
  OwnedCopy,
  PaletteColour,
  PlanBasis,
  PlanConstraints,
  Treatment,
} from './types';

/**
 * Reads planner candidates from the local catalog (real catalog ids only),
 * prices them through the shared quote resolver and attaches the owner's
 * free vault copies. Images are the catalog's own (local or permitted) URLs;
 * nothing here calls a provider.
 */

const POKEMON_TYPE_COLOUR: Record<string, PaletteColour> = {
  Water: 'blue',
  Darkness: 'dark',
  Fire: 'red',
  Grass: 'green',
  Lightning: 'yellow',
  Psychic: 'purple',
  Fairy: 'pink',
  Metal: 'grey',
  Fighting: 'brown',
  Colorless: 'white',
  Dragon: 'gold',
};
const ONE_PIECE_COLOUR: Record<string, PaletteColour> = {
  Blue: 'blue',
  Black: 'dark',
  Red: 'red',
  Green: 'green',
  Yellow: 'yellow',
  Purple: 'purple',
};

const POOL_LIMIT = 400;

export interface OwnedLotInput {
  lotId: string;
  cardId: string;
  quantity: number;
}

export function parseTypes(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    // Older rows store a comma list.
  }
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

export function pokemonCharacter(name: string): string {
  return name
    .replace(/^(radiant|shining|dark|light)\s+/i, '')
    .replace(/\s+(vmax|vstar|v-union|v|ex|gx|break|lv\.x|prime|δ)$/i, '')
    .trim();
}

export function onePieceCharacter(name: string): string {
  return name.replace(/\s*[([].*$/, '').trim();
}

export function pokemonTreatments(rarity: string | null): Treatment[] {
  const r = (rarity ?? '').toLowerCase();
  const out: Treatment[] = [];
  if (/secret|hyper/.test(r)) out.push('secret');
  if (/rainbow/.test(r)) out.push('rainbow');
  if (/special (art|illustration)|illustration rare|alt/.test(r)) out.push('alt_art');
  if (/ultra|full art|trainer gallery/.test(r)) out.push('full_art');
  if (/holo|vmax|vstar|double rare|\bv\b|\bex\b/.test(r) || out.length) out.push('holo');
  return out;
}

export function onePieceTreatments(
  rarity: string | null,
  number: string,
  name: string
): Treatment[] {
  const r = (rarity ?? '').toUpperCase();
  const out: Treatment[] = [];
  if (r === 'SEC') out.push('secret');
  if (r === 'L') out.push('leader');
  if (/_p\d+$/i.test(number) || /\((parallel|manga)/i.test(name)) out.push('parallel');
  if (r === 'SR' || r === 'SEC' || out.includes('parallel')) out.push('holo');
  return out;
}

export function numberSort(number: string): number {
  const parallel = /_p(\d+)$/i.exec(number);
  const digits = /(\d+)(?!.*\d)/.exec(number.replace(/_p\d+$/i, ''));
  return (digits ? Number(digits[1]) : 0) + (parallel ? Number(parallel[1]) / 10 : 0);
}

interface PokemonRow {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  cardNumber: string | null;
  rarity: string | null;
  types: string | null;
  language: string | null;
  matchName: string | null;
  image: string | null;
}

interface OnePieceRow {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  number: string;
  rarity: string | null;
  cardColor: string | null;
  subTypes: string | null;
  image: string | null;
}

/** "Straw Hat Crew/Supernovas" → ["Straw Hat Crew", "Supernovas"]. */
export function splitCrews(subTypes: string | null): string[] {
  return (subTypes ?? '')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
}

type Bare = Omit<Candidate, 'priceCents' | 'quote' | 'owned'>;

function fromPokemon(row: PokemonRow): Bare {
  const types = parseTypes(row.types);
  const language = row.language ?? 'en';
  const characterSource = language === 'ja' && row.matchName ? row.matchName : row.cardName;
  return {
    cardId: row.cardId,
    game: 'pokemon',
    language,
    name: row.cardName,
    character: pokemonCharacter(characterSource),
    setId: row.setId,
    setName: row.setName,
    number: row.cardNumber ?? '',
    numberSort: numberSort(row.cardNumber ?? ''),
    rarity: row.rarity,
    treatments: pokemonTreatments(row.rarity),
    colours: types.map((t) => POKEMON_TYPE_COLOUR[t]).filter((c): c is PaletteColour => !!c),
    types,
    crews: [],
    image: row.image,
  };
}

function fromOnePiece(row: OnePieceRow): Bare {
  const colours = (row.cardColor ?? '')
    .split(/[/,]/)
    .map((c) => ONE_PIECE_COLOUR[c.trim()])
    .filter((c): c is PaletteColour => !!c);
  return {
    cardId: row.cardId,
    game: 'onepiece',
    language: 'en',
    name: row.cardName,
    character: onePieceCharacter(row.cardName),
    setId: row.setId,
    setName: row.setName,
    number: row.number,
    numberSort: numberSort(row.number),
    rarity: row.rarity,
    treatments: onePieceTreatments(row.rarity, row.number, row.cardName),
    colours,
    types: row.cardColor ? row.cardColor.split(/[/,]/).map((c) => c.trim()) : [],
    crews: splitCrews(row.subTypes),
    image: row.image,
  };
}

const POKEMON_SELECT = `SELECT cardId, cardName, setId, setName, cardNumber, rarity, types, language, matchName,
  COALESCE(imageSmall, imageLarge) AS image FROM catalog_cards`;
const ONE_PIECE_SELECT = `SELECT catalogId AS cardId, cardName, setId, setName, cardSetId AS number, rarity, cardColor,
  subTypes, imageUrl AS image FROM onepiece_catalog`;

const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

/** Catalog rows for the hard filters (and the palette, which a card must touch). */
export async function loadCatalogRows(
  db: Database,
  constraints: PlanConstraints,
  extraIds: string[]
): Promise<Bare[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const isPokemon = constraints.game === 'pokemon';
  if (isPokemon && constraints.language) {
    where.push('language = ?');
    params.push(constraints.language);
  }
  if (constraints.sets.length) {
    where.push(`setId IN (${marks(constraints.sets.length)})`);
    params.push(...constraints.sets);
  }
  if (constraints.excludeSets.length) {
    where.push(`setId NOT IN (${marks(constraints.excludeSets.length)})`);
    params.push(...constraints.excludeSets);
  }
  if (isPokemon && constraints.types.length) {
    where.push(`(${constraints.types.map(() => 'types LIKE ?').join(' OR ')})`);
    params.push(...constraints.types.map((t) => `%${t}%`));
  }
  if (!isPokemon && constraints.crews.length) {
    where.push(`(${constraints.crews.map(() => 'subTypes LIKE ?').join(' OR ')})`);
    params.push(...constraints.crews.map((c) => `%${c}%`));
  }
  if (constraints.palette.length) {
    const table = isPokemon ? POKEMON_TYPE_COLOUR : ONE_PIECE_COLOUR;
    const words = Object.keys(table).filter((k) => constraints.palette.includes(table[k]));
    if (words.length === 0) return [];
    const column = isPokemon ? 'types' : 'cardColor';
    where.push(`(${words.map(() => `${column} LIKE ?`).join(' OR ')})`);
    params.push(...words.map((w) => `%${w}%`));
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const select = isPokemon ? POKEMON_SELECT : ONE_PIECE_SELECT;
  const order = isPokemon ? 'ORDER BY setId DESC, cardId' : 'ORDER BY setId DESC, catalogId';
  const rows = await allDbRows<PokemonRow & OnePieceRow>(
    db,
    `${select}${clause} ${order} LIMIT ${POOL_LIMIT}`,
    params
  );
  const byId = new Map<string, Bare>();
  for (const row of rows) byId.set(row.cardId, isPokemon ? fromPokemon(row) : fromOnePiece(row));

  // Featured characters and owned copies join the pool even past the limit.
  const characterRows: Array<PokemonRow & OnePieceRow> = [];
  for (const name of constraints.characters) {
    const nameWhere = where.concat(
      isPokemon ? '(cardName LIKE ? OR matchName LIKE ?)' : 'cardName LIKE ?'
    );
    const nameParams = params.concat(isPokemon ? [`%${name}%`, `%${name}%`] : [`%${name}%`]);
    characterRows.push(
      ...(await allDbRows<PokemonRow & OnePieceRow>(
        db,
        `${select} WHERE ${nameWhere.join(' AND ')} ${order} LIMIT 60`,
        nameParams
      ))
    );
  }
  for (const row of characterRows) {
    if (!byId.has(row.cardId))
      byId.set(row.cardId, isPokemon ? fromPokemon(row) : fromOnePiece(row));
  }
  const missing = extraIds.filter((cardId) => !byId.has(cardId));
  for (const bare of await loadCardsById(db, constraints.game, missing))
    byId.set(bare.cardId, bare);
  return Array.from(byId.values());
}

export async function loadCardsById(
  db: Database,
  game: 'pokemon' | 'onepiece',
  ids: string[]
): Promise<Bare[]> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return [];
  const out: Bare[] = [];
  for (let i = 0; i < unique.length; i += 400) {
    const batch = unique.slice(i, i + 400);
    if (game === 'pokemon') {
      const rows = await allDbRows<PokemonRow>(
        db,
        `${POKEMON_SELECT} WHERE cardId IN (${marks(batch.length)})`,
        batch
      );
      out.push(...rows.map(fromPokemon));
    } else {
      const rows = await allDbRows<OnePieceRow>(
        db,
        `${ONE_PIECE_SELECT} WHERE catalogId IN (${marks(batch.length)})`,
        batch
      );
      out.push(...rows.map(fromOnePiece));
    }
  }
  return out;
}

/** Free copies per card: held quantity minus copies already in a pocket elsewhere. */
export async function loadOwnedCopies(
  db: Database,
  userId: number | null,
  game: 'pokemon' | 'onepiece',
  guestLots: OwnedLotInput[] | undefined
): Promise<Map<string, OwnedCopy[]>> {
  const out = new Map<string, OwnedCopy[]>();
  const add = (cardId: string, copy: OwnedCopy) => {
    if (copy.available <= 0) return;
    const list = out.get(cardId);
    if (list) list.push(copy);
    else out.set(cardId, [copy]);
  };
  if (userId) {
    const rows = await allDbRows<{
      lot_id: string;
      card_id: string;
      quantity: number;
      placed: number;
    }>(
      db,
      `SELECT l.lot_id, l.card_id, l.quantity,
              (SELECT COUNT(*) FROM vault_lot_links k
                WHERE k.user_id = l.user_id AND k.lot_id = l.lot_id
                  AND k.kind = 'binder_pocket' AND k.removed_at IS NULL) AS placed
         FROM vault_lots l
        WHERE l.user_id = ? AND l.game = ? AND l.deleted_at IS NULL AND l.quantity > 0
        ORDER BY l.lot_id`,
      [userId, game]
    );
    for (const row of rows)
      add(row.card_id, { lotId: row.lot_id, available: row.quantity - row.placed });
    return out;
  }
  for (const lot of [...(guestLots ?? [])].sort((a, b) => (a.lotId < b.lotId ? -1 : 1))) {
    add(lot.cardId, { lotId: lot.lotId, available: lot.quantity });
  }
  return out;
}

export interface PricedCandidates {
  candidates: Candidate[];
  basis: PlanBasis;
}

/** Prices candidates through the shared resolver at one cutoff (market mark, raw near mint). */
export async function priceCandidates(
  bare: Bare[],
  owned: Map<string, OwnedCopy[]>,
  clock: QuoteClock
): Promise<PricedCandidates> {
  const cutoff = defaultCutoff(clock);
  const quotes = await getCardQuotes(
    bare.map((b) => ({ game: b.game, cardId: b.cardId, purpose: 'market_mark' as const })),
    clock,
    cutoff
  );
  let snapshotId: string | null = null;
  const candidates = bare.map((b, i): Candidate => {
    const result = quotes[i];
    const quote = result?.quote ?? null;
    if (quote?.snapshotId && !snapshotId) snapshotId = quote.snapshotId;
    const amount = quote && quote.status === 'resolved' ? quote.amount : null;
    const priceCents =
      amount && amount.currency === 'USD' && amount.scale === 2 ? amount.minor : null;
    return {
      ...b,
      priceCents,
      quote: result
        ? {
            purpose: 'market_mark',
            kind: quote?.basis?.kind ?? null,
            feed: quote?.basis?.feed ?? null,
            observedDay: quote?.freshness?.observedDay ?? null,
            traceRef: quote?.traceRef ?? '',
            line: result.receipt.line.text,
          }
        : null,
      owned: owned.get(b.cardId) ?? [],
    };
  });
  return {
    candidates,
    basis: {
      purpose: 'market_mark',
      label: 'Market mark, raw near mint',
      cutoffDay: cutoff,
      pricedAt: clock.now().toISOString(),
      snapshotId,
      policyVersion: pricing.QUOTE_POLICY_VERSION,
    },
  };
}

let vocabularyCache: { at: number; value: ParserVocabulary } | null = null;

/** Set names and character names for the parser, cached for ten minutes. */
export async function loadVocabulary(db: Database, clock: QuoteClock): Promise<ParserVocabulary> {
  const now = clock.now().getTime();
  if (vocabularyCache && now - vocabularyCache.at < 10 * 60 * 1000) return vocabularyCache.value;
  const [pokemonSets, onePieceSets, pokemonNames, onePieceNames, subTypes] = await Promise.all([
    allDbRows<{ setId: string; setName: string }>(
      db,
      'SELECT DISTINCT setId, setName FROM catalog_cards ORDER BY setId'
    ),
    allDbRows<{ setId: string; setName: string }>(
      db,
      'SELECT DISTINCT setId, setName FROM onepiece_catalog ORDER BY setId'
    ),
    allDbRows<{ name: string; matchName: string | null; language: string }>(
      db,
      'SELECT DISTINCT cardName AS name, matchName, language FROM catalog_cards'
    ),
    allDbRows<{ name: string }>(db, 'SELECT DISTINCT cardName AS name FROM onepiece_catalog'),
    allDbRows<{ subTypes: string | null }>(
      db,
      'SELECT DISTINCT subTypes FROM onepiece_catalog WHERE subTypes IS NOT NULL'
    ),
  ]);
  const crews = new Set<string>();
  for (const row of subTypes) for (const crew of splitCrews(row.subTypes)) crews.add(crew);
  const characters = new Map<string, 'pokemon' | 'onepiece'>();
  for (const row of pokemonNames) {
    const source = row.language === 'ja' && row.matchName ? row.matchName : row.name;
    const name = pokemonCharacter(source);
    if (name.length >= 3 && /^[\x20-\x7e]+$/.test(name)) characters.set(name, 'pokemon');
  }
  for (const row of onePieceNames) {
    const name = onePieceCharacter(row.name);
    if (name.length >= 3 && !characters.has(name)) characters.set(name, 'onepiece');
  }
  const value: ParserVocabulary = {
    sets: [
      ...pokemonSets.map((s) => ({ id: s.setId, name: s.setName, game: 'pokemon' as const })),
      ...onePieceSets.map((s) => ({ id: s.setId, name: s.setName, game: 'onepiece' as const })),
    ],
    characters: Array.from(characters.entries()).map(([name, game]) => ({ name, game })),
    crews: Array.from(crews).sort(),
  };
  vocabularyCache = { at: now, value };
  return value;
}

export function resetVocabularyCache(): void {
  vocabularyCache = null;
}
