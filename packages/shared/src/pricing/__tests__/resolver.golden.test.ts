import { describe, expect, it } from 'vitest';
import {
  QUOTE_POLICIES,
  QUOTE_PURPOSES,
  buildReceipt,
  compareQuotes,
  observationsFromGradedRow,
  resolveQuote,
  type FxRate,
  type LegacyCardContext,
  type PriceObservation,
  type RejectedCandidate,
} from '../index';
import {
  MIXED,
  UMBREON,
  UMBREON_CUTOFF,
  identityFor,
  observation,
  request,
  rotate,
  slab,
  umbreonObservations,
} from './support';

const reasonFor = (rejected: RejectedCandidate[], feed: string, kind: string): string | undefined =>
  rejected.find((r) => r.feed === feed && r.kind === kind)?.reason;

describe('frozen regression: Umbreon VMAX, Evolving Skies 215', () => {
  const holo = identityFor(UMBREON, 'holofoil');
  const observations = umbreonObservations();

  it('gives one market mark for the Holofoil Near Mint print, to the cent', () => {
    const quote = resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), observations);
    expect(quote.status).toBe('resolved');
    expect(quote.amount).toEqual({ minor: 214510, currency: 'USD', scale: 2 });
    expect(quote.basis).toMatchObject({
      kind: 'market_mark',
      marketplace: 'tcgplayer',
      feed: 'tcgdex',
      finish: 'holofoil',
      asset: { kind: 'raw', condition: 'near_mint' },
    });
    // Read on the 17th, re-filed on the 18th: three separate dates.
    expect(quote.freshness).toMatchObject({
      state: 'fresh',
      observedDay: '2026-12-17',
      refreshDay: '2026-12-18',
      lastChangedDay: '2026-12-16',
      ageDays: 1,
    });
  });

  it('explains every number the old screens showed instead of the selected one', () => {
    const quote = resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), observations);
    // $2,264.70: a catalog copy unchanged since 17 October.
    const copy = quote.rejected.find(
      (r) => r.feed === 'catalog_fallback' && r.kind === 'market_mark'
    );
    expect(copy).toMatchObject({
      reason: 'lower_priority_than_selected',
      detail: 'freshness',
      observedDay: '2026-10-17',
      amount: { minor: 226470 },
    });
    // $1,699.99: an asking price.
    expect(reasonFor(quote.rejected, 'catalog_fallback', 'listing_low')).toBe(
      'kind_not_allowed_for_purpose'
    );
    // $1,612.50 and $1,876.17: guides that average every condition.
    expect(reasonFor(quote.rejected, 'pricecharting', 'sold_guide')).toBe('mixed_condition');
    expect(reasonFor(quote.rejected, 'pricecharting_sold', 'sold_guide')).toBe('mixed_condition');
    // The PSA 10 guide and sale price a slab, not a raw card.
    expect(reasonFor(quote.rejected, 'pricecharting', 'graded_guide')).toBe('different_asset_kind');
    expect(quote.whySelected).toContain('fresher_than_alternatives');
  });

  it('agrees across every caller: same inputs, same cents, same reference', () => {
    const base = resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), observations);
    for (let turn = 1; turn < observations.length; turn++) {
      const again = resolveQuote(
        request(identityFor(UMBREON, 'holofoil'), 'market_mark', UMBREON_CUTOFF),
        rotate(observations, turn)
      );
      expect(again.amount).toEqual(base.amount);
      expect(again.traceRef).toBe(base.traceRef);
      expect(again.rejected).toEqual(base.rejected);
    }
    expect(base.traceRef).toMatch(/^qt1-[0-9a-f]{24}$/);
  });

  it('changes the reference when any input changes', () => {
    const base = resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), observations);
    const nudged = observations.map((o) =>
      o.feed === 'catalog_fallback' && o.kind === 'listing_low'
        ? { ...o, amount: { minor: 170000, currency: 'USD' as const, scale: 2 } }
        : o
    );
    const again = resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), nudged);
    expect(again.amount).toEqual(base.amount);
    expect(again.traceRef).not.toBe(base.traceRef);
    expect(
      resolveQuote(request(holo, 'market_mark', '2026-12-18T21:00:00Z'), observations).traceRef
    ).not.toBe(base.traceRef);
    expect(resolveQuote(request(holo, 'alerts', UMBREON_CUTOFF), observations).traceRef).not.toBe(
      base.traceRef
    );
  });

  it('answers "what can I buy it for" with a current ask, never the stale catalog low', () => {
    const quote = resolveQuote(request(holo, 'executable_ask', UMBREON_CUTOFF), observations);
    expect(quote.amount).toEqual({ minor: 162596, currency: 'USD', scale: 2 });
    expect(quote.basis?.kind).toBe('listing_low');
    expect(reasonFor(quote.rejected, 'catalog_fallback', 'listing_low')).toBe(
      'carried_forward_not_allowed'
    );
    expect(reasonFor(quote.rejected, 'tcgdex', 'market_mark')).toBe('kind_not_allowed_for_purpose');
  });

  it('keeps the sold guide a guide: mixed condition, dated to its real point', () => {
    const quote = resolveQuote(request(holo, 'sold_guide', UMBREON_CUTOFF), observations);
    // Today's ungraded guide outranks the September chart point on freshness.
    expect(quote.amount).toEqual({ minor: 161250, currency: 'USD', scale: 2 });
    expect(quote.basis).toMatchObject({
      kind: 'sold_guide',
      asset: { kind: 'raw', condition: 'mixed' },
    });
    expect(quote.whySelected).toContain('mixed_condition_basis');
    const september = quote.rejected.find((r) => r.feed === 'pricecharting_sold');
    expect(september).toMatchObject({
      reason: 'lower_priority_than_selected',
      observedDay: '2026-09-24',
      amount: { minor: 187617 },
    });
    // Both figures stay visible; they are not averaged.
    expect(quote.feedRange.map((f) => [f.feed, f.amount.minor, f.observedDay])).toEqual([
      ['pricecharting', 161250, '2026-12-18'],
      ['pricecharting_sold', 187617, '2026-09-24'],
    ]);
  });

  it('dates a carried-forward guide to the day it was read, not the day it was re-filed', () => {
    const onlyChart = observations.filter((o) => o.feed === 'pricecharting_sold');
    const quote = resolveQuote(request(holo, 'sold_guide', UMBREON_CUTOFF), onlyChart);
    expect(quote.amount?.minor).toBe(187617);
    expect(quote.freshness).toMatchObject({
      state: 'aging',
      observedDay: '2026-09-24',
      refreshDay: '2026-12-18',
      ageDays: 85,
    });
  });

  it('reconciles the two dollar amounts by naming the basis difference', () => {
    const mark = resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), observations);
    const guide = resolveQuote(request(holo, 'sold_guide', UMBREON_CUTOFF), observations);
    const comparison = compareQuotes(mark, guide);
    expect(comparison.sameBasis).toBe(false);
    expect(comparison.sameBasisDisagreement).toBe(false);
    expect(comparison.deltaMinor).toBe(161250 - 214510);
    expect(comparison.differences.map((d) => d.code)).toEqual([
      'kind',
      'marketplace',
      'asset',
      'feed',
      'observed_day',
    ]);
    expect(comparison.headline).toBe(
      'These measure different things. Different kind of price: Market price against Sold guide. ' +
        'First: TCGplayer market price · Holofoil, Near Mint · Dec 17, 2026. ' +
        'Second: PriceCharting sold guide · Holofoil, Mixed conditions · Dec 18, 2026.'
    );
    expect(compareQuotes(mark, mark)).toMatchObject({
      sameBasis: true,
      sameBasisDisagreement: false,
      deltaMinor: 0,
      headline: 'These measure the same thing and agree.',
    });
  });

  it('keeps the slab guide, its date and the last sale as separate facts', () => {
    const psa10 = identityFor(UMBREON, 'holofoil', slab('psa', '10'));
    const quote = resolveQuote(request(psa10, 'market_mark', UMBREON_CUTOFF), observations);
    expect(quote.amount?.minor).toBe(335250);
    expect(quote.basis?.kind).toBe('graded_guide');
    expect(quote.freshness).toMatchObject({
      state: 'aging',
      observedDay: '2026-11-29',
      ageDays: 19,
    });
    expect(quote.lastSale).toMatchObject({ amount: { minor: 329900 }, day: '2026-12-17' });
    // A last sale is never read as the guide: with a usable guide it only ranks below it.
    const passedOver = quote.rejected.find((r) => r.kind === 'sale');
    expect(passedOver).toMatchObject({ reason: 'lower_priority_than_selected', detail: 'kind' });
    expect(quote.whySelected).not.toContain('single_sale_basis');
    const sale = resolveQuote(request(psa10, 'sale', UMBREON_CUTOFF), observations);
    expect(sale.amount?.minor).toBe(329900);
    expect(reasonFor(sale.rejected, 'pricecharting', 'graded_guide')).toBe(
      'kind_not_allowed_for_purpose'
    );
  });

  it('will not fire an alert or train a model on a copied row', () => {
    const copiesOnly = observations.filter(
      (o) => o.flags.carriedForward && o.kind === 'market_mark'
    );
    for (const purpose of ['alerts', 'modeling'] as const) {
      const quote = resolveQuote(request(holo, purpose, UMBREON_CUTOFF), copiesOnly);
      expect(quote.status).toBe('unknown');
      expect(quote.amount).toBeNull();
      expect(quote.unknownReason).toBe('no_eligible_observation');
      expect(reasonFor(quote.rejected, 'catalog_fallback', 'market_mark')).toBe(
        'feed_class_not_allowed'
      );
      expect(reasonFor(quote.rejected, 'tcgdex', 'market_mark')).toBe(
        'carried_forward_not_allowed'
      );
    }
    // With the real read present, the alert basis is the read on the 17th.
    const alert = resolveQuote(request(holo, 'alerts', UMBREON_CUTOFF), observations);
    expect(alert.amount?.minor).toBe(214510);
    expect(alert.freshness?.observedDay).toBe('2026-12-17');
    expect(alert.freshness?.carriedForward).toBe(false);
  });

  it('renders one line at rest and the full account on expand', () => {
    const receipt = buildReceipt(
      resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), observations)
    );
    expect(receipt.line.text).toBe('$2,145.10 · Holofoil · Near Mint · Dec 17, 2026');
    expect(receipt.source).toMatchObject({
      marketplaceLabel: 'TCGplayer',
      feedLabel: 'TCGdex relay',
      kindLabel: 'Market price',
    });
    expect(receipt.print).toMatchObject({
      name: 'Umbreon VMAX',
      number: '215/203',
      setName: 'Evolving Skies',
      finishLabel: 'Holofoil',
      requestedAssetLabel: 'Near Mint',
      pricedAssetLabel: 'Near Mint',
    });
    expect(receipt.observation).toMatchObject({
      observedLabel: 'Dec 17, 2026',
      refreshLabel: 'Dec 18, 2026',
      lastChangedLabel: 'Dec 16, 2026',
      freshness: 'fresh',
    });
    expect(receipt.amounts.normalized).toMatchObject({
      decimal: '2145.10',
      formatted: '$2,145.10',
    });
    expect(receipt.amounts.native).toMatchObject({ decimal: '2145.10', currency: 'USD' });
    expect(receipt.amounts.fx).toBeNull();
    const copy = receipt.excluded.find(
      (e) => e.feed === 'catalog_fallback' && e.kind === 'market_mark'
    );
    expect(copy).toMatchObject({
      feedLabel: 'Catalog copy',
      dayLabel: 'Oct 17, 2026',
      text: 'Older than the selected reading.',
      amount: { formatted: '$2,264.70' },
    });
    expect(
      receipt.excluded.find((e) => e.kind === 'listing_low' && e.feed === 'tcgdex')?.text
    ).toBe('An asking price, not a completed sale or market price.');
    expect(receipt.why.map((w) => w.code)).toContain('fresher_than_alternatives');
    expect(receipt.coverage).toMatchObject({
      observations: 11,
      feedsEligible: ['catalog_fallback', 'tcgdex'],
    });
  });
});

