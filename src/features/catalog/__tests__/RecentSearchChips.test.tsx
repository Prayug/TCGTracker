import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RecentSearchChips } from '../RecentSearchChips';
import { readRecentSearches, recordRecentSearch } from '../recentSearches';

beforeEach(() => localStorage.clear());

describe('RecentSearchChips', () => {
  it('shows nothing until a search has been kept', () => {
    const { container } = render(<RecentSearchChips game="pokemon" onSearch={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("searches again from a chip, for the current game's list only", async () => {
    recordRecentSearch('pokemon', 'charizard 4/102');
    recordRecentSearch('pokemon', 'umbreon 215');
    recordRecentSearch('onepiece', 'OP05-119');
    const onSearch = vi.fn();
    render(<RecentSearchChips game="pokemon" onSearch={onSearch} />);

    const group = screen.getByRole('group', { name: 'Recent searches' });
    const chips = within(group)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(chips).toEqual(['umbreon 215', 'charizard 4/102', 'Clear']);

    await userEvent.setup().click(within(group).getByRole('button', { name: 'charizard 4/102' }));
    expect(onSearch).toHaveBeenCalledWith('charizard 4/102');
  });

  it('clears the list for this game and hides the row', async () => {
    recordRecentSearch('pokemon', 'pikachu');
    recordRecentSearch('onepiece', 'luffy');
    render(<RecentSearchChips game="pokemon" onSearch={vi.fn()} />);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Clear recent searches' }));

    expect(screen.queryByRole('group', { name: 'Recent searches' })).toBeNull();
    expect(readRecentSearches('pokemon')).toEqual([]);
    expect(readRecentSearches('onepiece')).toEqual(['luffy']);
  });
});
