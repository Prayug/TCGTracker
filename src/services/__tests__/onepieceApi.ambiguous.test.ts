import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnePieceAmbiguousIdError, onePieceApi } from '../onepieceApi';
import { cacheService } from '../cacheService';

const candidates = ['OP05-119_p1', 'OP05-119_p1'].map((imageId, i) => ({
  catalogId: `OP-05::${imageId}::Monkey.D.Luffy (Parallel ${i + 1})`,
  cardImageId: imageId,
  cardSetId: 'OP05-119',
  cardName: `Monkey.D.Luffy (Parallel ${i + 1})`,
  setId: 'OP-05',
  setName: 'Awakening of the New Era',
}));

const optcgVariant = (imageId: string, name: string, price: number) => ({
  card_name: name,
  set_name: 'Awakening of the New Era',
  set_id: 'OP-05',
  card_set_id: 'OP05-119',
  card_image_id: imageId,
  card_image: '',
  rarity: 'SEC',
  market_price: price,
  inventory_price: price,
  card_text: '',
  card_color: 'Red',
  card_type: 'Character',
  life: null,
  card_cost: null,
  card_power: null,
  sub_types: null,
  counter_amount: null,
  attribute: null,
  date_scraped: '2026-12-17',
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('onePieceApi.getCardById', () => {
  beforeEach(() => cacheService.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('turns the server 409 into the candidate list and never asks OPTCG', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        json(409, { error: 'ambiguous', cardId: 'OP05-119_p1', ambiguous: true, candidates })
      );
    vi.stubGlobal('fetch', fetchMock);
    const error = await onePieceApi.getCardById('OP05-119_p1').catch((e) => e);
    expect(error).toBeInstanceOf(OnePieceAmbiguousIdError);
    expect((error as OnePieceAmbiguousIdError).candidates.map((c) => c.catalogId)).toEqual(
      candidates.map((c) => c.catalogId)
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('answers not found from the server without guessing from OPTCG', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(404, { error: 'Card not found' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(onePieceApi.getCardById('OP99-001')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('when the server is down, takes the exact art from OPTCG, not the dearest', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(503, { error: 'down' }))
      .mockResolvedValueOnce(
        json(200, [
          optcgVariant('OP05-119', 'Monkey.D.Luffy', 40),
          optcgVariant('OP05-119_p1', 'Monkey.D.Luffy (Parallel)', 900),
        ])
      );
    vi.stubGlobal('fetch', fetchMock);
    const card = await onePieceApi.getCardById('OP05-119');
    expect(card?.cardImageId).toBe('OP05-119');
    expect(card?.marketPrice).toBe(40);
  });

  it('when the server is down and OPTCG lists several arts for a number, offers them all', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(500, { error: 'down' }))
      .mockResolvedValueOnce(
        json(200, [
          optcgVariant('OP05-119_p2', 'Monkey.D.Luffy (Parallel)', 300),
          optcgVariant('OP05-119_p3', 'Monkey.D.Luffy (Parallel)', 900),
        ])
      );
    vi.stubGlobal('fetch', fetchMock);
    const error = await onePieceApi.getCardById('OP05-119').catch((e) => e);
    expect(error).toBeInstanceOf(OnePieceAmbiguousIdError);
    expect((error as OnePieceAmbiguousIdError).candidates.map((c) => c.cardImageId)).toEqual([
      'OP05-119_p2',
      'OP05-119_p3',
    ]);
  });
});

describe('onePieceApi.searchCards', () => {
  beforeEach(() => cacheService.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('rejects when neither the server nor OPTCG answers, instead of finding nothing', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const pending = onePieceApi.searchCards('Luffy OP05').catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const error = await pending;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/unavailable/);
  });

  it('still answers an empty list when the server says nothing matches', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(200, { data: [] })));
    await expect(onePieceApi.searchCards('zzzz')).resolves.toEqual([]);
  });
});
