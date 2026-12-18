import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchCatalog } from '../searchCatalog';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

afterEach(() => vi.unstubAllGlobals());

describe('searchCatalog', () => {
  it('asks the catalog search closest first and marks the exact print', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      json({
        data: [
          { id: 'swsh7-215', name: 'Umbreon VMAX', images: {}, searchMatch: { exact: true } },
          { id: 'swsh7-95', name: 'Umbreon VMAX', images: {}, searchMatch: { exact: false } },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const hits = await searchCatalog('pokemon', ' Umbreon 215 ', { limit: 5 });
    expect(hits.map((h) => [h.card.id, h.exact])).toEqual([
      ['swsh7-215', true],
      ['swsh7-95', false],
    ]);
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toBe('/api/cards/browse');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: 'Umbreon 215',
      language: 'en',
      sort: 'relevance',
      limit: '5',
    });
  });

  it('searches Japanese for Japanese script whatever language was asked', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await searchCatalog('pokemon', 'リザードンex', { language: 'en' });
    expect(new URL(fetchMock.mock.calls[0][0] as string).searchParams.get('language')).toBe('ja');
  });

  it('asks the One Piece search and keeps every parallel art', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      json({
        data: ['OP05-119', 'OP05-119_p1', 'OP05-119_p2'].map((imageId) => ({
          id: `OP-05::${imageId}::Monkey.D.Luffy`,
          name: 'Monkey.D.Luffy',
          cardImageId: imageId,
          searchMatch: { exact: true, score: 900 },
        })),
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const hits = await searchCatalog('onepiece', 'OP05-119');
    expect(hits).toHaveLength(3);
    expect(hits.every((h) => h.exact)).toBe(true);
    expect(new URL(fetchMock.mock.calls[0][0] as string).pathname).toBe('/api/cards/onepiece');
  });

  it('does not ask for an empty query or a one-letter One Piece query', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await searchCatalog('pokemon', '   ')).toEqual([]);
    expect(await searchCatalog('onepiece', 'L')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a failed search instead of an empty answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })));
    await expect(searchCatalog('pokemon', 'charizard')).rejects.toThrow(
      'Catalog search failed (500)'
    );
  });
});
