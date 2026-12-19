import { pricing } from '@tcgtracker/shared';
import { getDb } from '../../db/database';
import { getCardQuote } from '../../pricing/quoteService';
import {
  getCatalogCardsForQuery,
  getLocalCardsForQuery,
  mapCatalogRowsToPokemonCards,
  mapLocalRowsToPokemonCards,
} from '../cardDatabase';
import {
  DRAKE,
  FOX,
  GLIMMER,
  MARK_CARD_IDS,
  MARSH,
  MOTH,
  ZERO,
  dropRecordMarkCatalog,
  markClock,
  seedRecordMarkCatalog,
} from '../../test/recordMarkFixtures';

/**
 * A card record in a list (search results, the set checklist, the Home lookup)
 * and the detail page must show the same cents for the same print, finish,
 * condition and day. The detail page reads `/api/quotes`; these tests hold the
 * record to that answer. Cards, sets and figures are invented.
 */

interface CardRecord {
  id: string;
  marketPrice?: number;
  preferredVariant?: string;
  uniqueIdentifier?: string;
  tcgplayer?: { prices?: Record<string, { market?: number | null }> };
}

const cents = (value: number | null | undefined): number | null =>
  value == null ? null : pricing.decimalToMinor(value, 2);

/** What `/api/quotes/card/:id` answers when no finish is named. */
async function quoted(cardId: string) {
  const result = await getCardQuote({ game: 'pokemon', cardId, purpose: 'market_mark' }, markClock);
  if (!result) throw new Error(`no quote record for ${cardId}`);
  return {
    minor: result.quote.amount ? result.quote.amount.minor : null,
    edition: result.quote.identity.printing.edition,
    finish: result.quote.identity.finish,
    status: result.quote.status,
    traceRef: result.quote.traceRef,
  };
}

const catalogRecords = async (query: string): Promise<CardRecord[]> =>
  mapCatalogRowsToPokemonCards(
    await getCatalogCardsForQuery(query, undefined, 250, 'en', { clock: markClock })
  );

const localRecords = async (query: string): Promise<CardRecord[]> =>
  mapLocalRowsToPokemonCards(
    await getLocalCardsForQuery(query, undefined, 250, 'en', { clock: markClock })
  );

const only = (records: CardRecord[], id: string): CardRecord => {
  const matches = records.filter((record) => record.id === id);
  expect(matches).toHaveLength(1);
  return matches[0];
};

beforeAll(seedRecordMarkCatalog);

