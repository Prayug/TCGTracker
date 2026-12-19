import { describe, expect, it } from 'vitest';
import { pricing } from '@tcgtracker/shared';
import {
  compareFigures,
  resolveQuote,
  thesisFigure,
  type FigureBasis,
  type ServerCardQuote,
} from '../quote';

const figure = (overrides: Partial<FigureBasis>): FigureBasis => ({
  label: 'This page',
  value: 100,
  kind: 'market_mark',
  marketplace: 'tcgplayer',
  finish: 'holofoil',
  condition: 'Near Mint',
  day: '2026-12-17',
  ...overrides,
});

describe('compareFigures: basis decides, not size', () => {
  it('calls a small gap between two finishes a different basis', () => {
    // 3% apart: a 25% tolerance would have called these "the same".
    const c = compareFigures(
      figure({ value: 100 }),
      figure({ label: 'The analysis', value: 103, finish: 'reverseHolofoil' })
    );
    expect(c.sameBasis).toBe(false);
    expect(c.differences.map((d) => d.code)).toEqual(['finish']);
    expect(c.headline).toContain('Holofoil against Reverse Holofoil');
    expect(c.deltaCents).toBe(300);
  });

  it('calls a large gap on the same basis a disagreement, not a different thing', () => {
    const c = compareFigures(figure({ value: 100 }), figure({ label: 'The analysis', value: 160 }));
    expect(c.sameBasis).toBe(true);
    expect(c.sameBasisDisagreement).toBe(true);
    expect(c.differences).toEqual([]);
  });

  it('agrees when basis and cents match, whatever the spelling of the finish', () => {
    const c = compareFigures(
      figure({ value: 2069.14, finish: 'Reverse Holofoil' }),
      figure({ label: 'The analysis', value: 2069.14, finish: 'reverseHolofoil' })
    );
    expect(c.sameBasis).toBe(true);
    expect(c.sameBasisDisagreement).toBe(false);
    expect(c.deltaCents).toBe(0);
  });

  it('names kind, condition and day differences', () => {
    const c = compareFigures(
      figure({}),
      figure({
        label: 'PriceCharting ungraded',
        value: 80,
        kind: 'sold_guide',
        marketplace: 'pricecharting',
        condition: 'Mixed conditions',
        day: '2026-12-01',
      })
    );
    expect(c.differences.map((d) => d.code)).toEqual([
      'kind',
      'marketplace',
      'condition',
      'observed_day',
    ]);
    expect(c.differences[3].text).toBe('Read on different days: Dec 17, 2026 against Dec 1, 2026.');
  });

  it('treats an unstated finish as not the same, and unknown as nothing to reconcile', () => {
    expect(compareFigures(figure({}), figure({ finish: null })).sameBasis).toBe(false);
    const unknown = compareFigures(figure({}), figure({ value: null }));
    expect(unknown.comparable).toBe(false);
    expect(unknown.sameBasisDisagreement).toBe(false);
    expect(unknown.deltaCents).toBeNull();
  });

  it('reads the analysis basis from priceBasis', () => {
    const f = thesisFigure({
      currentPrice: 41.2,
      priceBasis: {
        finish: 'normal',
        kind: 'market_mark',
        marketplace: 'tcgplayer',
        condition: 'Near Mint',
        observedDay: '2026-12-16',
      },
    });
    expect(f).toMatchObject({ value: 41.2, finish: 'normal', day: '2026-12-16' });
    expect(thesisFigure({ currentPrice: 0 })?.value).toBeNull();
    expect(thesisFigure(null)).toBeNull();
  });
});

function serverQuote(
  finishKey: string,
  price: number,
  day: string,
  cutoff: string
): ServerCardQuote {
  const context: pricing.LegacyCardContext = {
    game: 'pokemon',
    language: 'en',
    setId: 'swsh7',
    setName: 'Evolving Skies',
    catalogId: 'swsh7-215',
    name: 'Umbreon VMAX',
    number: '215',
  };
  const observations = pricing.observationsFromPriceHistoryRow(
    {
      uniqueIdentifier: `swsh7|215|${finishKey}`,
      date: day,
      source: 'tcgcsv',
      marketPrice: price,
      subTypeName: finishKey,
    },
    context
  );
  const quote = pricing.resolveQuote(
    {
      identity: pricing.legacyIdentity(context, finishKey, { kind: 'raw', condition: 'near_mint' }),
      purpose: 'market_mark',
      cutoff,
      currency: 'USD',
      snapshotId: 'test',
    },
    observations
  );
  return {
    cardId: 'swsh7-215',
    game: 'pokemon',
    finishDefaulted: false,
    finishes: [],
    quote,
    receipt: pricing.buildReceipt(quote),
  };
}

