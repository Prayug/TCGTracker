import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ShowExample } from '../ShowExample';

describe('ShowExample', () => {
  it('works one table out from its own inputs and never counts the unknown as $0', () => {
    render(<ShowExample />);
    expect(screen.getByText(/Example table, invented cards/)).toBeInTheDocument();
    // 90% of $60 + $40; the unpriced promo is left out, not valued at $0.
    expect(screen.getByText('Most to offer').nextElementSibling).toHaveTextContent('$90.00');
    expect(screen.getByText('Budget left after').nextElementSibling).toHaveTextContent('$210.00');
    expect(screen.getByRole('row', { name: /Promo/ })).toHaveTextContent(/Unknown\s*left out/);
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
  });
});
