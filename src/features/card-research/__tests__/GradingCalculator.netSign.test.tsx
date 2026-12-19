import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { GradingCalculator } from '../GradingCalculator';

describe('GradingCalculator when selling raw costs more than it fetches', () => {
  it('shows the raw net as a loss, never as a positive amount', () => {
    // $1.00 raw: the default 13.25% fee, $0.30 a sale and $1.00 postage leave -$0.43.
    render(
      <GradingCalculator
        rawPrice={1}
        gradedRows={[{ grader: 'psa', grade: '10', price: 50, soldListings: 3 }]}
      />
    );
    expect(screen.getByText('Selling raw now nets').nextElementSibling?.textContent).toBe('-$0.43');
    const rawRow = screen.getByText('Sell raw instead').closest('tr');
    expect(rawRow?.textContent).toContain('-$0.43');
  });

  it('shows a slab whose sale nets less than nothing as a loss', () => {
    // A $5.00 slab: 13.25% fee, $0.30 a sale and $5.00 postage leave -$0.96.
    render(
      <GradingCalculator
        rawPrice={1}
        gradedRows={[
          { grader: 'psa', grade: '10', price: 50, soldListings: 3 },
          { grader: 'psa', grade: '7', price: 5, soldListings: 3 },
        ]}
      />
    );
    const slabRow = screen.getAllByRole('row').find((row) => row.cells[0]?.textContent === 'PSA 7');
    expect(slabRow?.cells[2]?.textContent).toBe('-$0.96');
  });
});
