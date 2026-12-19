import { pricing } from '@tcgtracker/shared';
import { getDb } from '../../db/database';
import { getCardQuote } from '../../pricing/quoteService';
import { getCatalogCardsForQuery, mapCatalogRowsToPokemonCards } from '../cardDatabase';
import { enrichCardsWithInvestmentData } from '../cardEnrichment';
import {
  DRAKE,
  FOX,
  MARSH,
  ZERO,
  dropRecordMarkCatalog,
  markClock,
  seedRecordMarkCatalog,
} from '../../test/recordMarkFixtures';

/**
 * Every `/api/cards/pokemon` result passes through the list enrichment. It
 * used to overwrite the record's price with the newest row of the dearest
 * variant; it must leave the list showing what `/api/quotes` answers for the
 * card's default finish. Cards and figures are invented.
 */

interface Enriched {
  id: string;
  marketPrice?: number;
  preferredVariant?: string;
  marketQuote?: { traceRef: string };
  investmentData?: {
    priceHistory: unknown[];
    psaData?: { prices: { raw: number | null } };
  };
}

const quotedMinor = async (cardId: string): Promise<number | null> => {
  const result = await getCardQuote({ game: 'pokemon', cardId, purpose: 'market_mark' }, markClock);
  return result?.quote.amount ? result.quote.amount.minor : null;
};

const cents = (value: number | undefined): number | null =>
  value == null ? null : pricing.decimalToMinor(value, 2);

beforeAll(seedRecordMarkCatalog);

afterAll(async () => {
  await dropRecordMarkCatalog();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

describe('list enrichment and the record price', () => {
  it('prices a live API card at the /api/quotes default-finish mark, not at its dearest variant', async () => {
    // The shape pokemontcg.io returns: listing fields, no record price.
    const live = [
      { id: FOX, name: 'Emberfox VMAX', tcgplayer: { prices: { holofoil: { market: 2300 } } } },
      { id: MARSH, name: 'Marshwing', tcgplayer: { prices: { normal: { market: 3.3 } } } },
      { id: DRAKE, name: 'Cinderdrake' },
      { id: ZERO, name: 'Zeroling' },
      { id: 'nope-1', name: 'Not In The Store' },
    ];
    const enriched = (await enrichCardsWithInvestmentData(live, {
      clock: markClock,
    })) as Enriched[];
    const byId = new Map(enriched.map((card) => [card.id, card]));

    for (const id of [FOX, MARSH, DRAKE]) {
      const card = byId.get(id) as Enriched;
      expect([id, cents(card.marketPrice)]).toEqual([id, await quotedMinor(id)]);
      // The enrichment itself still ran.
      expect(card.investmentData?.priceHistory.length).toBeGreaterThan(0);
    }
    expect(byId.get(FOX)?.marketPrice).toBe(2069.14);
    // The reverse holofoil (7.40) and the first edition (5,000) are dearer and are not shown.
    expect(byId.get(MARSH)).toMatchObject({ marketPrice: 3.1, preferredVariant: 'normal' });
    expect(byId.get(DRAKE)).toMatchObject({ marketPrice: 400, preferredVariant: 'holofoil' });
    // The raw figure the payload carries beside the slab prices is the same mark.
    for (const id of [FOX, MARSH, DRAKE]) {
      const card = byId.get(id) as Enriched;
      expect([id, card.investmentData?.psaData?.prices.raw]).toEqual([id, card.marketPrice]);
    }
    // Unknown stays unknown: a stored zero is not a price.
    expect(byId.get(ZERO)?.marketPrice).toBeUndefined();
    // A card the price store has never seen is returned as it came.
    expect(byId.get('nope-1')).toEqual({ id: 'nope-1', name: 'Not In The Store' });
  });

  it('leaves a catalog record that already carries the mark exactly as it was priced', async () => {
    const records = mapCatalogRowsToPokemonCards(
      await getCatalogCardsForQuery('test skies', undefined, 250, 'en', { clock: markClock })
    ) as Enriched[];
    const enriched = (await enrichCardsWithInvestmentData(records, {
      clock: markClock,
    })) as Enriched[];
    expect(enriched).toHaveLength(records.length);
    for (const before of records) {
      const after = enriched.find((card) => card.id === before.id) as Enriched;
      expect([after.id, after.marketPrice]).toEqual([before.id, before.marketPrice]);
      expect(after.preferredVariant).toBe(before.preferredVariant);
      expect(after.marketQuote?.traceRef).toBe(before.marketQuote?.traceRef);
      expect([after.id, cents(after.marketPrice)]).toEqual([after.id, await quotedMinor(after.id)]);
    }
    const marsh = enriched.find((card) => card.id === MARSH) as Enriched;
    expect(marsh.marketPrice).toBe(3.1);
    expect(marsh.investmentData).toBeDefined();
  });
});
