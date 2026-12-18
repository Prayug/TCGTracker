import { describe, expect, it } from 'vitest';
import type { PokemonCard } from '../../../types/pokemon';
import { finishOptions, initialFinish } from '../useCardResearch';

/** Base Set Charizard as the seed carries it: two keys for one print, and a dearer 1st Edition. */
function charizard(preferredVariant: string): PokemonCard {
  return {
    id: 'base1-4',
    name: 'Charizard',
    number: '4',
    set: { id: 'base1', name: 'Base' },
    preferredVariant,
    tcgplayer: {
      prices: {
        '1stEditionHolofoil': { market: 6804 },
        holofoil: { market: 486 },
        unlimitedHolofoil: { market: 486 },
      },
    },
  } as unknown as PokemonCard;
}

describe('the finish a card opens on', () => {
  it('lists one option per print: holofoil and unlimitedHolofoil are the same print', () => {
    const keys = finishOptions(charizard('holofoil'), false).map((f) => f.key);
    expect(keys).toEqual(['unlimitedHolofoil', '1stEditionHolofoil']);
    expect(finishOptions(charizard('holofoil'), false).map((f) => f.label)).toEqual([
      'Unlimited Holofoil',
      '1st Edition Holofoil',
    ]);
  });

  it('opens on the fixed resolver order, never the dearest finish or a price-chosen preferred variant', () => {
    // The backend has set preferredVariant from the dearest listing (1st Edition first).
    const card = charizard('1stEditionHolofoil');
    expect(initialFinish(finishOptions(card, false), null)).toBe('unlimitedHolofoil');
    expect(initialFinish(finishOptions(charizard('holofoil'), false), null)).toBe(
      'unlimitedHolofoil'
    );
  });

  it('opens on the finish the URL names, matched by print rather than spelling', () => {
    const options = finishOptions(charizard('holofoil'), false);
    expect(initialFinish(options, '1stEditionHolofoil')).toBe('1stEditionHolofoil');
    expect(initialFinish(options, '1st Edition Holofoil')).toBe('1stEditionHolofoil');
    expect(initialFinish(options, 'holofoil')).toBe('unlimitedHolofoil');
    // A finish this card does not have falls back to the fixed order.
    expect(initialFinish(options, 'reverseHolofoil')).toBe('unlimitedHolofoil');
  });

  it('is the same whatever the order of the price keys', () => {
    const card = charizard('holofoil');
    const prices = card.tcgplayer!.prices as Record<string, unknown>;
    const reversed = {
      ...card,
      tcgplayer: { prices: Object.fromEntries(Object.entries(prices).reverse()) },
    } as unknown as PokemonCard;
    expect(finishOptions(reversed, false).map((f) => f.key)).toEqual(
      finishOptions(card, false).map((f) => f.key)
    );
  });
});