describe('exact print', () => {
  const eevee: LegacyCardContext = {
    game: 'pokemon',
    language: 'en',
    setId: 'swsh7',
    setName: 'Evolving Skies',
    catalogId: 'swsh7-125',
    name: 'Eevee',
    number: '125/203',
  };
  const cutoff = '2026-12-18';

  it('never prices a reverse holo with the normal print, or the reverse', () => {
    const rows = [
      observation({
        identity: identityFor(eevee, 'normal'),
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '0.25',
        day: '2026-12-18',
      }),
      observation({
        identity: identityFor(eevee, 'reverseHolofoil'),
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '1.10',
        day: '2026-12-18',
      }),
    ];
    const reverse = resolveQuote(
      request(identityFor(eevee, 'reverseHolofoil'), 'market_mark', cutoff),
      rows
    );
    expect(reverse.amount?.minor).toBe(110);
    expect(reverse.rejected).toHaveLength(1);
    expect(reverse.rejected[0]).toMatchObject({
      reason: 'different_finish',
      amount: { minor: 25 },
    });
    const normal = resolveQuote(request(identityFor(eevee, 'normal'), 'market_mark', cutoff), rows);
    expect(normal.amount?.minor).toBe(25);
    // The cheaper finish is not replaced by the more expensive one.
    expect(normal.rejected[0]).toMatchObject({
      reason: 'different_finish',
      amount: { minor: 110 },
    });
  });

  it('never prices unlimited with first edition', () => {
    const charizard: LegacyCardContext = {
      game: 'pokemon',
      language: 'en',
      setId: 'base1',
      setName: 'Base',
      catalogId: 'base1-4',
      name: 'Charizard',
      number: '4/102',
    };
    const rows = [
      observation({
        identity: identityFor(charizard, '1stEditionHolofoil'),
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '31000.00',
        day: '2026-12-18',
      }),
      observation({
        identity: identityFor(charizard, 'unlimitedHolofoil'),
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '410.00',
        day: '2026-12-18',
      }),
    ];
    // "holofoil" and "unlimitedHolofoil" are the same print.
    const unlimited = resolveQuote(
      request(identityFor(charizard, 'holofoil'), 'market_mark', cutoff),
      rows
    );
    expect(unlimited.amount?.minor).toBe(41000);
    expect(unlimited.rejected[0].reason).toBe('different_edition');
    const first = resolveQuote(
      request(identityFor(charizard, '1stEditionHolofoil'), 'market_mark', cutoff),
      rows
    );
    expect(first.amount?.minor).toBe(3100000);
  });

  it('never prices an English print with the Japanese one', () => {
    const english = identityFor(eevee, 'normal');
    const japanese = identityFor({ ...eevee, language: 'ja' }, 'normal');
    const rows = [
      observation({ identity: japanese, feed: 'tcgdex_ja', amount: '3.20', day: '2026-12-18' }),
    ];
    const quote = resolveQuote(request(english, 'market_mark', cutoff), rows);
    expect(quote.status).toBe('unknown');
    expect(quote.amount).toBeNull();
    expect(quote.rejected[0].reason).toBe('different_language');
    expect(resolveQuote(request(japanese, 'market_mark', cutoff), rows).amount?.minor).toBe(320);
  });

  it('keeps a promotional reprint and its stamped version apart from the set card', () => {
    const setCard = identityFor(eevee, 'holofoil');
    const promo = identityFor(
      {
        ...eevee,
        setId: 'swshp',
        setName: 'SWSH Black Star Promos',
        catalogId: 'swshp-SWSH042',
        number: 'SWSH042',
      },
      'holofoil'
    );
    const stamped = identityFor({ ...eevee, stamp: 'prerelease' }, 'holofoil');
    const rows = [
      observation({
        identity: promo,
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '12.00',
        day: '2026-12-18',
      }),
      observation({
        identity: stamped,
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '48.00',
        day: '2026-12-18',
      }),
    ];
    const quote = resolveQuote(request(setCard, 'market_mark', cutoff), rows);
    expect(quote.status).toBe('unknown');
    expect(quote.rejected.map((r) => [r.amount?.minor, r.reason, r.detail]).sort()).toEqual([
      [1200, 'different_set', 'different_set,different_card,different_number'],
      [4800, 'different_stamp', 'different_stamp'],
    ]);
    expect(resolveQuote(request(stamped, 'market_mark', cutoff), rows).amount?.minor).toBe(4800);
  });

  it('never joins two cards on a shared name and number', () => {
    const base = {
      game: 'pokemon' as const,
      language: 'en',
      setId: 'base1',
      setName: 'Base',
      catalogId: 'base1-58',
      name: 'Pikachu',
      number: '58/102',
    };
    const baseSet2 = {
      ...base,
      setId: 'base4',
      setName: 'Base Set 2',
      catalogId: 'base4-58',
      number: '58/130',
    };
    const jungle = {
      ...base,
      setId: 'base2',
      setName: 'Jungle',
      catalogId: 'base2-60',
      number: '60/64',
    };
    const rows = [
      observation({
        identity: identityFor(baseSet2, 'normal'),
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '6.00',
        day: '2026-12-18',
      }),
      observation({
        identity: identityFor(jungle, 'normal'),
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '4.00',
        day: '2026-12-18',
      }),
    ];
    const quote = resolveQuote(request(identityFor(base, 'normal'), 'market_mark', cutoff), rows);
    expect(quote.status).toBe('unknown');
    expect(quote.rejected.map((r) => r.reason)).toEqual(['different_set', 'different_set']);
  });

  it('keeps One Piece parallels apart even though they share a card number', () => {
    const shanks = (catalogId: string, art: string | null, name: string): LegacyCardContext => ({
      game: 'onepiece',
      language: 'en',
      setId: 'OP-01',
      setName: 'Romance Dawn',
      catalogId,
      name,
      number: art ? `OP01-120_${art}` : 'OP01-120',
      art,
    });
    const base = identityFor(shanks('OP-01::OP01-120::Shanks', null, 'Shanks'), 'normal');
    const parallel = identityFor(
      shanks('OP-01::OP01-120_p1::Shanks (Parallel)', 'p1', 'Shanks (Parallel)'),
      'normal'
    );
    const manga = identityFor(
      shanks('OP-01::OP01-120_p2::Shanks (Manga)', 'p2', 'Shanks (Manga)'),
      'normal'
    );
    const rows = [
      observation({ identity: base, feed: 'optcg', amount: '5.48', day: '2026-11-29' }),
      observation({ identity: parallel, feed: 'optcg', amount: '72.01', day: '2026-11-29' }),
      observation({ identity: manga, feed: 'optcg', amount: '1532.80', day: '2026-11-29' }),
    ];
    const quote = resolveQuote(request(parallel, 'market_mark', '2026-12-18'), rows);
    expect(quote.amount?.minor).toBe(7201);
    // Nineteen days old: shown, and marked stale.
    expect(quote.freshness).toMatchObject({
      state: 'stale',
      ageDays: 19,
      observedDay: '2026-11-29',
    });
    expect(quote.whySelected).toContain('stale_last_reliable_observation');
    expect(quote.rejected.map((r) => [r.amount?.minor, r.reason])).toEqual([
      [548, 'different_card'],
      [153280, 'different_card'],
    ]);
    expect(resolveQuote(request(base, 'market_mark', '2026-12-18'), rows).amount?.minor).toBe(548);
  });

  it('never prices an unsigned card with a signed or stamped copy', () => {
    const signed = identityFor({ ...eevee, signed: true }, 'holofoil');
    const unsigned = identityFor(eevee, 'holofoil');
    const rows = [
      observation({
        identity: signed,
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '900.00',
        day: '2026-12-18',
      }),
    ];
    const quote = resolveQuote(request(unsigned, 'market_mark', cutoff), rows);
    expect(quote.status).toBe('unknown');
    expect(quote.rejected[0].reason).toBe('different_signature');
    expect(resolveQuote(request(signed, 'market_mark', cutoff), rows).amount?.minor).toBe(90000);
  });

  it('separates two grading labels with the same numeric grade', () => {
    const guide = (company: string, grade: string, amount: string): PriceObservation =>
      observation({
        identity: identityFor(UMBREON, 'holofoil', slab(company, grade)),
        feed: 'pricecharting',
        feedClass: 'guide',
        marketplace: 'pricecharting',
        kind: 'graded_guide',
        amount,
        day: '2026-12-18',
        sampleCount: 30,
      });
    const rows = [
      guide('bgs', '10', '4578.71'),
      guide('bgs', '10 black', '27275.00'),
      guide('cgc', '10', '2430.00'),
      guide('cgc', '10 pristine', '4000.00'),
    ];
    const ask = (company: string, grade: string) =>
      resolveQuote(
        request(identityFor(UMBREON, 'holofoil', slab(company, grade)), 'market_mark', cutoff),
        rows
      );
    expect(ask('bgs', '10').amount?.minor).toBe(457871);
    expect(ask('bgs', '10 black').amount?.minor).toBe(2727500);
    expect(ask('cgc', '10').amount?.minor).toBe(243000);
    expect(ask('cgc', '10 pristine').amount?.minor).toBe(400000);
    const rejected = ask('bgs', '10').rejected.map((r) => [r.amount?.minor, r.reason]);
    expect(rejected).toContainEqual([2727500, 'different_grade_designation']);
    expect(rejected).toContainEqual([243000, 'different_grading_company']);
    expect(buildReceipt(ask('bgs', '10 black')).line.text).toBe(
      '$27,275.00 · Holofoil · BGS 10 Black Label · Dec 18, 2026'
    );
  });
});

