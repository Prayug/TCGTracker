import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheService } from '../cacheService';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const card = (id: string) => ({ id, name: 'Umbreon VMAX', images: { small: '', large: '' } });

// A fresh module per test: the "server predates the catalog search" flag is module state.
async function api() {
  vi.resetModules();
  return (await import('../pokemonApi')).pokemonApi;
}

beforeEach(() => cacheService.clear());
afterEach(() => vi.unstubAllGlobals());

describe('pokemonApi.searchCards', () => {
  it('asks the catalog search, closest first, for a one-language search', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, { data: [card('swsh7-215')] }));
    vi.stubGlobal('fetch', fetchMock);
    const cards = await (await api()).searchCards('Umbreon 215', undefined, 8);
    expect(cards.map((c) => c.id)).toEqual(['swsh7-215']);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe('/api/cards/browse');
    expect(url.searchParams.get('sort')).toBe('relevance');
    expect(url.searchParams.get('limit')).toBe('8');
    expect(url.searchParams.get('language')).toBe('en');
  });

  it('falls back to the older search on a server without the catalog search', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(404, { error: 'Not found' }))
      .mockImplementation(async () => json(200, { data: [card('swsh7-95')] }));
    vi.stubGlobal('fetch', fetchMock);
    const pokemonApi = await api();
    expect((await pokemonApi.searchCards('umbreon')).map((c) => c.id)).toEqual(['swsh7-95']);
    expect(new URL(String(fetchMock.mock.calls[1][0])).pathname).toBe('/api/cards/pokemon');
    // Remembered: the next search goes straight to the older endpoint.
    await pokemonApi.searchCards('espeon');
    expect(new URL(String(fetchMock.mock.calls[2][0])).pathname).toBe('/api/cards/pokemon');
  });

  it('searches Japanese cards for Japanese script, half-width kana included', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json(200, { data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const pokemonApi = await api();
    await pokemonApi.searchCards('ﾘｻﾞｰﾄﾞﾝ', undefined, 8);
    await pokemonApi.searchCards('ぶらっきー', undefined, 8);
    const languages = fetchMock.mock.calls.map(([input]) =>
      new URL(String(input)).searchParams.get('language')
    );
    expect(languages).toEqual(['ja', 'ja']);
  });

  it('keeps set-scoped and all-language searches on the older search', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json(200, { data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const pokemonApi = await api();
    await pokemonApi.searchCards('umbreon', 'swsh7');
    await pokemonApi.searchCards('umbreon', undefined, 60, 'all');
    for (const call of fetchMock.mock.calls) {
      expect(new URL(String(call[0])).pathname).toBe('/api/cards/pokemon');
    }
  });
});
