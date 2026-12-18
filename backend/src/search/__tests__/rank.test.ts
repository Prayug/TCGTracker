import { numberKey, searchKey } from '../normalize';
import { rankHits } from '../pokemonIndex';
import { parseSearchQuery } from '../query';
import {
  compareHits,
  scoreOnePieceEntry,
  scorePokemonEntry,
  toOnePieceSearchEntry,
  toPokemonSearchEntry,
  type SearchHit,
} from '../rank';

/** A small invented catalog: names, numbers and sets shaped like the real ones. */
const POKEMON = [
  ['swsh7-215', 'Umbreon VMAX', null, 'swsh7', 'Evolving Skies', '215', 'en'],
  ['swsh7-95', 'Umbreon VMAX', null, 'swsh7', 'Evolving Skies', '95', 'en'],
  ['swsh7-94', 'Umbreon V', null, 'swsh7', 'Evolving Skies', '94', 'en'],
  ['swsh7-189', 'Umbreon V', null, 'swsh7', 'Evolving Skies', '189', 'en'],
  ['swsh7-21', 'Sylveon', null, 'swsh7', 'Evolving Skies', '21', 'en'],
  ['swsh7-2150', 'Umbreon Promo', null, 'swsh7', 'Evolving Skies', '2150', 'en'],
  ['fx9-215', 'Leafeon', null, 'fx9', 'Fixture Nine', '215', 'en'],
  ['base1-4', 'Charizard', null, 'base1', 'Base', '4', 'en'],
  ['base1-46', 'Charmander', null, 'base1', 'Base', '46', 'en'],
  ['base1-2', 'Blastoise', null, 'base1', 'Base', '2', 'en'],
  ['sv3-125', 'Charizard ex', null, 'sv3', 'Obsidian Flames', '125', 'en'],
  ['fx1-4', 'Charizard', null, 'fx1', 'Fixture One', '40', 'en'],
  ['neo2-7', 'Ho-Oh', null, 'neo2', 'Neo Revelation', '7', 'en'],
  ['fx2-1', 'Hoothoot Ohio', null, 'fx2', 'Fixture Two', '1', 'en'],
  ['fx3-8', 'Flabébé', null, 'fx3', 'Fixture Three', '8', 'en'],
  ['base1-6', 'Mr. Mime', null, 'base1', 'Base', '6', 'en'],
  ['fxtg-TG05', 'Pikachu', null, 'fxtg', 'Fixture Trainer Gallery', 'TG05', 'en'],
  ['fxp-SWSH085', 'Mew', null, 'fxp', 'Fixture Black Star Promos', 'SWSH085', 'en'],
  ['sv2-50', 'Pikachu', null, 'sv2', 'Fixture Evolved', '50', 'en'],
  ['sv2a-006', 'リザードンex', 'Charizard ex', 'sv2a', 'Pokemon Card 151', '006', 'ja'],
  ['sv2a-201', 'リザードンex', 'Charizard ex', 'sv2a', 'Pokemon Card 151', '201', 'ja'],
  ['sv2a-205', 'ミュウex', 'Mew ex', 'sv2a', 'Pokemon Card 151', '205', 'ja'],
  ['sv2a-151', 'ミュウ', 'Mew', 'sv2a', 'Pokemon Card 151', '151', 'ja'],
  ['sv8a-217', 'ブラッキーex', 'Umbreon ex', 'sv8a', 'Terastal Festival ex', '217', 'ja'],
  ['sv8a-001', 'ナゾノクサ', 'Oddish', 'sv8a', 'Terastal Festival ex', '001', 'ja'],
].map(([cardId, cardName, matchName, setId, setName, cardNumber, language]) =>
  toPokemonSearchEntry({
    cardId: cardId as string,
    cardName,
    matchName,
    setId,
    setName,
    cardNumber,
    language,
  })
);

function searchPokemon(query: string, language = 'en'): SearchHit[] {
  const q = parseSearchQuery(query);
  const hits: SearchHit[] = [];
  for (const entry of POKEMON.filter((e) => e.language === language)) {
    const hit = scorePokemonEntry(q, entry);
    if (hit) hits.push(hit);
  }
  return rankHits(hits);
}