describe('a slab guide against its own last sale', () => {
  const card: LegacyCardContext = {
    game: 'pokemon',
    language: 'en',
    setId: 'ex-test',
    setName: 'Test Deoxys',
    catalogId: 'ex-test-107',
    name: 'Example Star',
    number: '107/107',
  };
  const cutoff = '2026-12-18';
  const rowsFor = (
    guide: number,
    lastSoldPrice: number,
    lastSoldDate: string
  ): PriceObservation[] =>
    observationsFromGradedRow(
      {
        cardId: card.catalogId,
        variantKey: 'holofoil',
        grader: 'psa',
        grade: '10',
        price: guide,
        soldListings: 4,
        fetchedAt: '2026-12-17 09:00:00',
        verified: 1,
        lastSoldDate,
        lastSoldPrice,
      },
      card
    );
  const psa10 = identityFor(card, 'holofoil', slab('psa', '10'));

  it('withholds a guide more than double the last sale and shows the sale, as a sale', () => {
    const rows = rowsFor(365750, 49000, '2026-10-02');
    const quote = resolveQuote(request(psa10, 'market_mark', cutoff), rows);
    expect(quote.amount?.minor).toBe(4900000);
    expect(quote.basis?.kind).toBe('sale');
    expect(quote.freshness?.observedDay).toBe('2026-10-02');
    expect(quote.whySelected).toContain('single_sale_basis');
    const guide = quote.rejected.find((r) => r.kind === 'graded_guide');
    expect(guide).toMatchObject({
      reason: 'guide_contradicts_last_sale',
      amount: { minor: 36575000 },
    });
    const receipt = buildReceipt(quote);
    expect(receipt.source?.kindLabel).toBe('Sale');
    expect(receipt.line.text).toBe('$49,000.00 · Holofoil · PSA 10 · Oct 2, 2026');
    expect(receipt.excluded.find((e) => e.kind === 'graded_guide')?.text).toMatch(/withheld/);
  });

  it('never lets a single sale feed grading math or stand in as a sold guide', () => {
    const rows = rowsFor(365750, 49000, '2026-10-02');
    for (const purpose of ['grading', 'sold_guide', 'alerts', 'modeling'] as const) {
      const quote = resolveQuote(request(psa10, purpose, cutoff), rows);
      expect(quote.status).toBe('unknown');
      expect(quote.amount).toBeNull();
      // The sale is still reported next to the missing guide, never in its place.
      expect(quote.lastSale).toMatchObject({ amount: { minor: 4900000 }, day: '2026-10-02' });
    }
  });

  it('keeps a guide that is within double the last sale', () => {
    const quote = resolveQuote(
      request(psa10, 'market_mark', cutoff),
      rowsFor(98000, 49000, '2026-10-02')
    );
    expect(quote.amount?.minor).toBe(9800000);
    expect(quote.basis?.kind).toBe('graded_guide');
  });

  it('does not let a sale older than two years overrule the guide', () => {
    const quote = resolveQuote(
      request(psa10, 'market_mark', cutoff),
      rowsFor(365750, 49000, '2024-11-01')
    );
    expect(quote.amount?.minor).toBe(36575000);
    expect(quote.basis?.kind).toBe('graded_guide');
  });

  it('gives a simulated pull the same slab value as the market mark', () => {
    const rows = rowsFor(365750, 49000, '2026-10-02');
    const mark = resolveQuote(request(psa10, 'market_mark', cutoff), rows);
    const pull = resolveQuote(request(psa10, 'simulated_packs', cutoff), rows);
    expect(pull.amount).toEqual(mark.amount);
    expect(pull.selectedObservationId).toBe(mark.selectedObservationId);
  });
});