afterAll(async () => {
  await dropRecordMarkCatalog();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

describe('a card record carries the /api/quotes market mark of its default finish', () => {
  it('agrees with the quote to the cent for every card a set search returns', async () => {
    const records = [...(await catalogRecords('test skies')), ...(await catalogRecords('origin'))];
    expect(records.map((record) => record.id).sort()).toEqual([...MARK_CARD_IDS].sort());
    for (const id of MARK_CARD_IDS) {
      const record = only(records, id);
      const quote = await quoted(id);
      expect([id, cents(record.marketPrice)]).toEqual([id, quote.minor]);
      if (record.preferredVariant) {
        const named = pricing.parseVariantKey(record.preferredVariant);
        expect([id, named.edition, named.finish]).toEqual([id, quote.edition, quote.finish]);
      }
    }
  });

  it('agrees on the id lookup the detail page loads its card with', async () => {
    for (const id of MARK_CARD_IDS) {
      const record = only(await catalogRecords(id), id);
      expect([id, cents(record.marketPrice)]).toEqual([id, (await quoted(id)).minor]);
    }
  });

  it('shows the last real read of the default finish, not the newest row and not the catalog copy', async () => {
    const fox = only(await catalogRecords('emberfox'), FOX);
    // The newest relay rows restate 2,145.10 and the catalog copy says 2,264.70.
    expect(fox.marketPrice).toBe(2069.14);
    expect(fox.preferredVariant).toBe('holofoil');
    expect(fox).toMatchObject({
      marketQuote: {
        price: 2069.14,
        variantKey: 'holofoil',
        observedDay: '2026-12-05',
        feed: 'tcgdex',
        traceRef: (await quoted(FOX)).traceRef,
      },
    });
  });

  it('never picks the finish by price', async () => {
    // The reverse holofoil is dearer; the default finish is still Normal.
    const marsh = only(await catalogRecords('marshwing'), MARSH);
    expect(marsh.preferredVariant).toBe('normal');
    expect(marsh.marketPrice).toBe(3.1);
    // The first edition is dearer; the default is still the unlimited print.
    const drake = only(await catalogRecords('cinderdrake'), DRAKE);
    expect(drake.preferredVariant).toBe('holofoil');
    expect(drake.marketPrice).toBe(400);
    // The record still lists every finish it quotes.
    expect(Object.keys(drake.tcgplayer?.prices ?? {}).sort()).toEqual([
      '1stEditionHolofoil',
      'holofoil',
    ]);
  });

  it('prices a card known only by its catalog copy from that copy', async () => {
    const glimmer = only(await catalogRecords('glimmerpaw'), GLIMMER);
    expect(glimmer.marketPrice).toBe(42.5);
    expect(glimmer.preferredVariant).toBe('holofoil');
  });

  it('keeps unknown as unknown, never 0', async () => {
    const moth = only(await catalogRecords('quietmoth'), MOTH);
    expect(moth.marketPrice).toBeUndefined();
    expect((await quoted(MOTH)).status).toBe('unknown');
    // A stored zero is "no price", not a free card.
    const zero = only(await catalogRecords('zeroling'), ZERO);
    expect(zero.marketPrice).toBeUndefined();
    expect((await quoted(ZERO)).status).toBe('unknown');
  });

  it('gives the same answer from the mapping search', async () => {
    const records = await localRecords('tst');
    for (const id of [FOX, MARSH, DRAKE, ZERO]) {
      const record = only(records, id);
      const quote = await quoted(id);
      expect([id, cents(record.marketPrice)]).toEqual([id, quote.minor]);
      const named = pricing.parseVariantKey(record.preferredVariant);
      expect([id, named.edition, named.finish]).toEqual([id, quote.edition, quote.finish]);
    }
    // The record points at the series of the finish it prices.
    expect(only(records, MARSH).uniqueIdentifier).toBe('tst1|7|marshwing|normal');
    expect(only(records, DRAKE).uniqueIdentifier).toBe('tst0|4|cinderdrake|holofoil');
    expect(only(records, ZERO).marketPrice).toBeUndefined();
  });
});

describe('a record built without a loaded mark', () => {
  const row = (over: Record<string, unknown>) => ({
    cardId: 'tst9-1',
    cardName: 'Tidepup',
    setId: 'tst9',
    setName: 'Test Tides',
    cardNumber: '1',
    tcgplayerPrices: JSON.stringify({
      reverseHolofoil: { market: 9, low: 7 },
      normal: { market: 2, low: 1.5 },
    }),
    latestPrice: null,
    latestLowPrice: null,
    latestHighPrice: null,
    ...over,
  });

  it('uses the fixed finish order over what the record itself quotes', () => {
    const [card] = mapCatalogRowsToPokemonCards([row({})]) as CardRecord[];
    expect(card.preferredVariant).toBe('normal');
    expect(card.marketPrice).toBe(2);
  });

  it('does not let the dearer mapping row decide, in either row order', () => {
    const normal = row({ latestPrice: 2.2, latestIdentifier: 'tst9|1|tidepup|normal' });
    const reverse = row({ latestPrice: 9.4, latestIdentifier: 'tst9|1|tidepup|reverseholofoil' });
    for (const rows of [
      [normal, reverse],
      [reverse, normal],
    ]) {
      const cards = mapCatalogRowsToPokemonCards(rows) as CardRecord[];
      expect(cards).toHaveLength(1);
      expect(cards[0].preferredVariant).toBe('normal');
      expect(cards[0].marketPrice).toBe(2.2);
    }
  });

  it('leaves a figure it cannot tie to the default finish out of the record', () => {
    // A price with no finish beside two quoted finishes could be either one.
    const [card] = mapCatalogRowsToPokemonCards([
      row({
        latestPrice: 9.4,
        tcgplayerPrices: JSON.stringify({ reverseHolofoil: {}, normal: {} }),
      }),
    ]) as CardRecord[];
    expect(card.preferredVariant).toBe('normal');
    expect(card.marketPrice).toBeUndefined();
    // With one finish on the record, or none, it can only describe that print.
    const [single] = mapCatalogRowsToPokemonCards([
      row({ latestPrice: 4.75, tcgplayerPrices: null }),
    ]) as CardRecord[];
    expect(single.marketPrice).toBe(4.75);
    expect(single.preferredVariant).toBeUndefined();
  });

  it('does not promote an asking price to the market price', () => {
    const [card] = mapCatalogRowsToPokemonCards([
      row({ tcgplayerPrices: JSON.stringify({ normal: { low: 5, mid: 6, high: 8 } }) }),
    ]) as CardRecord[];
    expect(card.marketPrice).toBeUndefined();
    expect(card.preferredVariant).toBe('normal');
  });
});