const ids = (hits: SearchHit[]) => hits.map((h) => h.id);

const op = (cardImageId: string, name: string, subTypes = 'Straw Hat Crew') => {
  const cardSetId = cardImageId.replace(/_.*$/, '');
  const setId = cardSetId.startsWith('OP05') ? 'OP-05' : 'OP-01';
  const setName = setId === 'OP-05' ? 'Awakening of the New Era' : 'Romance Dawn';
  return toOnePieceSearchEntry({
    id: `${setId}::${cardImageId}::${name}`,
    cardSetId,
    cardImageId,
    name,
    setId,
    setName,
    subTypes,
  });
};

const ONE_PIECE = [
  op('OP05-119', 'Monkey.D.Luffy'),
  op('OP05-119_p1', 'Monkey.D.Luffy (Parallel)'),
  op('OP05-119_p2', 'Monkey.D.Luffy (Parallel)'),
  op('OP05-119_p3', 'Monkey.D.Luffy (Parallel)'),
  op('OP05-099', 'Monkey.D.Luffy'),
  op('OP05-011', 'Nami'),
  op('OP05-019', 'Roronoa Zoro'),
  op('OP05-060', 'Bartholomew Kuma', 'Revolutionary Army'),
  op('OP05-060_p1', 'Bartholomew Kuma (Parallel)', 'Revolutionary Army'),
  op('OP05-074', 'Boa Hancock', 'Kuja Pirates'),
  op('OP01-024', 'Monkey.D.Luffy'),
  op('OP01-016', 'Eustass"Captain"Kid', 'Kid Pirates'),
  op('OP01-016_p1', 'Eustass"Captain"Kid (Parallel)', 'Kid Pirates'),
  op('OP01-016_p2', 'Eustass"Captain"Kid (Parallel)', 'Kid Pirates'),
  op('OP01-016_p3', 'Eustass"Captain"Kid (Parallel)', 'Kid Pirates'),
];

function searchOnePiece(query: string): SearchHit[] {
  const q = parseSearchQuery(query);
  const hits: SearchHit[] = [];
  for (const entry of ONE_PIECE) {
    const hit = scoreOnePieceEntry(q, entry);
    if (hit) hits.push(hit);
  }
  return hits.sort(compareHits);
}

const opIds = (hits: SearchHit[]) => hits.map((h) => h.id.split('::')[1]);

describe('search normalisation', () => {
  it('folds accents, punctuation, width and hiragana to one key', () => {
    expect(searchKey('Flabébé')).toBe('flabebe');
    expect(searchKey('Ho-Oh')).toBe('hooh');
    expect(searchKey('Mr. Mime')).toBe('mrmime');
    expect(searchKey('ＯＰ０５')).toBe('op05');
    expect(searchKey('リザードン ex')).toBe('リザードンex');
    expect(searchKey('ぶらっきー')).toBe(searchKey('ブラッキー'));
    expect(searchKey('ﾌﾞﾗｯｷｰ')).toBe(searchKey('ブラッキー'));
  });

  it('reads printed numbers without leading zeros', () => {
    expect(numberKey('006')).toBe('6');
    expect(numberKey('TG05')).toBe('tg5');
    expect(numberKey('215')).toBe('215');
  });
});

describe('query parsing', () => {
  it('takes a name and a number apart', () => {
    expect(parseSearchQuery('Umbreon 215')).toMatchObject({
      words: ['umbreon'],
      number: '215',
      looseNumber: true,
    });
    expect(parseSearchQuery('Charizard 4/102')).toMatchObject({
      words: ['charizard'],
      number: '4',
      total: '102',
      looseNumber: false,
    });
    expect(parseSearchQuery('#006')).toMatchObject({ words: [], number: '6' });
  });

  it('reads One Piece codes in any case and width', () => {
    expect(parseSearchQuery('op05-119')).toMatchObject({ opNumber: 'OP05-119', opImageId: null });
    expect(parseSearchQuery('OP5-119_p2')).toMatchObject({
      opNumber: 'OP05-119',
      opImageId: 'OP05-119_P2',
    });
    expect(parseSearchQuery('Luffy OP05')).toMatchObject({ words: ['luffy'], opSet: 'OP05' });
    expect(parseSearchQuery('ＯＰ０５－１１９')).toMatchObject({ opNumber: 'OP05-119' });
  });
});

