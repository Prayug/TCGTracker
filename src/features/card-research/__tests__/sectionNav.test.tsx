import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SectionNav } from '../SectionNav';
import { pageNav } from '../researchNav';

function page() {
  return render(
    <div>
      <SectionNav
        links={[
          { id: 'seller', label: 'Seller’s price' },
          { id: 'history', label: 'Observed prices' },
        ]}
      />
      <section id="seller">
        <h2>Is the seller’s price good for this copy?</h2>
      </section>
      <section id="history">
        <h2>Observed prices</h2>
      </section>
    </div>
  );
}

describe('SectionNav', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('jumps to a section without adding a history entry, so Back returns to search', () => {
    window.history.replaceState(null, '', '/card/swsh7-215?finish=holofoil');
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const push = vi.spyOn(window.history, 'pushState');
    const before = window.history.length;
    page();
    fireEvent.click(screen.getByRole('link', { name: 'Observed prices' }));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    expect(window.history.length).toBe(before);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/card/swsh7-215?finish=holofoil#history'
    );
    push.mockRestore();
  });

  it('moves focus to the section heading', () => {
    Element.prototype.scrollIntoView = vi.fn();
    page();
    fireEvent.click(screen.getByRole('link', { name: 'Seller’s price' }));
    expect(document.activeElement?.textContent).toBe('Is the seller’s price good for this copy?');
  });

  it('leaves modified clicks to the browser', () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    page();
    fireEvent.click(screen.getByRole('link', { name: 'Observed prices' }), { ctrlKey: true });
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe('pageNav', () => {
  it('follows the reading order: prints, seller check, history, grading, sales, recommendation, details', () => {
    const ids = pageNav('pokemon').map((n) => n.id);
    const order = ['sheet', 'seller', 'history', 'grading', 'sales', 'research', 'details'];
    expect(ids.filter((id) => order.includes(id))).toEqual(order);
  });

  it('has no recommendation anchor for One Piece, where no analysis exists', () => {
    expect(pageNav('onepiece').map((n) => n.id)).not.toContain('research');
  });

  it('gives every anchor a unique id', () => {
    const ids = pageNav('pokemon').map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
