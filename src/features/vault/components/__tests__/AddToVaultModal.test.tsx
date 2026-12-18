import { describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import type { PokemonCard } from '../../../../types/pokemon';
import { AddToVaultModal } from '../AddToVaultModal';

// focus-trap needs a layout engine to find tabbable nodes, which jsdom lacks.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('../../../../components/exchange/CardArt', () => ({
  CardArt: () => <div data-testid="card-art" />,
}));
vi.mock('../../../../components/common/Toast', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const charizard = {
  id: 'base1-4',
  name: 'Charizard',
  number: '4',
  set: { id: 'base1', name: 'Base', series: 'Base' },
  images: { small: '', large: '' },
} as unknown as PokemonCard;

const blastoise = {
  ...charizard,
  id: 'base1-2',
  name: 'Blastoise',
  number: '2',
} as unknown as PokemonCard;

function priceField(): HTMLInputElement {
  return screen.getByLabelText('Price paid per card') as HTMLInputElement;
}

describe('AddToVaultModal keeps what the collector typed', () => {
  it('keeps a typed price when the page re-renders with a new card object', () => {
    const props = { isOpen: true, onClose: vi.fn(), finish: '1stEditionHolofoil' };
    const { rerender } = render(
      <AddToVaultModal {...props} card={charizard} marketReferenceCents={40000} />,
    );
    fireEvent.change(priceField(), { target: { value: '400' } });

    // Same card, new object identity and a refreshed reference: a parent
    // re-render, not a new dialog. The typed price must survive it.
    rerender(
      <AddToVaultModal {...props} card={{ ...charizard }} marketReferenceCents={41000} />,
    );
    expect(priceField().value).toBe('400');
  });

  it('starts empty again when it is closed and opened', () => {
    const props = { onClose: vi.fn(), finish: '1stEditionHolofoil' };
    const { rerender } = render(<AddToVaultModal {...props} isOpen card={charizard} />);
    fireEvent.change(priceField(), { target: { value: '400' } });

    rerender(<AddToVaultModal {...props} isOpen={false} card={charizard} />);
    rerender(<AddToVaultModal {...props} isOpen card={charizard} />);
    expect(priceField().value).toBe('');
  });

  it('starts empty again when it opens for another card or finish', () => {
    const props = { isOpen: true, onClose: vi.fn() };
    const { rerender } = render(
      <AddToVaultModal {...props} card={charizard} finish="1stEditionHolofoil" />,
    );
    fireEvent.change(priceField(), { target: { value: '400' } });

    rerender(<AddToVaultModal {...props} card={charizard} finish="unlimitedHolofoil" />);
    expect(priceField().value).toBe('');

    fireEvent.change(priceField(), { target: { value: '120' } });
    rerender(<AddToVaultModal {...props} card={blastoise} finish="unlimitedHolofoil" />);
    expect(priceField().value).toBe('');
  });

  it('prefills only a cost the caller knows', () => {
    render(
      <AddToVaultModal
        isOpen
        onClose={vi.fn()}
        card={charizard}
        initialPurchasePrice={12.5}
        marketReferenceCents={40000}
      />,
    );
    expect(priceField().value).toBe('12.50');
  });
});