describe('resolveQuote headline', () => {
  const now = new Date('2026-12-18T15:00:00Z');
  const base = {
    finishMarket: 1900,
    catalogPrice: 2100,
    finishLabel: 'Holofoil',
    isOnePiece: false,
    now,
  };

  it('uses the server quote for the selected finish, to the cent, with its receipt', () => {
    const server = serverQuote('holofoil', 2069.14, '2026-12-17', '2026-12-18');
    const q = resolveQuote({
      ...base,
      history: [{ date: '2026-12-17', price: 2050 }],
      finishKey: 'holofoil',
      server,
    });
    expect(q.value).toBe(2069.14);
    expect(q.traceRef).toBe(server.quote.traceRef);
    expect(q.receipt?.line.text).toBe(server.receipt.line.text);
    expect(q.asOf).toBe('2026-12-17');
    expect(q.asOfLabel).toBe('Dec 17, 2026');
    expect(q.basis).toMatchObject({ kind: 'market_mark', finish: 'holofoil', day: '2026-12-17' });
  });

  it('ignores a server quote that answers a different finish (a late response)', () => {
    const late = serverQuote('reverseHolofoil', 31.5, '2026-12-17', '2026-12-18');
    const q = resolveQuote({
      ...base,
      history: [{ date: '2026-12-17', price: 2050 }],
      finishKey: 'holofoil',
      server: late,
    });
    expect(q.value).toBe(2050);
    expect(q.traceRef).toBeNull();
  });

  it('does not change when the chart range changes', () => {
    const full = Array.from({ length: 400 }, (_, i) => ({
      date: pricing.isoDayOf(new Date(Date.UTC(2025, 10, 14 + i)).toISOString()) as string,
      price: 1000 + i,
    }));
    const headline = (history: typeof full) =>
      resolveQuote({ ...base, history, finishKey: 'holofoil' }).value;
    // The page always passes the full series; a range slice ends on the same
    // latest point, so the headline is the same for every range.
    expect(headline(full)).toBe(headline(full.slice(-30)));
    expect(headline(full)).toBe(headline(full.slice(-7)));
    const server = serverQuote('holofoil', 2069.14, '2026-12-17', '2026-12-18');
    const withServer = (history: typeof full) =>
      resolveQuote({ ...base, history, finishKey: 'holofoil', server }).value;
    expect(withServer(full)).toBe(2069.14);
    expect(withServer(full.slice(0, 5))).toBe(2069.14);
    expect(withServer([])).toBe(2069.14);
  });
});

/**
 * Zone-independent by construction: run this file under several viewer zones,
 *   TZ=Pacific/Honolulu npx vitest run <this file>
 *   TZ=Asia/Tokyo npx vitest run <this file>
 * (a worker thread cannot change its own zone, so the zone comes from the
 * environment). The assertions are identical in every zone.
 */
describe('dates are market days, not instants', () => {
  const dated = (date: string, now: string) =>
    resolveQuote({
      history: [{ date, price: 10 }],
      finishMarket: null,
      catalogPrice: null,
      finishLabel: 'Normal',
      isOnePiece: false,
      now: new Date(now),
    });

  it('renders a date-only observation as written, whatever the viewer zone', () => {
    const q = dated('2026-12-05', '2026-12-18T15:00:00Z');
    expect(q.asOf).toBe('2026-12-05');
    expect(q.asOfLabel).toBe('Dec 5, 2026');
    expect(q.basis.day).toBe('2026-12-05');
    expect(q.stale).toBe(false); // 13 market days old in every zone

    // Control: west of UTC, the naive rendering this replaces shows the day before.
    const naive = new Date('2026-12-05').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const westOfUtc = new Date('2026-12-05T00:00:00Z').getTimezoneOffset() > 0;
    expect(naive).toBe(westOfUtc ? 'Dec 4, 2026' : 'Dec 5, 2026');
  });

  it('a SQLite timestamp and an ISO instant are filed under the market (US Eastern) day', () => {
    // 02:30 UTC on the 6th is still the 5th in New York.
    expect(dated('2026-12-06 02:30:00', '2026-12-18T15:00:00Z').asOfLabel).toBe('Dec 5, 2026');
    expect(dated('2026-12-06T02:30:00Z', '2026-12-18T15:00:00Z').asOfLabel).toBe('Dec 5, 2026');
  });

  it('a stale guide says its own date, and staleness is counted in market days', () => {
    // 03:30 UTC on the 18th is still the 17th in New York: 14 days, not stale.
    const edge = dated('2026-12-03', '2026-12-18T03:30:00Z');
    expect(edge.stale).toBe(false);
    const later = dated('2026-12-03', '2026-12-18T15:00:00Z');
    expect(later.stale).toBe(true);
    expect(later.asOf).toBe('2026-12-03');
    expect(later.asOfLabel).toBe('Dec 3, 2026');
  });
});