describe('Pokemon ranking', () => {
  it('puts the exact print first for "Umbreon 215" and keeps other Umbreons below', () => {
    const hits = searchPokemon('Umbreon 215');
    expect(hits[0]).toMatchObject({ id: 'swsh7-215', identity: true });
    expect(hits.filter((h) => h.identity).map((h) => h.id)).toEqual(['swsh7-215']);
    expect(ids(hits)).toEqual(expect.arrayContaining(['swsh7-95', 'swsh7-94', 'swsh7-189']));
    // Hard negatives: another card numbered 215, and a number that only starts with 215.
    expect(ids(hits)).not.toContain('fx9-215');
    expect(hits.find((h) => h.id === 'swsh7-2150')?.identity).toBe(false);
  });

  it('puts Base Charizard first for "Charizard 4/102"', () => {
    const hits = searchPokemon('Charizard 4/102');
    expect(hits[0]).toMatchObject({ id: 'base1-4', identity: true });
    // Charizard numbered 40 is not number 4; Charmander is not Charizard.
    expect(hits.find((h) => h.id === 'fx1-4')?.identity).toBe(false);
    expect(ids(hits)).not.toContain('base1-46');
  });

  it('answers an exact id before anything else', () => {
    expect(searchPokemon('swsh7-215')[0]).toMatchObject({ id: 'swsh7-215', identity: true });
    expect(searchPokemon('BASE1-4')[0]).toMatchObject({ id: 'base1-4', identity: true });
  });

  it('reads a set code with a number as one print', () => {
    expect(searchPokemon('sv2a 201', 'ja')[0]).toMatchObject({ id: 'sv2a-201', identity: true });
  });

  it('matches punctuation, accents and spacing the catalog does not use', () => {
    expect(ids(searchPokemon('ho oh'))).toEqual(['neo2-7']);
    expect(ids(searchPokemon('flabebe'))).toEqual(['fx3-8']);
    expect(ids(searchPokemon('mr mime'))).toEqual(['base1-6']);
    expect(ids(searchPokemon('charizard'))).toEqual(['base1-4', 'fx1-4', 'sv3-125']);
  });

  it('finds Japanese cards by their stored names, with or without spaces, in either kana', () => {
    expect(ids(searchPokemon('リザードンex', 'ja')).sort()).toEqual(['sv2a-006', 'sv2a-201']);
    expect(ids(searchPokemon('リザードン ex', 'ja')).sort()).toEqual(['sv2a-006', 'sv2a-201']);
    // Hard negatives: other "ex" cards must not match on the Latin suffix alone.
    expect(ids(searchPokemon('リザードンex', 'ja'))).not.toContain('sv8a-217');
    expect(ids(searchPokemon('ぶらっきー', 'ja'))).toEqual(['sv8a-217']);
    expect(ids(searchPokemon('ミュウ', 'ja'))).toEqual(['sv2a-151', 'sv2a-205']);
  });

  it('finds Japanese cards by their English matching name and number', () => {
    expect(ids(searchPokemon('charizard ex', 'ja')).sort()).toEqual(['sv2a-006', 'sv2a-201']);
    expect(searchPokemon('Umbreon 217', 'ja')[0]).toMatchObject({ id: 'sv8a-217', identity: true });
    expect(searchPokemon('リザードンex 201', 'ja')[0]).toMatchObject({
      id: 'sv2a-201',
      identity: true,
    });
  });

  it('treats a bare number as a number or a set name, never as a single print', () => {
    const hits = searchPokemon('151', 'ja');
    expect(hits[0]).toMatchObject({ id: 'sv2a-151', identity: false });
    expect(ids(hits)).toEqual(expect.arrayContaining(['sv2a-006', 'sv2a-205']));
  });

  it('keeps words split between name and set only when nothing matched a name', () => {
    expect(ids(searchPokemon('charizard base'))).toEqual(['base1-4']);
    expect(ids(searchPokemon('evolving skies')).length).toBe(6);
  });

  it('reads a letter-prefixed printed number without a slash: gallery and promo codes', () => {
    expect(searchPokemon('Pikachu TG05')).toEqual([
      expect.objectContaining({ id: 'fxtg-TG05', identity: true }),
    ]);
    expect(ids(searchPokemon('pikachu tg5'))).toEqual(['fxtg-TG05']);
    expect(searchPokemon('Mew SWSH085')[0]).toMatchObject({ id: 'fxp-SWSH085', identity: true });
    // A code alone names a number, not one print, like a bare number.
    expect(searchPokemon('SWSH085')).toEqual([
      expect.objectContaining({ id: 'fxp-SWSH085', identity: false }),
    ]);
    expect(searchPokemon('Pikachu TG05 holo')[0]).toMatchObject({ id: 'fxtg-TG05' });
  });

  it('still reads a set id typed with a name as the set, not as a number', () => {
    // Hard negative: "sv2" is a set here; the other Pikachu must not outrank or replace it.
    expect(ids(searchPokemon('pikachu sv2'))).toEqual(['sv2-50']);
    expect(ids(searchPokemon('Charizard base1'))).toEqual(['base1-4']);
    expect(parseSearchQuery('Umbreon 215').coded).toBeNull();
  });
});

