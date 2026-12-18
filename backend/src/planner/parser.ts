import {
  DEFAULT_CONSTRAINTS,
  type Interpretation,
  type InterpretationItem,
  type PaletteColour,
  type PlanConstraints,
  type Treatment,
} from './types';

/**
 * Deterministic prompt reader. It turns a sentence into the validated
 * constraint schema and reports, phrase by phrase, what each part became and
 * which words it could not use. No model is involved; an optional model layer
 * would have to emit the same schema and pass the same validation.
 */

export interface ParserVocabulary {
  /** Set ids and names for the game, for "Evolving Skies" or "OP-05". */
  sets: Array<{ id: string; name: string; game: 'pokemon' | 'onepiece' }>;
  /** Character names as the catalog spells them (without suffixes). */
  characters: Array<{ name: string; game: 'pokemon' | 'onepiece' }>;
  /** One Piece crews and factions as the catalog's sub-types spell them. */
  crews?: string[];
}

/** "Straw Hat Crew" answers to "straw hat crew", "straw hats" and "straw hat". */
function crewKeys(crew: string): string[] {
  const full = crew.toLowerCase();
  const short = full.replace(/\s+(crew|pirates|army|navy)$/, '');
  return short !== full && short.length >= 4 ? [full, short] : [full];
}

const POKEMON_TYPES: Record<string, string> = {
  water: 'Water',
  fire: 'Fire',
  grass: 'Grass',
  lightning: 'Lightning',
  electric: 'Lightning',
  psychic: 'Psychic',
  fighting: 'Fighting',
  darkness: 'Darkness',
  dark: 'Darkness',
  metal: 'Metal',
  steel: 'Metal',
  fairy: 'Fairy',
  dragon: 'Dragon',
  colorless: 'Colorless',
  colourless: 'Colorless',
  normal: 'Colorless',
};

/** Longest phrases first so "dark blue" wins over "blue". */
const PALETTE_PHRASES: Array<[RegExp, PaletteColour[], string]> = [
  [/\b(dark blue|navy|midnight|deep blue|indigo)\b/, ['blue', 'dark'], 'Dark blue'],
  [/\b(light blue|sky blue|icy|ice|frosty|winter)\b/, ['blue', 'white'], 'Icy blue'],
  [/\b(warm|sunset|autumn|fiery)\b/, ['red', 'yellow', 'brown'], 'Warm'],
  [/\b(cool|cold|ocean|oceanic)\b/, ['blue', 'purple', 'dark'], 'Cool'],
  [/\b(pastel|soft|cute)\b/, ['pink', 'white', 'purple'], 'Pastel'],
  [/\b(earthy|earth|forest|nature)\b/, ['brown', 'green'], 'Earthy'],
  [/\b(gold|golden)\b/, ['gold', 'yellow'], 'Gold'],
  [/\b(blue|azure|aqua)\b/, ['blue'], 'Blue'],
  [/\b(black|shadow|shadowy|night|gothic|spooky|dark)\b/, ['dark'], 'Dark'],
  [/\b(red|crimson|scarlet)\b/, ['red'], 'Red'],
  [/\b(green|leafy|emerald)\b/, ['green'], 'Green'],
  [/\b(yellow|sunny)\b/, ['yellow'], 'Yellow'],
  [/\b(purple|violet|lilac)\b/, ['purple'], 'Purple'],
  [/\b(pink|rose)\b/, ['pink'], 'Pink'],
  [/\b(grey|gray|silver|metallic)\b/, ['grey'], 'Grey'],
  [/\b(white|snowy)\b/, ['white'], 'White'],
  [/\b(brown|bronze)\b/, ['brown'], 'Brown'],
];

const TREATMENT_PHRASES: Array<[RegExp, Treatment, string]> = [
  [/\bfull[ ]?arts?\b/, 'full_art', 'Full art'],
  [
    /\b(alt(ernate)?[ ]?arts?|illustration rares?|special (art|illustration)s?)\b/,
    'alt_art',
    'Alternate art',
  ],
  [/\b(secret rares?|secrets?|hyper rares?|gold cards?)\b/, 'secret', 'Secret rare'],
  [/\brainbows?\b/, 'rainbow', 'Rainbow'],
  [/\b(parallels?|manga)\b/, 'parallel', 'Parallel art'],
  [/\b(holos?|holofoils?|shiny)\b/, 'holo', 'Holo'],
  [/\bleaders?\b/, 'leader', 'Leader'],
];

const NUMBER_WORDS: Record<string, number> = { four: 4, nine: 9, twelve: 12 };

const STOPWORDS = new Set(
  'a an and the of with in on for to my me i want page binder pocket pockets cards card some please make build plan few lot lots mostly mix mixed that is are be it its using use what own have first theme themed style vibe vibes look like only all any each but or so very nice cool'.split(
    ' '
  )
);

