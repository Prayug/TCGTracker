import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SellerCheck } from '../SellerCheck';

const observed = [
  { date: '2026-12-01', price: 1400 },
  { date: '2026-12-10', price: 1450 },
  { date: '2026-12-18', price: 1482 },
];
const basis = { cents: 148_200, date: '2026-12-18', stale: false };

function check(key: string, props: Partial<Parameters<typeof SellerCheck>[0]> = {}) {
  return (
    <SellerCheck
      key={key}
      printKey={key}
      printLabel="Umbreon VMAX, Holofoil"
      basis={basis}
      observed={observed}
      paidCents={null}
      onLogPurchase={vi.fn()}
      {...props}
    />
  );
}

describe('SellerCheck', () => {
  it('answers the seller’s price for this exact print', () => {
    render(check('swsh7-215:holofoil'));
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '1300' } });
    expect(screen.getByText('$1,300.00 is under every price observed here')).toBeTruthy();
    expect(screen.getAllByText(/Confirm it is this exact print and finish/)).toHaveLength(1);
    expect(screen.getByText(/Log what you paid once the print and finish check out/)).toBeTruthy();
  });

  it('withholds the call for a worn copy priced under the Near Mint basis', () => {
    render(check('swsh7-215:holofoil'));
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '1300' } });
    fireEvent.click(screen.getByLabelText('Lightly Played'));
    expect(screen.getByText(/No call on \$1,300\.00 for a lightly played copy/)).toBeTruthy();
    expect(screen.getByText(/What would settle it/)).toBeTruthy();
  });

  it('says there is nothing to hold the price against when no price is on file', () => {
    render(check('swsh7-152:normal', { basis: null, observed: [] }));
    expect(screen.getByText(/No price is on file for Umbreon VMAX, Holofoil/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '3' } });
    expect(screen.getByText(/No call on \$3\.00/)).toBeTruthy();
  });

  it('switching print clears the previous print’s quote and verdict', () => {
    const { rerender } = render(check('base1-4:1stEditionHolofoil'));
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '1300' } });
    expect(screen.queryByText(/under every price observed/)).toBeTruthy();
    rerender(check('base1-4:unlimitedHolofoil', { basis: { ...basis, cents: 48_600 } }));
    expect(screen.queryByText(/under every price observed/)).toBeNull();
    expect((screen.getByLabelText('Seller’s price') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/\$486\.00 basis/)).toBeTruthy();
  });
});