describe('descriptor words', () => {
  const rayquaza = [
    { cardId: 'swsh7-111', cardNumber: '111', rarity: 'Rare Holo VMAX' },
    { cardId: 'swsh7-218', cardNumber: '218', rarity: 'Rare Secret' },
    { cardId: 'swsh7-217', cardNumber: '217', rarity: 'Rare Rainbow' },
  ].map((row) =>
    toPokemonSearchEntry({
      ...row,
      cardName: 'Rayquaza VMAX',
      setId: 'swsh7',
      setName: 'Evolving Skies',
    })
  );
  const rank = (query: string, entries = rayquaza) => {
    const q = parseSearchQuery(query);
    return rankHits(
      entries.map((e) => scorePokemonEntry(q, e)).filter((h): h is SearchHit => h != null)
    ).map((h) => h.id);
  };

  it('still finds a card when the query adds set, edition or finish words', () => {
    expect(ids(searchPokemon('charizard base set'))).toEqual(['base1-4']);
    expect(ids(searchPokemon('1st edition charizard'))[0]).toBe('base1-4');
    expect(ids(searchPokemon('charizard holo 4/102'))[0]).toBe('base1-4');
    expect(searchPokemon('charizard holo 4/102')[0].identity).toBe(true);
  });

  it('lets a rarity word pick the print among namesakes', () => {
    expect(rank('rayquaza vmax secret')[0]).toBe('swsh7-218');
    expect(rank('rayquaza vmax rainbow')[0]).toBe('swsh7-217');
    expect(rank('rayquaza vmax')).toHaveLength(3);
  });

  it('keeps a name made of descriptor words an exact match', () => {
    const entries = [
      toPokemonSearchEntry({
        cardId: 'swsh7-151',
        cardName: 'Full Face Guard',
        setId: 'swsh7',
        setName: 'Evolving Skies',
        cardNumber: '151',
      }),
    ];
    const q = parseSearchQuery('full face guard');
    expect(scorePokemonEntry(q, entries[0])?.score).toBe(400);
    expect(rank('gold', entries)).toEqual([]);
  });

  it('reads One Piece rarity words the same way', () => {
    const entries = [
      toOnePieceSearchEntry({
        id: 'OP-05::OP05-119::Monkey.D.Luffy',
        cardSetId: 'OP05-119',
        cardImageId: 'OP05-119',
        name: 'Monkey.D.Luffy',
        setId: 'OP-05',
        setName: 'Awakening of the New Era',
        rarity: 'SEC',
      }),
      toOnePieceSearchEntry({
        id: 'OP-05::OP05-033::Monkey.D.Luffy',
        cardSetId: 'OP05-033',
        cardImageId: 'OP05-033',
        name: 'Monkey.D.Luffy',
        setId: 'OP-05',
        setName: 'Awakening of the New Era',
        rarity: 'C',
      }),
    ];
    const q = parseSearchQuery('luffy sec');
    const hits = entries
      .map((e) => scoreOnePieceEntry(q, e))
      .filter((h): h is SearchHit => h != null)
      .sort(compareHits);
    expect(hits.map((h) => h.id)).toEqual([
      'OP-05::OP05-119::Monkey.D.Luffy',
      'OP-05::OP05-033::Monkey.D.Luffy',
    ]);
  });
});

