/**
 * Exact matching, attacked: finish, edition, grade label, language. A listing
 * is matched to one catalog print or ruled out; it never borrows the price of
 * a sibling print. Every title is synthetic and the catalog rows are written
 * by hand; nothing here reads eBay.
 */
import type { CatalogCardRef } from '../ebayDealMatcher';
import { judgeListing } from '../deals/judgeListing';
import { parseEbayListingTitle } from '../ebayListingParser';

const print = (
  uniqueIdentifier: string,
  cardName: string,
  setName: string,
  cardNumber: string,
  variantKey: string,
  extra: Partial<CatalogCardRef> = {}
): CatalogCardRef => ({
  cardId: uniqueIdentifier.split('|')[0],
  cardName,
  setId: setName.toLowerCase().replace(/[^a-z0-9]+/g, ''),
  setName,
  cardNumber,
  variantKey,
  uniqueIdentifier,
  language: 'en',
  setMaxNumber: 102,
  ...extra,
});

const BASE_CHARIZARD = [
  print('base1-4|holofoil', 'Charizard', 'Base Set', '4', 'holofoil'),
  print('base1-4|1stEditionHolofoil', 'Charizard', 'Base Set', '4', '1stEditionHolofoil'),
];
const SV_PIKACHU = [
  print('sv1-63|normal', 'Pikachu', 'Scarlet & Violet', '63', 'normal', { setMaxNumber: 258 }),
  print('sv1-63|reverseHolofoil', 'Pikachu', 'Scarlet & Violet', '63', 'reverseHolofoil', {
    setMaxNumber: 258,
  }),
];

function matched(title: string, candidates: CatalogCardRef[]) {
  const verdict = judgeListing({ title, game: 'pokemon' }, candidates);
  return verdict.decision === 'match' ? verdict.card.uniqueIdentifier : `reject:${verdict.reason}`;
}

describe('finish and edition', () => {
  it('an unlimited holo is never priced as the 1st edition, and the reverse', () => {
    expect(matched('Charizard 4/102 Base Set Holo Rare WOTC', BASE_CHARIZARD)).toBe(
      'base1-4|holofoil'
    );
    expect(matched('1st Edition Charizard 4/102 Base Set Holo', BASE_CHARIZARD)).toBe(
      'base1-4|1stEditionHolofoil'
    );
  });

  it('a shadowless copy the catalog does not carry is ruled out, not priced as unlimited', () => {
    expect(matched('Charizard 4/102 Base Set Shadowless Holo', BASE_CHARIZARD)).toMatch(/^reject:/);
  });

  it('a reverse holo is only ever the reverse print; an unstated finish is the plain print', () => {
    expect(matched('Pikachu 063/198 Scarlet & Violet Reverse Holo', SV_PIKACHU)).toBe(
      'sv1-63|reverseHolofoil'
    );
    expect(matched('Pikachu 063/198 Scarlet & Violet base set card', SV_PIKACHU)).toBe(
      'sv1-63|normal'
    );
  });

  it('a reverse holo listing with no reverse print in the catalog is ruled out', () => {
    expect(matched('Pikachu 063/198 Scarlet & Violet Reverse Holo', [SV_PIKACHU[0]])).toMatch(
      /^reject:/
    );
  });
});

describe('grade labels stay apart', () => {
  it('reads Black Label, Pristine and Gem Mint as different grades', () => {
    const grade = (title: string) => {
      const parsed = parseEbayListingTitle(title);
      return parsed.grade ? `${parsed.grade.grader}:${parsed.grade.grade}` : null;
    };
    expect(grade('BGS 10 Black Label Charizard 4/102 Base Set')).toBe('bgs:10 black');
    expect(grade('BGS 10 Pristine Charizard 4/102 Base Set')).toBe('bgs:10');
    expect(grade('CGC Pristine 10 Charizard 4/102 Base Set')).toBe('cgc:10 pristine');
    expect(grade('CGC 10 Gem Mint Charizard 4/102 Base Set')).toBe('cgc:10');
    expect(grade('PSA 9 Charizard 4/102 Base Set')).toBe('psa:9');
  });

  it('a slab whose grade cannot be read is ruled out, not priced as some grade', () => {
    expect(matched('PSA Charizard 4/102 Base Set Holo graded', BASE_CHARIZARD)).toBe(
      'reject:grade_unclear'
    );
  });
});

describe('language', () => {
  it('a Japanese or European-language copy is never matched to the English print', () => {
    for (const title of [
      'Charizard 4/102 Base Set Holo Japanese',
      'Charizard 4/102 Base Set Holo JPN',
      'Glurak 4/102 Base Set Holo German Deutsch',
      'Dracaufeu 4/102 Set de Base Holo French',
      'Charizard 4/102 Base Set Korean',
    ]) {
      expect(matched(title, BASE_CHARIZARD)).toBe('reject:wrong_language');
    }
  });

  it('a Japanese catalog print is never a candidate, even when its English name matches', () => {
    const japanese = print('ja|base1-4', 'Charizard', 'Base Set', '4', 'holofoil', {
      language: 'ja',
    });
    expect(matched('Charizard 4/102 Base Set Holo', [japanese])).toBe('reject:unmatched');
  });

  it('a seller in Japan with no language in the title is read as a Japanese copy', () => {
    const verdict = judgeListing(
      { title: 'Charizard 4/102 Base Set Holo', itemCountry: 'JP', game: 'pokemon' },
      BASE_CHARIZARD
    );
    expect(verdict).toMatchObject({ decision: 'reject', reason: 'wrong_language' });
  });
});

describe('game', () => {
  const OP_LUFFY: CatalogCardRef = {
    cardId: 'OP-05::OP05-119::Monkey.D.Luffy',
    cardName: 'Monkey.D.Luffy',
    setId: 'OP-05',
    setName: 'Awakening of the New Era',
    cardNumber: 'OP05-119',
    variantKey: 'normal',
    uniqueIdentifier: 'OP-05::OP05-119::Monkey.D.Luffy',
    language: 'en',
  };
  const POKEMON_119 = print(
    'swsh7-119|holofoil',
    'Duraludon V',
    'Evolving Skies',
    '119',
    'holofoil',
    {
      setMaxNumber: 203,
    }
  );

  it('a One Piece listing in the Pokemon feed never takes the price of a Pokemon print with its number', () => {
    for (const title of [
      'Monkey D Luffy OP05-119 SEC One Piece Awakening of the New Era',
      'One Piece Card Game Luffy 119 Secret Rare English',
    ]) {
      const verdict = judgeListing({ title, game: 'pokemon' }, [POKEMON_119]);
      expect(verdict.decision).toBe('reject');
    }
  });

  it('a Pokemon listing in the One Piece feed never takes the price of a One Piece print', () => {
    for (const title of [
      'Charizard ex 119/165 Pokemon 151 Holo',
      'Pokemon Luffy 119/203 Evolving Skies custom',
    ]) {
      const verdict = judgeListing({ title, game: 'onepiece' }, [OP_LUFFY]);
      expect(verdict.decision).toBe('reject');
    }
  });

  it('the right game still matches its own print', () => {
    const verdict = judgeListing(
      { title: 'Monkey D Luffy OP05-119 SEC Awakening of the New Era', game: 'onepiece' },
      [OP_LUFFY]
    );
    expect(verdict.decision === 'match' ? verdict.card.uniqueIdentifier : verdict.decision).toBe(
      OP_LUFFY.uniqueIdentifier
    );
  });
});