describe('purposes that share a basis', () => {
  it('give the same cents for a raw market mark: card page, pack simulator and grading cost', () => {
    const holo = identityFor(UMBREON, 'holofoil');
    const observations = umbreonObservations();
    const mark = resolveQuote(request(holo, 'market_mark', UMBREON_CUTOFF), observations);
    for (const purpose of ['simulated_packs', 'grading', 'alerts', 'modeling'] as const) {
      const other = resolveQuote(request(holo, purpose, UMBREON_CUTOFF), observations);
      expect(other.amount).toEqual(mark.amount);
      expect(other.selectedObservationId).toBe(mark.selectedObservationId);
      expect(other.freshness?.state).toBe(mark.freshness?.state);
    }
  });
});

describe('unknown is not zero', () => {
  const serial: LegacyCardContext = {
    game: 'onepiece',
    language: 'en',
    setId: 'OP01',
    setName: 'Championship 2023',
    catalogId: 'OP01::OP01-120::Shanks (Championship 2023) [Serial Number]',
    name: 'Shanks (Championship 2023) [Serial Number]',
    number: 'OP01-120',
    stamp: 'championship 2023',
  };
  const identity = identityFor(serial, 'normal');

  it('reports no price when the provider stored zero', () => {
    const rows = [observation({ identity, feed: 'optcg', amount: '0', day: '2026-11-29' })];
    const quote = resolveQuote(request(identity, 'market_mark', '2026-12-18'), rows);
    expect(quote.status).toBe('unknown');
    expect(quote.amount).toBeNull();
    expect(quote.rejected[0].reason).toBe('non_positive_amount');
    const receipt = buildReceipt(quote);
    expect(receipt.line.amount).toBeNull();
    expect(receipt.line.text).toBe('No price · Normal · Near Mint');
    expect(receipt.unknown).toEqual({
      reason: 'no_eligible_observation',
      text: 'Prices exist, but none matches this exact print and use.',
    });
  });

  it('reports no price when the provider had no figure, and when nothing was recorded', () => {
    const rows = [observation({ identity, feed: 'optcg', amount: null, day: '2026-11-29' })];
    expect(
      resolveQuote(request(identity, 'market_mark', '2026-12-18'), rows).rejected[0].reason
    ).toBe('unknown_amount');
    const empty = resolveQuote(request(identity, 'market_mark', '2026-12-18'), []);
    expect(empty).toMatchObject({
      status: 'unknown',
      amount: null,
      unknownReason: 'no_observations',
    });
  });

  it('answers every purpose with unknown rather than a number when nothing fits', () => {
    for (const purpose of QUOTE_PURPOSES) {
      const quote = resolveQuote(request(identity, purpose, '2026-12-18'), []);
      expect(quote.amount).toBeNull();
      expect(QUOTE_POLICIES[purpose].summary.length).toBeGreaterThan(20);
    }
  });
});

