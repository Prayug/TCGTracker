import { pricing } from '@tcgtracker/shared';
import { nativeSha256Hex } from '../nativeSha256';

describe('nativeSha256Hex', () => {
  it.each([
    ['empty', ''],
    ['ascii', 'price_history:tcgcsv:swsh7|215|umbreonvmax|holofoil:2026-12-18'],
    ['the separators a trace uses', 'a\u0001b\u0002c\u0003d'],
    ['accents', 'Pokémon Flabébé'],
    ['Japanese', 'イーブイヒーローズ'],
    ['a surrogate pair', 'card 🎴 name'],
    ['a lone high surrogate', 'broken \ud83c name'],
    ['a lone low surrogate', 'broken \udfb4 name'],
    ['long', 'Umbreon é🎴'.repeat(5000)],
  ])('gives the portable digest: %s', (_name, text) => {
    expect(nativeSha256Hex(text)).toBe(pricing.sha256Hex(text));
  });
});
