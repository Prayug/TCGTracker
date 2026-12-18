/**
 * Synthetic catalog and price data for running the app with no market snapshot.
 *
 * Everything here is invented. Card identities follow the real numbering so
 * the app's routes and search behave as they do on real data, but every price,
 * sale count and population figure comes from a seeded generator and means
 * nothing. The output is a pure function of `asOf`: no clock, no Math.random.
 */

export const SEED_AS_OF = '2026-12-18';
export const SEED_HISTORY_DAYS = 130;
const STAMP_TIME = '09:00:00';

// ---------------------------------------------------------------- randomness

const hashString = (value: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
};

/** mulberry32: a small deterministic generator, seeded per series by name. */
const rng = (seedKey: string): (() => number) => {
  let a = hashString(seedKey);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const cents = (value: number): number => Math.max(1, Math.round(value * 100)) / 100;

// --------------------------------------------------------------------- dates

export const addDays = (isoDate: string, days: number): string => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const historyDates = (asOf: string, days: number): string[] =>
  Array.from({ length: days }, (_, i) => addDays(asOf, i - (days - 1)));

// -------------------------------------------------------------------- series

export type SeriesShape = 'walk' | 'flat' | 'single' | 'none' | 'gappy' | 'outage';

interface SeriesOptions {
  key: string;
  base: number;
  asOf: string;
  days?: number;
  shape?: SeriesShape;
  /** Forces a direction; otherwise it is drawn from the key. */
  trend?: number;
}

export interface SeriesPoint {
  date: string;
  price: number;
}

/**
 * A daily series ending at `base` on `asOf`. Roughly four series in ten trend
 * over their last 30 days (half up, half down) so the mover and money-flow
 * endpoints have both risers and fallers; the rest drift. Moves are gradual:
 * the mover quality rules reject single-day cliffs.
 */
export function priceSeries(options: SeriesOptions): SeriesPoint[] {
  const { key, base, asOf } = options;
  const shape = options.shape ?? 'walk';
  const days = options.days ?? SEED_HISTORY_DAYS;
  if (shape === 'none') return [];
  if (shape === 'single') return [{ date: asOf, price: cents(base) }];
  const dates = historyDates(asOf, days);
  if (shape === 'flat') return dates.map((date) => ({ date, price: cents(base) }));

  const next = rng(`series:${key}`);
  const bucket = hashString(`trend:${key}`) % 10;
  const recent =
    options.trend ??
    (bucket <= 1
      ? 0.004 + next() * 0.008
      : bucket <= 3
        ? -(0.004 + next() * 0.007)
        : (next() - 0.5) * 0.002);
  const slow = bucket === 4 ? 0.002 : bucket === 5 ? -0.002 : 0;

  // Walk backwards from the final price so `base` is what the card costs today.
  const logs: number[] = new Array(days).fill(0);
  for (let i = days - 2; i >= 0; i--) {
    const daysBack = days - 1 - i;
    const drift = (daysBack <= 30 ? recent : 0) + slow;
    const noise = (next() - 0.5) * 0.024;
    logs[i] = logs[i + 1] - drift - noise;
  }
  const points = dates.map((date, i) => ({ date, price: cents(base * Math.exp(logs[i])) }));

  if (shape === 'gappy') {
    const skip = rng(`gaps:${key}`);
    return points.filter((_, i) => i === points.length - 1 || skip() > 0.18);
  }
  if (shape === 'outage') {
    // Nine consecutive missing days a month back, as a feed outage would leave.
    return points.filter((_, i) => i < days - 40 || i >= days - 31);
  }
  return points;
}

// -------------------------------------------------------------------- images

/**
 * Card image hosts are not reachable from an isolated machine, so each seeded
 * card carries a small inline picture that says what it is: a fixture
 * placeholder with the name, number and set. It is not card art.
 */
export function placeholderImage(name: string, number: string, setName: string): string {
  const safe = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').slice(0, 26);
  const hue = hashString(`${setName}:${number}`) % 360;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 245 342" width="245" height="342">` +
    `<rect width="245" height="342" rx="12" fill="hsl(${hue},28%,22%)"/>` +
    `<rect x="14" y="44" width="217" height="150" rx="6" fill="hsl(${hue},32%,34%)"/>` +
    `<text x="122" y="30" font-family="sans-serif" font-size="15" fill="#fff" text-anchor="middle">${safe(name)}</text>` +
    `<text x="122" y="126" font-family="sans-serif" font-size="30" fill="#fff" text-anchor="middle" opacity=".85">${safe(number)}</text>` +
    `<text x="122" y="232" font-family="sans-serif" font-size="13" fill="#fff" text-anchor="middle">${safe(setName)}</text>` +
    `<text x="122" y="318" font-family="sans-serif" font-size="11" fill="#fff" text-anchor="middle" opacity=".7">Fixture placeholder</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// ------------------------------------------------------------------- Pokemon

export interface SeedFinish {
  variantKey: string;
  /** The provider's finish label, stored on each price row. */
  subTypeName: string;
  base: number;
  shape: SeriesShape;
}

export interface SeedPokemonCard {
  cardId: string;
  name: string;
  matchName: string;
  language: 'en' | 'ja';
  setId: string;
  setName: string;
  releaseDate: string;
  number: string;
  rarity: string;
  types: string[];
  productId: number;
  finishes: SeedFinish[];
  /** Graded guide for one finish: PSA 10 as a multiple of raw. */
  graded?: { variantKey: string; psa10Multiple: number; population: number };
}

const FINISH_LABEL: Record<string, string> = {
  normal: 'Normal',
  holofoil: 'Holofoil',
  reverseHolofoil: 'Reverse Holofoil',
  '1stEditionHolofoil': '1st Edition Holofoil',
  unlimitedHolofoil: 'Unlimited Holofoil',
  '1stEdition': '1st Edition',
  unlimited: 'Unlimited',
};

const finish = (variantKey: string, base: number, shape: SeriesShape = 'walk'): SeedFinish => ({
  variantKey,
  subTypeName: FINISH_LABEL[variantKey] ?? variantKey,
  base,
  shape,
});

const SWSH7_POOL: Array<[string, string]> = [
  ['Pinsir', 'Grass'],
  ['Hoppip', 'Grass'],
  ['Leafeon', 'Grass'],
  ['Flareon', 'Fire'],
  ['Entei', 'Fire'],
  ['Volcarona', 'Fire'],
  ['Gyarados', 'Water'],
  ['Vaporeon', 'Water'],
  ['Suicune', 'Water'],
  ['Glaceon', 'Water'],
  ['Jolteon', 'Lightning'],
  ['Raikou', 'Lightning'],
  ['Dracozolt', 'Lightning'],
  ['Espeon', 'Psychic'],
  ['Sylveon', 'Psychic'],
  ['Golurk', 'Psychic'],
  ['Medicham', 'Fighting'],
  ['Lycanroc', 'Fighting'],
  ['Umbreon', 'Darkness'],
  ['Garbodor', 'Darkness'],
  ['Altaria', 'Dragon'],
  ['Rayquaza', 'Dragon'],
  ['Duraludon', 'Dragon'],
  ['Dragonite', 'Dragon'],
  ['Noivern', 'Dragon'],
  ['Eevee', 'Colorless'],
  ['Smeargle', 'Colorless'],
  ['Swablu', 'Colorless'],
];

const SWSH7_TRAINERS = [
  'Aroma Lady',
  'Boost Shake',
  'Copycat',
  'Crystal Cave',
  'Digging Gloves',
  'Dream Ball',
  'Elemental Badge',
  'Full Face Guard',
  'Gordie',
  'Lucky Ice Pop',
  'Raihan',
  'Rapid Strike Scroll',
  'Rescue Carrier',
  'Ribbon Badge',
  'Rubber Gloves',
  'Shopping Center',
  'Snow Leaf Badge',
  'Spirit Mask',
  'Stormy Mountains',
  'Switching Cups',
  'Toy Catcher',
  'Zinnia’s Resolve',
];

/** Numbers collectors know, so search and the research page read naturally. */
const SWSH7_NAMED: Record<number, { name: string; rarity: string; type: string; base: number }> = {
  94: { name: 'Umbreon V', rarity: 'Rare Holo V', type: 'Darkness', base: 9.4 },
  95: { name: 'Umbreon VMAX', rarity: 'Rare Holo VMAX', type: 'Darkness', base: 31.5 },
  110: { name: 'Rayquaza V', rarity: 'Rare Holo V', type: 'Dragon', base: 7.8 },
  111: { name: 'Rayquaza VMAX', rarity: 'Rare Holo VMAX', type: 'Dragon', base: 24.1 },
  189: { name: 'Umbreon V', rarity: 'Rare Ultra', type: 'Darkness', base: 148 },
  194: { name: 'Rayquaza V', rarity: 'Rare Ultra', type: 'Dragon', base: 262 },
  205: { name: 'Leafeon VMAX', rarity: 'Rare Rainbow', type: 'Grass', base: 318 },
  209: { name: 'Glaceon VMAX', rarity: 'Rare Rainbow', type: 'Water', base: 274 },
  212: { name: 'Sylveon VMAX', rarity: 'Rare Rainbow', type: 'Psychic', base: 356 },
  215: { name: 'Umbreon VMAX', rarity: 'Rare Secret', type: 'Darkness', base: 1482 },
  218: { name: 'Rayquaza VMAX', rarity: 'Rare Secret', type: 'Dragon', base: 742 },
};

/** Series shapes the app has to handle, pinned to fixed Evolving Skies numbers. */
export const SWSH7_SPECIAL: Record<number, { shape: SeriesShape; why: string }> = {
  100: { shape: 'outage', why: 'nine consecutive days missing about a month back' },
  150: { shape: 'flat', why: 'the same price on every day' },
  151: { shape: 'single', why: 'one observation, on the latest date' },
  152: { shape: 'none', why: 'mapped print with no price at all' },
};

const SWSH7_TOTAL = 237;

function swsh7Cards(): SeedPokemonCard[] {
  const cards: SeedPokemonCard[] = [];
  for (let n = 1; n <= SWSH7_TOTAL; n++) {
    const number = String(n);
    const cardId = `swsh7-${n}`;
    const draw = rng(`card:${cardId}`);
    const named = SWSH7_NAMED[n];
    let name: string;
    let rarity: string;
    let type: string;
    let base: number;
    if (named) {
      ({ name, rarity, type, base } = named);
    } else if (n >= 219) {
      const [pokemon, pokemonType] = SWSH7_POOL[n % SWSH7_POOL.length];
      name = n >= 226 ? SWSH7_TRAINERS[n % SWSH7_TRAINERS.length] : `${pokemon} V`;
      type = n >= 226 ? 'Trainer' : pokemonType;
      rarity = 'Rare Secret';
      base = 11 + draw() * 38;
    } else if (n >= 204) {
      const [pokemon, pokemonType] = SWSH7_POOL[(n * 5) % SWSH7_POOL.length];
      name = `${pokemon} VMAX`;
      type = pokemonType;
      rarity = 'Rare Rainbow';
      base = 18 + draw() * 70;
    } else if (n >= 166) {
      const [pokemon, pokemonType] = SWSH7_POOL[(n * 3) % SWSH7_POOL.length];
      name = `${pokemon} V`;
      type = pokemonType;
      rarity = 'Rare Ultra';
      base = 9 + draw() * 60;
    } else if (n >= 144) {
      name = SWSH7_TRAINERS[(n - 144) % SWSH7_TRAINERS.length];
      type = 'Trainer';
      rarity = 'Uncommon';
      base = 0.12 + draw() * 0.6;
    } else {
      const [pokemon, pokemonType] = SWSH7_POOL[Math.floor(((n - 1) / 143) * SWSH7_POOL.length)];
      type = pokemonType;
      if (n % 14 === 3) {
        name = `${pokemon} V`;
        rarity = 'Rare Holo V';
        base = 1.4 + draw() * 6;
      } else if (n % 14 === 4) {
        name = `${pokemon} VMAX`;
        rarity = 'Rare Holo VMAX';
        base = 3 + draw() * 14;
      } else if (n % 10 === 0) {
        name = pokemon;
        rarity = 'Rare Holo';
        base = 0.4 + draw() * 2.4;
      } else if (n % 10 === 5) {
        name = pokemon;
        rarity = 'Rare';
        base = 0.2 + draw() * 0.9;
      } else {
        name = pokemon;
        rarity = n % 3 === 0 ? 'Uncommon' : 'Common';
        base = 0.05 + draw() * 0.3;
      }
    }

    const special = SWSH7_SPECIAL[n];
    const shape: SeriesShape =
      special?.shape ?? (hashString(`gap:${cardId}`) % 7 === 0 ? 'gappy' : 'walk');
    let finishes: SeedFinish[];
    if (rarity === 'Rare Holo') {
      finishes = [finish('holofoil', base, shape), finish('reverseHolofoil', base * 1.25, shape)];
    } else if (rarity === 'Common' || rarity === 'Uncommon' || rarity === 'Rare') {
      finishes = [
        finish('normal', base, shape),
        finish('reverseHolofoil', base * 1.8 + 0.1, shape),
      ];
    } else {
      finishes = [finish('holofoil', base, shape)];
    }
    // The print with no price keeps both finishes unpriced.
    if (special?.shape === 'none') finishes = finishes.map((f) => ({ ...f, shape: 'none' }));

    const card: SeedPokemonCard = {
      cardId,
      name,
      matchName: name,
      language: 'en',
      setId: 'swsh7',
      setName: 'Evolving Skies',
      releaseDate: '2021/08/27',
      number,
      rarity,
      types: type === 'Trainer' ? [] : [type],
      productId: 700000 + n,
      finishes,
    };
    if (base >= 100 || n === 95 || n === 111) {
      card.graded = {
        variantKey: 'holofoil',
        psa10Multiple: 1.7 + draw() * 1.1,
        population: Math.round(900 + draw() * 9000),
      };
    }
    cards.push(card);
  }
  return cards;
}

const BASE1: Array<[number, string, string, string, number]> = [
  [1, 'Alakazam', 'Rare Holo', 'Psychic', 62],
  [2, 'Blastoise', 'Rare Holo', 'Water', 188],
  [3, 'Chansey', 'Rare Holo', 'Colorless', 41],
  [4, 'Charizard', 'Rare Holo', 'Fire', 486],
  [5, 'Clefairy', 'Rare Holo', 'Colorless', 38],
  [6, 'Gyarados', 'Rare Holo', 'Water', 54],
  [15, 'Venusaur', 'Rare Holo', 'Grass', 142],
  [16, 'Zapdos', 'Rare Holo', 'Lightning', 47],
  [44, 'Bulbasaur', 'Common', 'Grass', 3.1],
  [46, 'Charmander', 'Common', 'Fire', 4.4],
  [58, 'Pikachu', 'Common', 'Lightning', 6.9],
  [63, 'Squirtle', 'Common', 'Water', 3.6],
];

function base1Cards(): SeedPokemonCard[] {
  return BASE1.map(([n, name, rarity, type, base]) => {
    const holo = rarity === 'Rare Holo';
    const card: SeedPokemonCard = {
      cardId: `base1-${n}`,
      name,
      matchName: name,
      language: 'en',
      setId: 'base1',
      setName: 'Base',
      releaseDate: '1999/01/09',
      number: String(n),
      rarity,
      types: [type],
      productId: 100000 + n,
      // Unlimited is the common print; first edition carries the premium.
      finishes: holo
        ? [
            finish('holofoil', base),
            finish('unlimitedHolofoil', base),
            finish('1stEditionHolofoil', base * (n === 4 ? 14 : 6)),
          ]
        : [finish('unlimited', base), finish('1stEdition', base * 4)],
    };
    if (holo) {
      card.graded = {
        variantKey: 'holofoil',
        psa10Multiple: n === 4 ? 24 : 9,
        population: n === 4 ? 4210 : 1800 + n * 37,
      };
    }
    return card;
  });
}

const JAPANESE: Array<{
  cardId: string;
  setId: string;
  setName: string;
  releaseDate: string;
  number: string;
  name: string;
  matchName: string;
  rarity: string;
  type: string;
  finishes: Array<[string, number]>;
  graded?: boolean;
}> = [
  {
    cardId: 'sv2a-006',
    setId: 'sv2a',
    setName: 'Pokemon Card 151',
    releaseDate: '2023/06/16',
    number: '006',
    name: 'リザードンex',
    matchName: 'Charizard ex',
    rarity: 'Double Rare',
    type: 'Fire',
    finishes: [['holofoil', 11.2]],
  },
  {
    cardId: 'sv2a-025',
    setId: 'sv2a',
    setName: 'Pokemon Card 151',
    releaseDate: '2023/06/16',
    number: '025',
    name: 'ピカチュウ',
    matchName: 'Pikachu',
    rarity: 'Common',
    type: 'Lightning',
    finishes: [
      ['normal', 0.9],
      ['reverseHolofoil', 6.4],
    ],
  },
  {
    cardId: 'sv2a-201',
    setId: 'sv2a',
    setName: 'Pokemon Card 151',
    releaseDate: '2023/06/16',
    number: '201',
    name: 'リザードンex',
    matchName: 'Charizard ex',
    rarity: 'Special Art Rare',
    type: 'Fire',
    finishes: [['holofoil', 214]],
    graded: true,
  },
  {
    cardId: 'sv2a-205',
    setId: 'sv2a',
    setName: 'Pokemon Card 151',
    releaseDate: '2023/06/16',
    number: '205',
    name: 'ミュウex',
    matchName: 'Mew ex',
    rarity: 'Special Art Rare',
    type: 'Psychic',
    finishes: [['holofoil', 96]],
    graded: true,
  },
  {
    cardId: 'sv8a-217',
    setId: 'sv8a',
    setName: 'Terastal Festival ex',
    releaseDate: '2024/12/06',
    number: '217',
    name: 'ブラッキーex',
    matchName: 'Umbreon ex',
    rarity: 'Special Art Rare',
    type: 'Darkness',
    finishes: [['holofoil', 388]],
    graded: true,
  },
  {
    cardId: 'sv8a-001',
    setId: 'sv8a',
    setName: 'Terastal Festival ex',
    releaseDate: '2024/12/06',
    number: '001',
    name: 'ナゾノクサ',
    matchName: 'Oddish',
    rarity: 'Common',
    type: 'Grass',
    finishes: [['normal', 0.3]],
  },
];

function japaneseCards(): SeedPokemonCard[] {
  return JAPANESE.map((row, index) => ({
    cardId: row.cardId,
    name: row.name,
    matchName: row.matchName,
    language: 'ja' as const,
    setId: row.setId,
    setName: row.setName,
    releaseDate: row.releaseDate,
    number: row.number,
    rarity: row.rarity,
    types: [row.type],
    productId: 900000 + index,
    finishes: row.finishes.map(([variantKey, base]) => finish(variantKey, base)),
    ...(row.graded
      ? { graded: { variantKey: 'holofoil', psa10Multiple: 2.2, population: 2400 + index * 310 } }
      : {}),
  }));
}

export function seedPokemonCards(): SeedPokemonCard[] {
  return [...swsh7Cards(), ...base1Cards(), ...japaneseCards()];
}

// ----------------------------------------------------------------- One Piece

export interface SeedOnePiecePrint {
  catalogId: string;
  cardSetId: string;
  cardImageId: string;
  name: string;
  setId: string;
  setName: string;
  rarity: string;
  color: string;
  cardType: string;
  base: number;
  shape: SeriesShape;
  graded?: { psa10Multiple: number; population: number };
}

const OP_NAMES = [
  'Monkey.D.Luffy',
  'Roronoa Zoro',
  'Nami',
  'Usopp',
  'Sanji',
  'Tony Tony.Chopper',
  'Nico Robin',
  'Franky',
  'Brook',
  'Jinbe',
  'Sabo',
  'Portgas.D.Ace',
  'Trafalgar Law',
  'Eustass"Captain"Kid',
  'Boa Hancock',
  'Dracule Mihawk',
  'Donquixote Doflamingo',
  'Enel',
  'Rob Lucci',
  'Sakazuki',
  'Kuzan',
  'Borsalino',
  'Monkey.D.Dragon',
  'Emporio.Ivankov',
  'Bartholomew Kuma',
  'Koala',
  'Belo Betty',
  'Karasu',
  'Gan.Fall',
  'Wyper',
  'Rebecca',
  'Kyros',
  'Vinsmoke Reiju',
];
const OP_COLORS = ['Red', 'Green', 'Blue', 'Purple', 'Black', 'Yellow'];
const OP_RARITIES = ['C', 'C', 'UC', 'C', 'UC', 'R', 'C', 'UC', 'R', 'SR'];

/** Numbers that exist as several parallel arts of the same card. */
export const OP_PARALLELS: Record<string, number> = {
  'OP05-119': 4,
  'OP05-060': 3,
  'OP05-074': 2,
  'OP05-100': 2,
  'OP01-016': 4,
  'OP01-120': 3,
};

function onePieceSet(
  setId: string,
  prefix: string,
  setName: string,
  numbers: number[]
): SeedOnePiecePrint[] {
  const prints: SeedOnePiecePrint[] = [];
  const last = Math.max(...numbers);
  for (const n of numbers) {
    const cardSetId = `${prefix}-${String(n).padStart(3, '0')}`;
    const draw = rng(`op:${cardSetId}`);
    const secret = n >= last - 1;
    const leader = n === 1 || n === 2;
    const name = cardSetId === 'OP05-119' ? 'Monkey.D.Luffy' : OP_NAMES[(n * 7) % OP_NAMES.length];
    const rarity = secret ? 'SEC' : leader ? 'L' : OP_RARITIES[n % OP_RARITIES.length];
    const base =
      rarity === 'SEC'
        ? 38 + draw() * 30
        : rarity === 'SR'
          ? 4 + draw() * 16
          : rarity === 'L'
            ? 1.5 + draw() * 6
            : rarity === 'R'
              ? 0.4 + draw() * 2
              : 0.08 + draw() * 0.4;
    const count = OP_PARALLELS[cardSetId] ?? 1;
    for (let p = 0; p < count; p++) {
      const cardImageId = p === 0 ? cardSetId : `${cardSetId}_p${p}`;
      const printName = p === 0 ? name : `${name} (Parallel)`;
      const sparse = hashString(`opgap:${cardImageId}`) % 9 === 0;
      const print: SeedOnePiecePrint = {
        catalogId: `${setId}::${cardImageId}::${printName}`,
        cardSetId,
        cardImageId,
        name: printName,
        setId,
        setName,
        rarity,
        color: OP_COLORS[n % OP_COLORS.length],
        cardType: leader ? 'Leader' : n % 6 === 0 ? 'Event' : 'Character',
        // Each further parallel is scarcer: the manga art is the top of the number.
        base: p === 0 ? base : base * (3 + p * p * 4),
        shape: sparse ? 'gappy' : 'walk',
      };
      if (rarity === 'SEC' || (rarity === 'SR' && p > 0)) {
        print.graded = {
          psa10Multiple: 1.8 + draw() * 0.8,
          population: Math.round(300 + draw() * 2500),
        };
      }
      prints.push(print);
    }
  }
  return prints;
}

export function seedOnePiecePrints(): SeedOnePiecePrint[] {
  const all = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
  return [
    ...onePieceSet('OP-05', 'OP05', 'Awakening of the New Era', all(119)),
    ...onePieceSet(
      'OP-01',
      'OP01',
      'Romance Dawn',
      [1, 2, 3, 13, 16, 24, 25, 47, 60, 70, 78, 120, 121]
    ),
  ];
}

// -------------------------------------------------------------------- graded

export interface SeedGradedPoint {
  grader: string;
  grade: string;
  price: number;
  soldListings: number;
}

const LADDER: Array<[string, string, number, number]> = [
  // grader, grade, share of the PSA 10 premium over raw, monthly sales weight
  ['psa', '8', 0.08, 0.5],
  ['psa', '9', 0.3, 1.4],
  ['psa', '10', 1, 1],
  ['cgc', '9.5', 0.42, 0.3],
  ['cgc', '10', 0.82, 0.25],
  ['bgs', '9.5', 0.5, 0.2],
];

/** A grade ladder that always rises with the grade within one grader. */
export function gradeLadder(key: string, raw: number, psa10Multiple: number): SeedGradedPoint[] {
  const draw = rng(`ladder:${key}`);
  const premium = raw * (psa10Multiple - 1);
  const sales = 6 + Math.round(draw() * 40);
  return [
    { grader: 'ungraded', grade: 'ungraded', price: cents(raw), soldListings: sales * 3 },
    ...LADDER.map(([grader, grade, share, weight]) => ({
      grader,
      grade,
      price: cents(raw + premium * share),
      soldListings: Math.max(1, Math.round(sales * weight)),
    })),
  ];
}

export const stamp = (isoDate: string): string => `${isoDate} ${STAMP_TIME}`;
