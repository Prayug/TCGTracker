import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { NotFoundPage } from '../NotFoundPage';
import {
  isKnownPath,
  nearestRoute,
  searchWordsFrom,
  typoDistance,
} from '../../components/layout/nearestRoute';

function Where() {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/browse" element={<p>Catalog page</p>} />
        <Route path="/sets/:setId" element={<p>Set page</p>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <Where />
    </MemoryRouter>
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
});

describe('nearestRoute', () => {
  it('drops trailing segments down to a route that exists', () => {
    expect(nearestRoute('/sets/swsh7/oops')).toBe('/sets/swsh7');
    expect(nearestRoute('/card/sv3-125/extra/bits')).toBe('/card/sv3-125');
    expect(nearestRoute('/settings/billing')).toBe('/settings');
  });

  it('corrects a mistyped first word, keeping the rest when it still fits', () => {
    expect(nearestRoute('/vualt')).toBe('/vault');
    expect(nearestRoute('/stes/swsh7')).toBe('/sets/swsh7');
    expect(nearestRoute('/deal')).toBe('/deals');
  });

  it('maps area names from the rail to their pages', () => {
    expect(nearestRoute('/collection')).toBe('/vault');
    expect(nearestRoute('/discover')).toBe('/browse');
    expect(nearestRoute('/home')).toBe('/');
  });

  it('suggests nothing when nothing is close, and never a development route', () => {
    expect(nearestRoute('/zzzzqqq')).toBeNull();
    expect(nearestRoute('/dev/specimen')).toBeNull();
    expect(nearestRoute('/')).toBeNull();
  });

  it('counts a swap of neighbouring letters as one edit', () => {
    expect(typoDistance('vualt', 'vault')).toBe(1);
    expect(typoDistance('sets', 'sets')).toBe(0);
    expect(typoDistance('', 'abc')).toBe(3);
  });

  it('knows which paths are pages', () => {
    expect(isKnownPath('/binders?page=2')).toBe(true);
    expect(isKnownPath('/sets/swsh7')).toBe(true);
    expect(isKnownPath('/')).toBe(true);
    expect(isKnownPath('/sets/swsh7/oops')).toBe(false);
  });

  it('reads search words from the end of the path', () => {
    expect(searchWordsFrom('/charizard-ex')).toBe('charizard ex');
    expect(searchWordsFrom('/old/Pikachu%20VMAX')).toBe('Pikachu VMAX');
    expect(searchWordsFrom('/123/456')).toBe('');
    expect(searchWordsFrom('/bad%E0%A4%A')).toBe('bad%E0%A4%A');
    expect(searchWordsFrom('/vault')).toBe('');
  });
});

describe('NotFoundPage', () => {
  it('names the bad address and offers the nearest page instead of redirecting', async () => {
    const user = userEvent.setup();
    renderAt('/sets/swsh7/oops');
    expect(
      screen.getByRole('heading', { level: 1, name: 'No page at this address' })
    ).toBeVisible();
    expect(screen.getByText('/sets/swsh7/oops', { selector: 'span' })).toBeVisible();
    expect(screen.getByTestId('where')).toHaveTextContent('/sets/swsh7/oops');

    // "oops" explains nothing: the search is left empty when a nearby page exists.
    expect(screen.getByRole('searchbox', { name: 'Search the catalog' })).toHaveValue('');
    await user.click(screen.getByRole('link', { name: 'Go to Sets, /sets/swsh7' }));
    // The router commits a navigation after the click resolves: wait for the new page.
    expect(await screen.findByText('Set page')).toBeVisible();
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/sets\/swsh7$/);
  });

  it('searches the catalog with words taken from the link', async () => {
    const user = userEvent.setup();
    renderAt('/charizard-ex');
    const box = screen.getByRole('searchbox', { name: 'Search the catalog' });
    expect(box).toHaveValue('charizard ex');
    await user.clear(box);
    await user.type(box, 'umbreon vmax{Enter}');
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/browse?q=umbreon%20vmax')
    );
  });

  it('lists every area, opening each where the collector last was', () => {
    // The shell remembered the bad address itself for Discover: it is not offered back.
    window.sessionStorage.setItem(
      'tcg.nav.last',
      JSON.stringify({ collection: '/binders', discover: '/sets/swsh7/oops/no' })
    );
    renderAt('/no/such/page');
    const places = screen.getByRole('list');
    const links = Array.from(places.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/', '/browse', '/binders', '/money-flow', '/trade']);
    expect(screen.queryByRole('link', { name: /^Go to/ })).not.toBeInTheDocument();
  });
});