describe('One Piece ranking', () => {
  it('lists every art of OP05-119, base art first, and nothing else', () => {
    const hits = searchOnePiece('OP05-119');
    expect(opIds(hits)).toEqual(['OP05-119', 'OP05-119_p1', 'OP05-119_p2', 'OP05-119_p3']);
    expect(hits.every((h) => h.identity)).toBe(true);
  });

  it('answers a parallel image id with that art alone', () => {
    expect(opIds(searchOnePiece('OP05-119_p2'))).toEqual(['OP05-119_p2']);
  });

  it('keeps a shared number with several parallel arts apart', () => {
    expect(opIds(searchOnePiece('op01-016'))).toEqual([
      'OP01-016',
      'OP01-016_p1',
      'OP01-016_p2',
      'OP01-016_p3',
    ]);
  });

  it('narrows "Luffy OP05" to Luffy prints of that set', () => {
    const found = opIds(searchOnePiece('Luffy OP05'));
    expect(found.sort()).toEqual(
      ['OP05-099', 'OP05-119', 'OP05-119_p1', 'OP05-119_p2', 'OP05-119_p3'].sort()
    );
    // Hard negatives: the Romance Dawn Luffy, and Hancock (whose effect text names Luffy).
    expect(found).not.toContain('OP01-024');
    expect(found).not.toContain('OP05-074');
  });

  it('matches names and crews but never a neighbouring number', () => {
    expect(opIds(searchOnePiece('OP05-11'))).toEqual([]);
    expect(opIds(searchOnePiece('kuma'))).toEqual(['OP05-060', 'OP05-060_p1']);
    expect(opIds(searchOnePiece('kid pirates'))).toHaveLength(4);
  });

  it('lists a reprint of the number in another set as its own print, in a stable order', () => {
    const reprint = toOnePieceSearchEntry({
      id: 'PRB-01::OP05-119::Monkey.D.Luffy',
      cardSetId: 'OP05-119',
      cardImageId: 'OP05-119',
      name: 'Monkey.D.Luffy',
      setId: 'PRB-01',
      setName: 'Premium Booster',
      subTypes: 'Straw Hat Crew',
    });
    const rank = (entries: typeof ONE_PIECE) => {
      const q = parseSearchQuery('OP05-119');
      return entries
        .map((entry) => scoreOnePieceEntry(q, entry))
        .filter((hit): hit is SearchHit => hit != null)
        .sort(compareHits)
        .map((hit) => hit.id);
    };
    const forward = rank([...ONE_PIECE, reprint]);
    // Both base arts, the original set's and the reprint's, are exact and listed apart.
    expect(forward).toHaveLength(5);
    expect(forward).toContain('PRB-01::OP05-119::Monkey.D.Luffy');
    expect(forward).toContain('OP-05::OP05-119::Monkey.D.Luffy');
    expect(forward.slice(0, 2).every((id) => id.split('::')[1] === 'OP05-119')).toBe(true);
    // Catalog order never decides the result order.
    expect(rank([reprint, ...ONE_PIECE].reverse())).toEqual(forward);
  });
});