/** Parses "75", "75.5" or "1,075.50" into integer cents without floating point. */
export function parseCents(text: string): number | null {
  const cleaned = text.replace(/,/g, '').trim();
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const cents = (match[2] ?? '').padEnd(2, '0');
  return Number(match[1]) * 100 + Number(cents);
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "Monkey.D.Luffy" can be asked for as "luffy"; "Umbreon" as itself. */
/**
 * Regex sources that name a character: the full name with any spacing or dots
 * between its parts ("Monkey.D.Luffy", "Monkey D. Luffy"), then, for a name
 * with two long parts, the last one ("Luffy").
 */
function characterKeys(name: string): string[] {
  const words = name
    .toLowerCase()
    .split(/[\s.]+/)
    .filter(Boolean);
  const keys = [words.map(escapeRegex).join('[\\s.]*')];
  const parts = words.filter((p) => p.length >= 4);
  if (parts.length > 1) keys.push(escapeRegex(parts[parts.length - 1]));
  return keys;
}

export function centrePocket(pockets: number): number | null {
  if (pockets === 9) return 4;
  return null;
}

export function parsePrompt(
  prompt: string,
  vocabulary: ParserVocabulary,
  hints: { game?: 'pokemon' | 'onepiece'; pockets?: number } = {}
): Interpretation {
  const items: InterpretationItem[] = [];
  const constraints: PlanConstraints = {
    ...DEFAULT_CONSTRAINTS,
    palette: [],
    types: [],
    characters: [],
    crews: [],
    sets: [],
    excludeSets: [],
    treatments: [],
    bans: [],
    pins: [],
  };
  let text = ` ${prompt
    .toLowerCase()
    .replace(/[‐-―-]/g, ' ')
    .replace(/\s+/g, ' ')} `;
  const consume = (phrase: string) => {
    text = text.replace(phrase, ' ');
  };
  const note = (field: keyof PlanConstraints, phrase: string, value: string, label: string) => {
    items.push({ field, phrase: phrase.trim(), value, label });
    consume(phrase);
  };

  // Game.
  const onePieceCue =
    /\b(one piece|optcg|op ?\d{2}|st ?\d{2}|eb ?\d{2}|straw hats?|don!!|nakama)\b/.exec(text);
  const pokemonCue = /\b(pok[eé]mon|vmax|vstar|gx|swsh\d*|sv\d+a?|base set|trainer gallery)\b/.exec(
    text
  );
  let game: 'pokemon' | 'onepiece' = hints.game ?? 'pokemon';
  if (onePieceCue && !pokemonCue) {
    game = 'onepiece';
    items.push({
      field: 'game',
      phrase: onePieceCue[0].trim(),
      value: 'onepiece',
      label: 'One Piece',
    });
  } else if (pokemonCue) {
    game = 'pokemon';
    items.push({ field: 'game', phrase: pokemonCue[0].trim(), value: 'pokemon', label: 'Pokémon' });
  } else {
    const opCharacter = vocabulary.characters.find(
      (c) =>
        c.game === 'onepiece' &&
        characterKeys(c.name).some((k) => new RegExp(`\\b${k}\\b`).test(text))
    );
    if (opCharacter && !hints.game) {
      game = 'onepiece';
      items.push({
        field: 'game',
        phrase: opCharacter.name,
        value: 'onepiece',
        label: 'One Piece',
      });
    }
  }
  constraints.game = game;
  if (onePieceCue && game === 'onepiece' && /\bone piece\b/.test(onePieceCue[0]))
    consume(onePieceCue[0]);
  if (pokemonCue && game === 'pokemon' && /pok/.test(pokemonCue[0])) consume(pokemonCue[0]);

  // Language.
  const ja = /\b(japanese|jp|jpn)\b|日本/.exec(text);
  const en = /\benglish\b/.exec(text);
  if (ja) {
    constraints.language = 'ja';
    note('language', ja[0], 'ja', 'Japanese prints');
  } else if (en) {
    constraints.language = 'en';
    note('language', en[0], 'en', 'English prints');
  }

  // Per-card cap before the budget, so "no card over $20" is not read as the budget.
  const cap =
    /\b(?:no (?:single )?cards? (?:over|above|more than)|each (?:under|below|at most|max)|nothing (?:over|above)|max(?:imum)? per card|per card (?:max|limit|under))\s*\$?\s*(\d[\d,]*(?:\.\d{1,2})?)(?:\s*(?:dollars|usd))?(?:\s*each)?/.exec(
      text
    ) ?? /\$\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(?:each|per card|a card|max each)\b/.exec(text);
  if (cap) {
    const cents = parseCents(cap[1]);
    if (cents != null) {
      constraints.maxCardCents = cents;
      note('maxCardCents', cap[0], String(cents), `No card over ${dollars(cents)}`);
    }
  }

  // Pockets.
  const pocketMatch =
    /\b(\d{1,2}|four|nine|twelve)[ ]?pockets?\b/.exec(text) ??
    /\b([234])\s?[x×]\s?([234])\b/.exec(text);
  let pockets = hints.pockets ?? 9;
  if (pocketMatch) {
    const n = pocketMatch[2]
      ? Number(pocketMatch[1]) * Number(pocketMatch[2])
      : (NUMBER_WORDS[pocketMatch[1]] ?? Number(pocketMatch[1]));
    if (n === 4 || n === 9 || n === 12) {
      pockets = n;
      note('pockets', pocketMatch[0], String(n), `${n}-pocket page`);
    }
  }
  constraints.pockets = pockets;

  // Budget.
  const budget =
    /(?:\b(?:under|below|budget(?: of| is)?|up to|max(?:imum)?|spend(?:ing)?|within|at most|less than|for)\s*)?\$\s*(\d[\d,]*(?:\.\d{1,2})?)/.exec(
      text
    ) ?? /\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:dollars|usd|bucks)\b/.exec(text);
  if (budget) {
    const cents = parseCents(budget[1]);
    if (cents != null) {
      constraints.budgetCents = cents;
      note('budgetCents', budget[0], String(cents), `Budget ${dollars(cents)}`);
    }
  }

  // Types ("water types", "fire-type"): hard filter, Pokémon only.
  if (game === 'pokemon') {
    const typeRe =
      /\b(water|fire|grass|lightning|electric|psychic|fighting|darkness|dark|metal|steel|fairy|dragon|colou?rless|normal)[ ]?(?:types?|pok[eé]mon)\b/g;
    let m: RegExpExecArray | null;
    const found: Array<[string, string]> = [];
    while ((m = typeRe.exec(text))) found.push([m[0], POKEMON_TYPES[m[1]]]);
    for (const [phrase, type] of found) {
      if (!constraints.types.includes(type)) constraints.types.push(type);
      note('types', phrase, type, `${type} type`);
    }
  }

  // Ownership, duplicates, missing prices, order.
  const ownedOnly =
    /\b(only (?:cards )?(?:i own|i have|from my (?:collection|vault))|just my cards|owned only)\b/.exec(
      text
    );
  const ownedFirst =
    /\b((?:use|using) (?:what|cards?|the cards?) i (?:own|have)(?: first)?|owned (?:cards )?first|from my (?:collection|vault) first|my cards first)\b/.exec(
      text
    );
  const ignoreOwned = /\b(ignore (?:my )?(?:collection|vault)|buy everything|all new cards)\b/.exec(
    text
  );
  if (ownedOnly) note('ownership', ownedOnly[0], 'owned_only', 'Only cards I own');
  else if (ignoreOwned) note('ownership', ignoreOwned[0], 'ignore', 'Ignore my collection');
  else if (ownedFirst) note('ownership', ownedFirst[0], 'owned_first', 'Use what I own first');
  constraints.ownership = ownedOnly ? 'owned_only' : ignoreOwned ? 'ignore' : 'owned_first';

  const distinct =
    /\b(one of each (?:pok[eé]mon|character)|no repeated (?:pok[eé]mon|characters?)|different (?:pok[eé]mon|characters)|distinct characters|no duplicate (?:pok[eé]mon|characters?))\b/.exec(
      text
    );
  const noDupes =
    /\b(no duplicates?|no repeats?|no doubles|without duplicates|all different)\b/.exec(text);
  if (distinct) {
    constraints.duplicates = 'distinct_characters';
    note('duplicates', distinct[0], 'distinct_characters', 'Each character once');
  } else if (noDupes) {
    note('duplicates', noDupes[0], 'none', 'No duplicate prints');
  }

  const allowUnpriced = /\b((?:include|allow) (?:cards with no price|unpriced(?: cards)?))\b/.exec(
    text
  );
  if (allowUnpriced) {
    constraints.missingPrice = 'allow_unbudgeted';
    note(
      'missingPrice',
      allowUnpriced[0],
      'allow_unbudgeted',
      'Allow unpriced cards, outside the budget'
    );
  }

  const orderNumber =
    /\b((?:in )?(?:set |card )?number order|by (?:set |card )?number|numerical(?:ly)?)\b/.exec(
      text
    );
  const orderLow = /\b(cheapest first|low to high)\b/.exec(text);
  const orderHigh = /\b(most expensive first|high to low|priciest first)\b/.exec(text);
  if (orderNumber) {
    constraints.order = 'number';
    note('order', orderNumber[0], 'number', 'In card number order');
  } else if (orderLow) {
    constraints.order = 'price_low_high';
    note('order', orderLow[0], 'price_low_high', 'Cheapest first');
  } else if (orderHigh) {
    constraints.order = 'price_high_low';
    note('order', orderHigh[0], 'price_high_low', 'Most expensive first');
  }

  // Locks: "a locked centre", "X in the centre".
  const openLocks: number[] = [];
  const lockRe =
    /\b(locked (?:centre|center|middle)|(?:centre|center|middle) locked|lock(?:ed)? the (?:centre|center|middle))\b/.exec(
      text
    );
  if (lockRe) {
    const centre = centrePocket(pockets);
    if (centre != null) openLocks.push(centre);
    note(
      'pins',
      lockRe[0],
      'centre',
      centre != null ? 'Locked centre pocket' : 'Locked centre (this layout has no centre)'
    );
  }

  // Treatments.
  for (const [re, treatment, label] of TREATMENT_PHRASES) {
    // Leaders and parallels are One Piece ideas; a Pokémon prompt reports them as unused.
    if ((treatment === 'leader' || treatment === 'parallel') && game !== 'onepiece') continue;
    const m = re.exec(text);
    if (m) {
      // The One Piece catalog marks its alternate arts as parallels (_p1, "(Parallel)").
      const asParallel = game === 'onepiece' && treatment === 'alt_art';
      const value: Treatment = asParallel ? 'parallel' : treatment;
      if (!constraints.treatments.includes(value)) constraints.treatments.push(value);
      note('treatments', m[0], value, asParallel ? 'Parallel art' : label);
    }
  }

  // Palette.
  for (const [re, colours, label] of PALETTE_PHRASES) {
    const m = re.exec(text);
    if (!m) continue;
    for (const colour of colours)
      if (!constraints.palette.includes(colour)) constraints.palette.push(colour);
    note('palette', m[0], colours.join(','), label);
  }
  constraints.palette = constraints.palette.slice(0, 6);

  // Sets by id or name.
  for (const set of vocabulary.sets.filter((s) => s.game === game)) {
    const names = [
      set.name.toLowerCase(),
      set.id.toLowerCase(),
      set.id.toLowerCase().replace(/-/g, ' '),
    ];
    for (const name of names) {
      if (name.length < 3) continue;
      const re = new RegExp(`\\b${escapeRegex(name)}\\b`);
      const m = re.exec(text);
      if (m) {
        if (!constraints.sets.includes(set.id) && constraints.sets.length < 12)
          constraints.sets.push(set.id);
        note('sets', m[0], set.id, set.name);
        break;
      }
    }
  }

  // One Piece crews ("Straw Hat crew", "Whitebeard Pirates"), longest first.
  if (game === 'onepiece') {
    const crews = [...(vocabulary.crews ?? [])].sort((a, b) => b.length - a.length);
    for (const crew of crews) {
      if (constraints.crews.length >= 6) break;
      for (const k of crewKeys(crew)) {
        const m = new RegExp(`\\b${escapeRegex(k)}s?\\b`).exec(text);
        if (m) {
          if (!constraints.crews.includes(crew)) constraints.crews.push(crew);
          note('crews', m[0], crew, crew);
          break;
        }
      }
    }
  }

  // Bans ("no Charizard") before characters, so the banned name is not also featured.
  const characters = vocabulary.characters
    .filter((c) => c.game === game)
    .sort((a, b) => b.name.length - a.name.length);
  for (const character of characters) {
    for (const k of characterKeys(character.name)) {
      const ban = new RegExp(`\\b(?:no|without|except|not)\\s+${k}s?\\b`).exec(text);
      if (ban) {
        if (!constraints.bans.includes(character.name)) constraints.bans.push(character.name);
        note('bans', ban[0], character.name, `No ${character.name}`);
        break;
      }
    }
  }
  for (const character of characters) {
    if (constraints.characters.length >= 12) break;
    for (const k of characterKeys(character.name)) {
      const m = new RegExp(`\\b${k}s?\\b`).exec(text);
      if (m) {
        if (!constraints.characters.includes(character.name))
          constraints.characters.push(character.name);
        note('characters', m[0], character.name, character.name);
        break;
      }
    }
  }

  const ignored = text
    .split(/[^a-z0-9'!.]+/)
    .map((w) => w.replace(/^[.']+|[.']+$/g, ''))
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));

  return { constraints, items, ignored: Array.from(new Set(ignored)), openLocks };
}

function dollars(cents: number): string {
  const whole = Math.floor(cents / 100).toLocaleString('en-US');
  const rest = cents % 100;
  return rest === 0 ? `$${whole}` : `$${whole}.${String(rest).padStart(2, '0')}`;
}
