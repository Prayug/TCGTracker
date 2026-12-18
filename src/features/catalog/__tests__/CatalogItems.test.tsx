import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnyCard } from '../../../utils/cardPrice';
import { CatalogGrid, CatalogTable } from '../CatalogItems';

const luffyP2 = {
  id: 'OP-05::OP05-119_p2::Monkey.D.Luffy (Parallel)',
  name: 'Monkey.D.Luffy (Parallel)',
  number: 'OP05-119',
  cardImageId: 'OP05-119_p2',
  set: { id: 'OP-05', name: 'Awakening of the New Era' },
  images: { small: '', large: '' },
} as unknown as AnyCard;

function renderGrid() {
  const actions = { onOpen: vi.fn(), onAdd: vi.fn(), onPreview: vi.fn() };
  render(<CatalogGrid cards={[luffyP2]} game="onepiece" {...actions} />);
  return actions;
}

describe('catalog result tiles', () => {
  it('opens research from the name and the quick preview from the art', async () => {
    const actions = renderGrid();
    const name = screen.getByRole('link', { name: 'Monkey.D.Luffy (Parallel)' });
    // A real address, so a collector can open several prints in tabs.
    expect(name).toHaveAttribute('href', `/card/${encodeURIComponent(luffyP2.id)}`);

    await userEvent.click(name);
    expect(actions.onOpen).toHaveBeenCalledWith(luffyP2);
    expect(actions.onPreview).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /^Monkey\.D\.Luffy \(Parallel\),/ }));
    expect(actions.onPreview).toHaveBeenCalledTimes(1);
    expect(actions.onOpen).toHaveBeenCalledTimes(1);
  });

  it('leaves a modified click on the name to the browser', () => {
    const actions = renderGrid();
    const name = screen.getByRole('link', { name: 'Monkey.D.Luffy (Parallel)' });
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...modifier });
      name.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    fireEvent.click(name, { button: 1 });
    expect(actions.onOpen).not.toHaveBeenCalled();
  });

  it('names a parallel art by its image id, since every art shares the number', () => {
    renderGrid();
    expect(screen.getByText(/No\. OP05-119_p2/)).toBeInTheDocument();
  });

  it('keeps the parallel image id in the research list too', () => {
    render(<CatalogTable cards={[luffyP2]} game="onepiece" onOpen={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.getAllByText(/OP05-119_p2/).length).toBeGreaterThan(0);
  });
});
