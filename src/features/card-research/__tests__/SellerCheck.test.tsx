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

describe('SellerCheck comps', () => {
  it('places supported comps on the same scale, each saying what kind of figure it is', () => {
    render(
      <SellerCheck
        printKey="base1-4:unlimitedHolofoil"
        printLabel="Charizard, Unlimited Holofoil"
        basis={{ cents: 48_600, date: '2026-12-18', stale: false }}
        observed={observed}
        paidCents={null}
        comps={[
          {
            key: 'ask',
            label: 'Lowest ask',
            cents: 43_000,
            detail: 'Lowest listing: an asking price, not a sale.',
          },
        ]}
        onLogPurchase={vi.fn()}
      />
    );
    expect(screen.getAllByText(/Lowest ask/).length).toBeGreaterThan(0);
  });

  it('a comp keyed like the seller’s own mark never collides with it', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      check('base1-4:unlimitedHolofoil', {
        basis: { cents: 48_600, date: '2026-12-18', stale: false },
        comps: [{ key: 'ask', label: 'Lowest ask', cents: 43_000, detail: 'An asking price.' }],
      })
    );
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '450' } });
    expect(screen.getAllByText(/Lowest ask/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Seller/).length).toBeGreaterThan(0);
    const dupes = errors.mock.calls.filter((c) => String(c[0]).includes('same key'));
    errors.mockRestore();
    expect(dupes).toHaveLength(0);
  });
});

describe('SellerCheck resale when fees exceed the price', () => {
  // A $1 card: the default 13.25% fee, $0.30 a sale and $1 postage take $1.43, so the sale nets -$0.43.
  const cheap = { cents: 100, date: '2026-12-18', stale: false };
  const cheapObserved = [
    { date: '2026-12-01', price: 0.95 },
    { date: '2026-12-10', price: 1 },
    { date: '2026-12-18', price: 1.05 },
  ];

  it('the raw resale reads as a loss, not as money kept', () => {
    render(check('cheap-1:normal', { basis: cheap, observed: cheapObserved }));
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '0.50' } });
    expect(screen.queryByText(/you keep/)).toBeNull();
    const label = screen.getByText(/Resold raw at \$1\.00, after fees you lose/);
    expect(label.nextElementSibling?.textContent).toMatch(/^\$0\.43/);
  });

  it('the raw-or-graded line says selling raw loses money', () => {
    render(
      check('cheap-1:normal', {
        basis: cheap,
        observed: cheapObserved,
        slabs: [{ key: 'psa10', label: 'PSA 10', cents: 5_000 }],
      })
    );
    fireEvent.change(screen.getByLabelText('Seller’s price'), { target: { value: '0.50' } });
    expect(screen.queryByText(/you keep/)).toBeNull();
    expect(
      screen.getByText('Sells at the $1.00 basis; selling it loses $0.43 after fees and postage.')
    ).toBeTruthy();
  });
});
