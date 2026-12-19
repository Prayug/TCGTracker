import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { JournalExample } from '../JournalExample';

describe('JournalExample', () => {
  it('works its after-cost result out from its own inputs', () => {
    render(<JournalExample />);
    expect(screen.getByText('Example entry, invented card')).toBeInTheDocument();
    // $61.00 mark less a 13% fee ($7.93) and $1.00 postage, against $54.00 paid.
    expect(screen.getByText('-$1.93')).toBeInTheDocument();
    expect(screen.getByText(/Market \$61\.00, \+\$7\.00 \(\+13\.0%\)/)).toBeInTheDocument();
  });
});
