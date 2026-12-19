import { enrichGradedPrice } from '../gradedPriceService';

/**
 * The legacy `price` field of a slab row can hold either the sold guide or the
 * last single sale. `priceBasis` says which, so no screen labels a sale as a
 * guide. Figures are invented.
 */
describe('graded price basis', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const row = (price: number, lastSoldPrice: number | null, lastSoldDate: string | null) =>
    enrichGradedPrice(
      { grader: 'psa', grade: '10', price, soldListings: 4, lastSoldPrice, lastSoldDate },
      now
    );

  it('labels the guide as a guide', () => {
    expect(row(980, 490, '2026-10-02')).toMatchObject({
      price: 980,
      guidePrice: 980,
      priceBasis: 'graded_guide',
    });
  });

  it('labels a last sale that replaced an extrapolated guide as a sale, and keeps the guide', () => {
    expect(row(3657.5, 490, '2026-10-02')).toMatchObject({
      price: 490,
      guidePrice: 3657.5,
      priceBasis: 'last_sale',
      marketMarkReason: 'guide_above_last_sale',
    });
  });

  it('keeps the guide when the last sale is too old to be evidence', () => {
    expect(row(3657.5, 490, '2024-11-01')).toMatchObject({
      price: 3657.5,
      priceBasis: 'graded_guide',
    });
  });

  it('adds no basis to a row with no price', () => {
    const empty = enrichGradedPrice(
      { grader: 'psa', grade: '10', price: null, soldListings: 0 },
      now
    );
    expect(empty.price).toBeNull();
    expect(empty.priceBasis).toBeUndefined();
  });
});
