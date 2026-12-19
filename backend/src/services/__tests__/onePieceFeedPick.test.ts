import { isOptcgPriceStale, pickOnePieceFeed } from '../onePiecePriceResolver';

/** Feed choice for a One Piece printing at fetch time. Figures are invented. */
describe('One Piece feed choice', () => {
  it('keeps the relay figure when the feeds are within range, and reports the other', () => {
    expect(pickOnePieceFeed(74, 72.01, false)).toEqual({
      priceSource: 'optcg',
      reason: 'feeds_agree',
      alternate: { priceSource: 'tcgplayer', marketPrice: 74 },
    });
  });

  it('takes the TCGplayer listing when the feeds differ by more than half, and reports the other', () => {
    expect(pickOnePieceFeed(150, 72.01, false)).toEqual({
      priceSource: 'tcgplayer',
      reason: 'feeds_disagree',
      alternate: { priceSource: 'optcg', marketPrice: 72.01 },
    });
    expect(pickOnePieceFeed(40, 72.01, false).reason).toBe('feeds_disagree');
  });

  it('takes the TCGplayer listing when the relay scrape is over a week old', () => {
    expect(pickOnePieceFeed(74, 72.01, true)).toMatchObject({
      priceSource: 'tcgplayer',
      reason: 'relay_stale',
    });
  });

  it('treats a stored zero as no price, never as a price', () => {
    expect(pickOnePieceFeed(74, 0, false)).toEqual({
      priceSource: 'tcgplayer',
      reason: 'only_feed',
      alternate: null,
    });
    expect(pickOnePieceFeed(0, 72.01, false)).toEqual({
      priceSource: 'optcg',
      reason: 'only_feed',
      alternate: null,
    });
    expect(pickOnePieceFeed(null, 0, false)).toEqual({
      priceSource: 'optcg',
      reason: 'no_price',
      alternate: null,
    });
  });

  it('measures scrape age against the clock it is given', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    expect(isOptcgPriceStale('2026-12-12T12:00:00Z', now)).toBe(false);
    expect(isOptcgPriceStale('2026-12-10T11:59:00Z', now)).toBe(true);
    expect(isOptcgPriceStale(null, now)).toBe(false);
  });
});
