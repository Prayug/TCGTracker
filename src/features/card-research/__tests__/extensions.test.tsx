import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ExtensionSlot } from '../ExtensionSlot';
import {
  extensionNav,
  extensionsFor,
  validExtensions,
  type ResearchExtension,
  type ResearchExtensionProps,
} from '../extensions';
import { toVaultCard } from '../vaultHandoff';
import type { PokemonCard } from '../../../types/pokemon';

const context: ResearchExtensionProps = {
  cardId: 'base1-4',
  game: 'pokemon',
  finish: 'unlimitedHolofoil',
  cardName: 'Charizard',
  setId: 'base1',
};

function ext(over: Partial<ResearchExtension> & Pick<ResearchExtension, 'id'>): ResearchExtension {
  return {
    title: over.id,
    anchor: over.id,
    placement: 'after-history',
    load: () =>
      Promise.resolve({
        default: (p: ResearchExtensionProps) => (
          <p>
            {over.id} for {p.cardId} {p.finish}
          </p>
        ),
      }),
    ...over,
  };
}

describe('research extension registry', () => {
  it('orders entries by placement, then order, then id, and filters by game', () => {
    const list = [
      ext({ id: 'zeta', order: 10 }),
      ext({ id: 'alpha', order: 10 }),
      ext({ id: 'early', order: 1 }),
      ext({ id: 'tail', placement: 'end' }),
      ext({ id: 'op-only', games: ['onepiece'] }),
    ];
    expect(extensionsFor('after-history', 'pokemon', list).map((e) => e.id)).toEqual([
      'early',
      'alpha',
      'zeta',
    ]);
    expect(extensionsFor('after-history', 'onepiece', list).map((e) => e.id)).toContain('op-only');
    expect(extensionNav('pokemon', list).map((e) => e.anchor)).toEqual([
      'early',
      'alpha',
      'zeta',
      'tail',
    ]);
  });

  it('leaves out reserved or duplicate anchors and duplicate ids so navigation stays unique', () => {
    const list = [
      ext({ id: 'one', anchor: 'replay' }),
      ext({ id: 'two', anchor: 'replay' }),
      ext({ id: 'one', anchor: 'other' }),
      ext({ id: 'clash', anchor: 'history' }),
      ext({ id: 'bad', anchor: 'Not An Anchor' }),
    ];
    expect(validExtensions(list).map((e) => e.id)).toEqual(['one']);
  });

  it('renders a registered section for the print on screen', async () => {
    render(
      <ExtensionSlot
        placement="after-history"
        context={context}
        registry={[ext({ id: 'replay' })]}
      />
    );
    expect(await screen.findByText('replay for base1-4 unlimitedHolofoil')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'replay' })).toBeInTheDocument();
  });

  it('a broken extension shows a recoverable state and never takes the others down', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => {
      throw new Error('boom');
    };
    const registry = [
      ext({
        id: 'broken',
        title: 'Date scrubber',
        load: () => Promise.resolve({ default: Broken }),
      }),
      ext({ id: 'healthy', order: 200 }),
    ];
    render(<ExtensionSlot placement="after-history" context={context} registry={registry} />);
    expect(await screen.findByText('healthy for base1-4 unlimitedHolofoil')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Date scrubber didn’t load');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    spy.mockRestore();
  });
});

describe('add to vault hand-off', () => {
  it('names the selected finish and its headline value, not the record default', () => {
    const card = {
      id: 'base1-4',
      name: 'Charizard',
      number: '4',
      set: { id: 'base1', name: 'Base', releaseDate: '1999/01/09', total: 102 },
      preferredVariant: 'holofoil',
      marketPrice: 6804,
      tcgplayer: {
        prices: { unlimitedHolofoil: { market: 486 }, '1stEditionHolofoil': { market: 6804 } },
      },
    } as unknown as PokemonCard;
    const handed = toVaultCard(card, 'unlimitedHolofoil', 486);
    expect(handed.preferredVariant).toBe('unlimitedHolofoil');
    expect(handed.marketPrice).toBe(486);
    // Unknown stays unknown rather than keeping another finish's price.
    expect(toVaultCard(card, 'unlimitedHolofoil', null).marketPrice).toBeUndefined();
    // The record itself is not mutated.
    expect(card.preferredVariant).toBe('holofoil');
  });
});
