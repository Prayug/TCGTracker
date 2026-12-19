import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AmbiguousPrint } from '../AmbiguousPrint';

// Two printings carrying one image id: the original and a reprint in another set.
const candidates = [
  {
    catalogId: 'OP-05::OP05-119::Monkey.D.Luffy',
    cardImageId: 'OP05-119',
    cardSetId: 'OP05-119',
    cardName: 'Monkey.D.Luffy',
    setId: 'OP-05',
    setName: 'Awakening of the New Era',
  },
  {
    catalogId: 'PRB-01::OP05-119::Monkey.D.Luffy',
    cardImageId: 'OP05-119',
    cardSetId: 'OP05-119',
    cardName: 'Monkey.D.Luffy',
    setId: 'PRB-01',
    setName: 'Premium Booster',
  },
];

describe('AmbiguousPrint', () => {
  it('each choice opens its own printing, never the shared image id it came from', () => {
    render(
      <MemoryRouter>
        <AmbiguousPrint candidates={candidates} />
      </MemoryRouter>
    );
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).toHaveLength(2);
    expect(new Set(hrefs).size).toBe(2);
    expect(hrefs.some((h) => h === '/card/OP05-119')).toBe(false);
    expect(
      hrefs.every((h) => h?.includes('OP05-119%3A%3AMonkey') || h?.includes('OP05-119::Monkey'))
    ).toBe(true);
    // The set tells the printings apart; the shared image id would not.
    expect(screen.getByText('OP-05')).toBeTruthy();
    expect(screen.getByText('PRB-01')).toBeTruthy();
    // Catalog order, nothing chosen by price.
    expect(screen.getByText(/2 printings share this image/)).toBeTruthy();
  });
});
