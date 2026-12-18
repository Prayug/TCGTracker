import { parseCents, parsePrompt, type ParserVocabulary } from '../parser';
import { constraintSchema } from '../types';

const VOCAB: ParserVocabulary = {
  sets: [
    { id: 'swsh7', name: 'Evolving Skies', game: 'pokemon' },
    { id: 'OP-05', name: 'Awakening of the New Era', game: 'onepiece' },
  ],
  characters: [
    { name: 'Umbreon', game: 'pokemon' },
    { name: 'Charizard', game: 'pokemon' },
    { name: 'Monkey.D.Luffy', game: 'onepiece' },
    { name: 'Boa Hancock', game: 'onepiece' },
  ],
};

describe('planner prompt reader', () => {
  it('reads the brief prompt into validated constraints with a visible interpretation', () => {
    const out = parsePrompt(
      'A $75 nine-pocket dark-blue page with a locked centre, no duplicates, use what I own first',
      VOCAB
    );
    expect(out.constraints).toMatchObject({
      game: 'pokemon',
      pockets: 9,
      budgetCents: 7500,
      palette: ['blue', 'dark'],
      duplicates: 'none',
      ownership: 'owned_first',
    });
    expect(out.openLocks).toEqual([4]);
    expect(out.ignored).toEqual([]);
    expect(constraintSchema.safeParse(out.constraints).success).toBe(true);
  });

  it('detects One Piece, characters, treatments, a card cap and a 3x4 page', () => {
    const out = parsePrompt('Luffy parallels in blue, under $40, no card over $15, 3x4', VOCAB);
    expect(out.constraints).toMatchObject({
      game: 'onepiece',
      pockets: 12,
      budgetCents: 4000,
      maxCardCents: 1500,
      palette: ['blue'],
      characters: ['Monkey.D.Luffy'],
      treatments: ['parallel'],
    });
  });

  it('reads One Piece alt art as the parallel prints the catalog marks', () => {
    // The One Piece catalog marks alternate arts as parallels (_p1, "(Parallel)"),
    // so an alt-art wish must become a treatment its cards can actually carry.
    const op = parsePrompt('A one piece page in red, alt art', VOCAB);
    expect(op.constraints.treatments).toEqual(['parallel']);
    expect(op.items.find((i) => i.field === 'treatments')?.phrase).toBe('alt art');
    const both = parsePrompt('one piece parallels and alternate arts', VOCAB);
    expect(both.constraints.treatments).toEqual(['parallel']);
    // Pokémon keeps alternate art; "parallel" is not a Pokémon treatment, so it is reported.
    expect(parsePrompt('Umbreon alt art', VOCAB).constraints.treatments).toEqual(['alt_art']);
    const pokemonParallel = parsePrompt('Umbreon parallel', VOCAB);
    expect(pokemonParallel.constraints.treatments).toEqual([]);
    expect(pokemonParallel.ignored).toContain('parallel');
  });

  it('reads a One Piece crew from the catalog sub-types, short or in full', () => {
    const vocab = { ...VOCAB, crews: ['Straw Hat Crew', 'Whitebeard Pirates', 'Navy'] };
    const short = parsePrompt('A one piece page of straw hats in red, under $60', vocab);
    expect(short.constraints).toMatchObject({
      game: 'onepiece',
      crews: ['Straw Hat Crew'],
      palette: ['red'],
      budgetCents: 6000,
    });
    expect(short.items).toContainEqual({
      field: 'crews',
      phrase: 'straw hats',
      value: 'Straw Hat Crew',
      label: 'Straw Hat Crew',
    });
    expect(short.ignored).toEqual([]);
    const full = parsePrompt('Whitebeard Pirates and Luffy, one piece', vocab);
    expect(full.constraints.crews).toEqual(['Whitebeard Pirates']);
    expect(full.constraints.characters).toEqual(['Monkey.D.Luffy']);
    expect(parsePrompt('Pokémon straw hat page', vocab).constraints.crews).toEqual([]);
  });

  it('reads Japanese prints, sets, bans, order and the missing-price policy', () => {
    const out = parsePrompt(
      'Japanese Evolving Skies water types, no Charizard, in number order, include unpriced cards',
      VOCAB
    );
    expect(out.constraints).toMatchObject({
      language: 'ja',
      sets: ['swsh7'],
      types: ['Water'],
      bans: ['Charizard'],
      characters: [],
      order: 'number',
      missingPrice: 'allow_unbudgeted',
    });
  });

  it('bans a character named in full, however the name is spaced, and never features it', () => {
    for (const prompt of [
      'one piece page, no Monkey D. Luffy, under $40',
      'one piece page without Monkey D Luffy',
      'one piece page, no monkey.d.luffy',
      'one piece page except Luffy',
    ]) {
      const out = parsePrompt(prompt, VOCAB);
      expect(out.constraints.bans).toEqual(['Monkey.D.Luffy']);
      expect(out.constraints.characters).toEqual([]);
    }
    const hancock = parsePrompt('one piece, no Boa Hancock, Luffy only', VOCAB);
    expect(hancock.constraints.bans).toEqual(['Boa Hancock']);
    expect(hancock.constraints.characters).toEqual(['Monkey.D.Luffy']);
    // A name spaced differently still features the character.
    const featured = parsePrompt('one piece page of Monkey D. Luffy', VOCAB);
    expect(featured.constraints.characters).toEqual(['Monkey.D.Luffy']);
    expect(featured.constraints.bans).toEqual([]);
  });

  it('reports words it could not use instead of guessing', () => {
    const out = parsePrompt('sparkly umbreon page with vibes from 2003', VOCAB);
    expect(out.constraints.characters).toEqual(['Umbreon']);
    expect(out.ignored).toEqual(['sparkly', 'from']);
  });

  it('parses money into integer cents without floating point', () => {
    expect(parseCents('75')).toBe(7500);
    expect(parseCents('0.1')).toBe(10);
    expect(parseCents('19.99')).toBe(1999);
    expect(parseCents('1,075.5')).toBe(107550);
    expect(parseCents('12.345')).toBeNull();
  });
});