describe('currency', () => {
  const card: LegacyCardContext = {
    game: 'pokemon',
    language: 'ja',
    setId: 'SV8a',
    setName: 'テラスタルフェスex',
    catalogId: 'sv8a-217',
    name: 'ブラッキーex',
    number: '217',
  };
  const want = identityFor(card, 'normal');
  const euros = (amount: string, extra: Partial<Parameters<typeof observation>[0]> = {}) =>
    observation({
      identity: identityFor(card, 'cardmarket', MIXED),
      feed: 'cardmarket',
      marketplace: 'cardmarket',
      amount,
      currency: 'EUR',
      day: '2026-12-18',
      ...extra,
    });
  const rate: FxRate = {
    base: 'EUR',
    quote: 'USD',
    rate: '1.0462',
    asOf: '2026-12-18',
    source: 'test fixture',
  };

  it('never reads a euro Cardmarket price as dollars', () => {
    const quote = resolveQuote(request(want, 'market_mark', '2026-12-18'), [euros('449.59')]);
    expect(quote.status).toBe('unknown');
    expect(quote.rejected[0]).toMatchObject({
      reason: 'currency_not_convertible',
      detail: 'EUR>USD',
      amount: { minor: 44959, currency: 'EUR' },
    });
  });

  it('converts with a dated rate and shows both amounts', () => {
    const quote = resolveQuote(request(want, 'market_mark', '2026-12-18', { fx: [rate] }), [
      euros('449.59'),
    ]);
    // 449.59 * 1.0462 = 470.361058
    expect(quote.amount).toEqual({ minor: 47036, currency: 'USD', scale: 2 });
    expect(quote.nativeAmount).toEqual({ minor: 44959, currency: 'EUR', scale: 2 });
    expect(quote.fx).toEqual(rate);
    expect(quote.whySelected).toEqual([
      'only_eligible_candidate',
      'mixed_condition_basis',
      'currency_converted',
    ]);
    const receipt = buildReceipt(quote);
    expect(receipt.line.text).toBe('$470.36 · Normal · Mixed conditions · Dec 18, 2026');
    expect(receipt.amounts.native?.formatted).toBe('€449.59');
    expect(receipt.amounts.fx).toMatchObject({ rate: '1.0462', asOf: '2026-12-18' });
    // Asked for in euros, nothing is converted.
    const inEuros = resolveQuote(request(want, 'market_mark', '2026-12-18', { currency: 'EUR' }), [
      euros('449.59'),
    ]);
    expect(inEuros.amount).toEqual({ minor: 44959, currency: 'EUR', scale: 2 });
    expect(inEuros.fx).toBeNull();
  });

  it('prefers a TCGplayer dollar mark over a converted Cardmarket trend', () => {
    const usd = observation({
      identity: want,
      feed: 'tcgdex_ja',
      amount: '455.00',
      day: '2026-12-18',
    });
    const quote = resolveQuote(request(want, 'market_mark', '2026-12-18', { fx: [rate] }), [
      euros('449.59'),
      usd,
    ]);
    expect(quote.amount?.minor).toBe(45500);
    expect(quote.rejected[0]).toMatchObject({
      reason: 'lower_priority_than_selected',
      detail: 'marketplace',
    });
    // Different marketplaces are different bases, so this is not a same-day spread.
    expect(quote.spread).toBeNull();
  });
});

