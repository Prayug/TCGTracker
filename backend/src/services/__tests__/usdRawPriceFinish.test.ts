import { pickUsdRawPrice, type RawCandidate } from '../usdRawPrice';

/** Which finish a raw price belongs to must not depend on which finish costs more. */

const candidate = (variantKey: string, price: number, date = '2026-11-02'): RawCandidate => ({
  uniqueIdentifier: `tst3|12|reedwarbler|${variantKey.toLowerCase()}`,
  variantKey,
  date,
  price,
  lowPrice: null,
  source: 'tcgcsv',
});
const now = new Date('2026-11-03T12:00:00Z');

describe('raw price finish selection', () => {
  it('uses the default finish of the family, not the dearest one', () => {
    // Old behaviour: 50, because the non-holo happened to cost more.
    const picked = pickUsdRawPrice([candidate('normal', 50), candidate('holofoil', 20)], [], {
      now,
    });
    expect(picked).toMatchObject({ price: 20, uniqueIdentifier: 'tst3|12|reedwarbler|holofoil' });
  });

  it('gives the same answer whatever order the rows arrive in', () => {
    const rows = [candidate('holofoil', 20), candidate('normal', 50)];
    const forward = pickUsdRawPrice(rows, [], { now });
    const reversed = pickUsdRawPrice([...rows].reverse(), [], { now });
    expect(reversed).toEqual(forward);
  });

  it('prices exactly the finish asked for', () => {
    const rows = [candidate('normal', 50), candidate('holofoil', 20)];
    expect(pickUsdRawPrice(rows, [], { now, variantKey: 'normal' })).toMatchObject({ price: 50 });
    expect(pickUsdRawPrice(rows, [], { now, variantKey: 'Holofoil' })).toMatchObject({ price: 20 });
    expect(
      pickUsdRawPrice(rows, [], { now, variantKey: 'reverseHolofoil', family: 'reverse' })
    ).toBeNull();
  });

  it('checks a named finish against the guide for that same finish only', () => {
    const rows = [candidate('normal', 4)];
    const guides = [
      { variantKey: 'holofoil', price: 900, fetchedAt: '2026-11-02 00:00:00' },
      { variantKey: 'normal', price: 5, fetchedAt: '2026-11-02 00:00:00' },
    ];
    // The $900 holo guide must not replace the $4 non-holo.
    expect(pickUsdRawPrice(rows, guides, { now, variantKey: 'normal' })).toMatchObject({
      price: 4,
      replacedByPriceCharting: false,
    });
  });
});
