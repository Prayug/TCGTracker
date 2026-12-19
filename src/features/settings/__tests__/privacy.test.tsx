import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HideMoneyToggle, PrivateDetail, PrivateMoney } from '../Private';
import { MONEY_MASK, privacyStore, setPrivacy, useMoneyMask } from '../privacy';

function Tick() {
  const mask = useMoneyMask();
  return <span data-testid="tick">{mask('$1,250')}</span>;
}

afterEach(() => {
  act(() => privacyStore.reset());
  window.localStorage.clear();
});

describe('privacy', () => {
  it('shows personal amounts and details by default', () => {
    render(
      <>
        <p>
          <PrivateMoney>$412.00</PrivateMoney>
        </p>
        <p>
          <PrivateDetail>Binder shelf B</PrivateDetail>
        </p>
      </>
    );
    expect(screen.getByText('$412.00')).toBeInTheDocument();
    expect(screen.getByText('Binder shelf B')).toBeInTheDocument();
  });

  it('hides money without touching details, and the reverse', () => {
    render(
      <>
        <p>
          <PrivateMoney>$412.00</PrivateMoney>
        </p>
        <p>
          <PrivateDetail>Binder shelf B</PrivateDetail>
        </p>
        <Tick />
      </>
    );
    act(() => setPrivacy({ hideMoney: true }));
    expect(screen.queryByText('$412.00')).not.toBeInTheDocument();
    expect(screen.getByText('Amount hidden')).toBeInTheDocument();
    expect(screen.getByTestId('tick')).toHaveTextContent(MONEY_MASK);
    expect(screen.getByText('Binder shelf B')).toBeInTheDocument();

    act(() => setPrivacy({ hideMoney: false, hideDetails: true }));
    expect(screen.getByText('$412.00')).toBeInTheDocument();
    expect(screen.queryByText('Binder shelf B')).not.toBeInTheDocument();
    expect(screen.getByTestId('tick')).toHaveTextContent('$1,250');
  });

  it('the mask does not reveal the size of the amount', () => {
    act(() => setPrivacy({ hideMoney: true }));
    const { container } = render(
      <>
        <PrivateMoney>$4.00</PrivateMoney>
        <PrivateMoney>$1,204,400.00</PrivateMoney>
      </>
    );
    const masks = Array.from(container.querySelectorAll('[data-private="money"]'));
    expect(masks).toHaveLength(2);
    expect(masks[0].textContent).toBe(masks[1].textContent);
  });

  it('the toggle is a pressed-state button that persists the choice', async () => {
    render(<HideMoneyToggle />);
    const button = screen.getByRole('button', { name: 'Hide my values' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(button);
    expect(screen.getByRole('button', { name: 'Values hidden' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(JSON.parse(window.localStorage.getItem('tcg.privacy')!).data.hideMoney).toBe(true);
  });
});
