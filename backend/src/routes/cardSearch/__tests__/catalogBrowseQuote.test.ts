import { pricing } from '@tcgtracker/shared';
import { getDb } from '../../../db/database';
import { getCardQuote } from '../../../pricing/quoteService';
import { NO_BROWSE_FILTERS, createCatalogBrowser, type BrowseRequest } from '../catalogRoutes';
import {
  DRAKE,
  FOX,
  GLIMMER,
  MARK_CARD_IDS,
  MARK_NOW,
  MARSH,
  MOTH,
  ZERO,
  dropRecordMarkCatalog,
  identifierOf,
  markClock,
  run,
  seedRecordMarkCatalog,
} from '../../../test/recordMarkFixtures';

/**
 * A page of browse results and the detail page must show the same cents for
 * the same card, finish and day. The detail page reads `/api/quotes`; this
 * holds every card on a browse page to that answer. Cards and figures are
 * invented.
 */

interface BrowseCard {
  id: string;
  marketPrice?: number;
  preferredVariant?: string;
  marketQuote?: { traceRef: string; observedDay: string | null };
}

const canonical = (uid: string, market: number): Promise<void> =>
  run(
    `INSERT INTO canonical_price_history (uniqueIdentifier, date, price, marketPrice, source)
     VALUES (?, '2026-12-18', ?, ?, 'tcgdex')`,
    [uid, market, market]
  );

const request = (over: Partial<BrowseRequest> = {}): BrowseRequest => ({
  query: '',
  language: 'en',
  sort: 'name-asc',
  offset: 0,
  limit: 50,
  filters: { ...NO_BROWSE_FILTERS },
  ...over,
});

const browser = () => createCatalogBrowser({ now: () => Date.parse(MARK_NOW) });

beforeAll(async () => {
  await seedRecordMarkCatalog();
  // The browser's own cached quotes: the newest row of every mapping.
  await canonical(identifierOf(FOX, 'holofoil'), 2145.1);
  await canonical(identifierOf(FOX, 'reverseHolofoil'), 11.25);
  await canonical(identifierOf(MARSH, 'normal'), 3.1);
  await canonical(identifierOf(MARSH, 'reverseHolofoil'), 7.4);
  await canonical(identifierOf(DRAKE, '1stEditionHolofoil'), 5000);
  await canonical(identifierOf(DRAKE, 'holofoil'), 400);
});

afterAll(async () => {
  await dropRecordMarkCatalog();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

describe('browse results and /api/quotes', () => {
  it('shows every card on the page at the quote for its default finish, to the cent', async () => {
    const result = await browser().browse(request());
    const page = result.data as BrowseCard[];
    expect(page.map((card) => card.id).sort()).toEqual([...MARK_CARD_IDS].sort());
    for (const card of page) {
      const quoted = await getCardQuote(
        { game: 'pokemon', cardId: card.id, purpose: 'market_mark' },
        markClock
      );
      const minor = quoted?.quote.amount ? quoted.quote.amount.minor : null;
      const shown = card.marketPrice == null ? null : pricing.decimalToMinor(card.marketPrice, 2);
      expect([card.id, shown]).toEqual([card.id, minor]);
      expect([card.id, card.marketQuote?.traceRef]).toEqual([card.id, quoted?.quote.traceRef]);
    }
  });

  it('shows the last real read, not the newer copy its own cache holds', async () => {
    const page = (await browser().browse(request({ query: 'emberfox' }))).data as BrowseCard[];
    expect(page[0]).toMatchObject({
      id: FOX,
      marketPrice: 2069.14,
      preferredVariant: 'holofoil',
      marketQuote: { observedDay: '2026-12-05' },
    });
  });

  it('never lets the dearer print decide, on the page or in the order', async () => {
    const byPrice = (await browser().browse(request({ sort: 'price-high' }))).data as BrowseCard[];
    const shown = new Map(byPrice.map((card) => [card.id, card]));
    expect(shown.get(MARSH)).toMatchObject({ marketPrice: 3.1, preferredVariant: 'normal' });
    expect(shown.get(DRAKE)).toMatchObject({ marketPrice: 400, preferredVariant: 'holofoil' });
    // Ordered by the default finish: the 5,000 first edition would have led.
    expect(byPrice.map((card) => card.id)).toEqual([FOX, DRAKE, GLIMMER, MARSH, MOTH, ZERO]);
    // A band is read from the same finish: Normal at 3.10 is under $10, the reverse at 7.40 does not matter.
    const cheap = await browser().browse(
      request({ filters: { ...NO_BROWSE_FILTERS, price: 'under-10' } })
    );
    expect((cheap.data as BrowseCard[]).map((card) => card.id)).toEqual([MARSH]);
    const dear = await browser().browse(
      request({ sort: 'price-high', filters: { ...NO_BROWSE_FILTERS, price: '150-plus' } })
    );
    expect((dear.data as BrowseCard[]).map((card) => card.id)).toEqual([FOX, DRAKE]);
  });

  it('keeps unknown as unknown', async () => {
    const page = (await browser().browse(request())).data as BrowseCard[];
    for (const id of [MOTH, ZERO]) {
      const card = page.find((entry) => entry.id === id) as BrowseCard;
      expect([id, card.marketPrice]).toEqual([id, undefined]);
    }
  });
});