describe('same-day feeds and time', () => {
  const holo = identityFor(UMBREON, 'holofoil');

  it('preserves the spread when two feeds disagree on the same day', () => {
    const rows = [
      observation({
        identity: holo,
        feed: 'tcgcsv',
        feedClass: 'direct',
        amount: '2069.14',
        day: '2026-12-05',
      }),
      observation({ identity: holo, feed: 'tcgdex', amount: '2071.00', day: '2026-12-05' }),
    ];
    const quote = resolveQuote(request(holo, 'market_mark', '2026-12-05'), rows);
    // The marketplace's own export wins; the relay figure is kept beside it, not averaged in.
    expect(quote.amount?.minor).toBe(206914);
    expect(quote.whySelected).toEqual(['most_direct_feed']);
    expect(quote.spread).toMatchObject({
      day: '2026-12-05',
      low: { minor: 206914 },
      high: { minor: 207100 },
    });
    expect(quote.spread?.feeds.map((f) => f.feed)).toEqual(['tcgcsv', 'tcgdex']);
    expect(buildReceipt(quote).spread).toMatchObject({
      low: { formatted: '$2,069.14' },
      high: { formatted: '$2,071.00' },
    });
  });

  it('keeps the last reliable observation visibly dated instead of a newer copy', () => {
    const rows = [
      observation({ identity: holo, feed: 'tcgdex', amount: '2145.10', day: '2026-11-30' }),
      observation({ identity: holo, feed: 'tcgdex', amount: '2069.14', day: '2026-12-04' }),
      observation({ identity: holo, feed: 'tcgdex', amount: '2069.14', day: '2026-12-05' }),
      // Copied forward from 30 November before the 4th and 5th were backfilled.
      observation({
        identity: holo,
        feed: 'tcgdex',
        amount: '2145.10',
        day: '2026-12-18',
        observedDay: '2026-11-30',
      }),
    ];
    const quote = resolveQuote(request(holo, 'market_mark', '2026-12-18'), rows);
    expect(quote.amount?.minor).toBe(206914);
    expect(quote.freshness).toMatchObject({
      state: 'aging',
      observedDay: '2026-12-05',
      refreshDay: '2026-12-05',
      lastChangedDay: '2026-12-04',
      ageDays: 13,
    });
    expect(buildReceipt(quote).line.text).toBe('$2,069.14 · Holofoil · Near Mint · Dec 5, 2026');
  });

  it('ignores anything filed after the cutoff', () => {
    const rows = [
      observation({ identity: holo, feed: 'tcgdex', amount: '2145.10', day: '2026-11-30' }),
      observation({ identity: holo, feed: 'tcgdex', amount: '2069.14', day: '2026-12-05' }),
    ];
    const quote = resolveQuote(request(holo, 'market_mark', '2026-12-01'), rows);
    expect(quote.amount?.minor).toBe(214510);
    expect(quote.rejected).toHaveLength(1);
    expect(quote.rejected[0]).toMatchObject({ reason: 'after_cutoff', asOfDay: '2026-12-05' });
    expect(quote.coverage.afterCutoffRows).toBe(1);
  });

  it('holds a model input to what was provably available before the cutoff', () => {
    const sameDay = observation({
      identity: holo,
      feed: 'tcgdex',
      amount: '2069.14',
      day: '2026-12-05',
    });
    const stamped = { ...sameDay, firstAvailableAt: '2026-12-05T07:10:00Z' };
    expect(
      resolveQuote(request(holo, 'modeling', '2026-12-05T12:00:00Z'), [sameDay]).rejected[0].reason
    ).toBe('point_in_time_unknown');
    expect(
      resolveQuote(request(holo, 'modeling', '2026-12-05T12:00:00Z'), [stamped]).amount?.minor
    ).toBe(206914);
    // Ingested after the cutoff instant on the same market day.
    expect(
      resolveQuote(request(holo, 'modeling', '2026-12-05T06:00:00Z'), [stamped]).rejected[0].reason
    ).toBe('after_cutoff');
    // A row from an earlier day is safe even without an ingestion time.
    expect(
      resolveQuote(request(holo, 'modeling', '2026-12-06T12:00:00Z'), [sameDay]).amount?.minor
    ).toBe(206914);
  });

  it('rejects a quote that contradicts its own lowest listing, and a quarantined match', () => {
    const wrong = observation({
      identity: holo,
      feed: 'tcgdex',
      amount: '207.71',
      day: '2026-12-18',
      flags: { selfContradicting: true },
    });
    const held = observation({
      identity: holo,
      feed: 'tcgcsv',
      feedClass: 'direct',
      amount: '2069.14',
      day: '2026-12-18',
      flags: { quarantined: true },
    });
    const quote = resolveQuote(request(holo, 'market_mark', '2026-12-18'), [wrong, held]);
    expect(quote.status).toBe('unknown');
    expect(quote.rejected.map((r) => [r.feed, r.reason])).toEqual([
      ['tcgcsv', 'quarantined_mapping'],
      ['tcgdex', 'self_contradicting_quote'],
    ]);
  });

  it('uses the mixed-condition guide for grading only as a labelled fallback, and wants three sales', () => {
    const guide = observation({
      identity: identityFor(UMBREON, 'holofoil', MIXED),
      feed: 'pricecharting',
      feedClass: 'guide',
      marketplace: 'pricecharting',
      kind: 'sold_guide',
      amount: '1612.50',
      day: '2026-12-18',
      sampleCount: 60,
    });
    const mark = observation({
      identity: holo,
      feed: 'tcgdex',
      amount: '2145.10',
      day: '2026-12-17',
    });
    expect(resolveQuote(request(holo, 'grading', '2026-12-18'), [guide, mark]).amount?.minor).toBe(
      214510
    );
    const fallback = resolveQuote(request(holo, 'grading', '2026-12-18'), [guide]);
    expect(fallback.amount?.minor).toBe(161250);
    expect(fallback.basis?.asset).toEqual({ kind: 'raw', condition: 'mixed' });
    expect(buildReceipt(fallback).line.condition).toBe('Mixed conditions');

    const thin = observation({
      identity: identityFor(UMBREON, 'holofoil', slab('sgc', '10')),
      feed: 'pricecharting',
      feedClass: 'guide',
      marketplace: 'pricecharting',
      kind: 'graded_guide',
      amount: '2450.00',
      day: '2026-12-18',
      sampleCount: 1,
    });
    const slabQuote = resolveQuote(
      request(identityFor(UMBREON, 'holofoil', slab('sgc', '10')), 'grading', '2026-12-18'),
      [thin]
    );
    expect(slabQuote.status).toBe('unknown');
    expect(slabQuote.rejected[0]).toMatchObject({ reason: 'insufficient_sample', detail: '1<3' });
  });
});
