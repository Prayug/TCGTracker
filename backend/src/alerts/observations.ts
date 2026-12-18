/**
 * Where an alert's observation comes from: the shared quote contract.
 *
 * Price rules read the `alerts` policy (a market mark read from the
 * marketplace within three days; copies and carried-forward rows never
 * answer). A landed ask reads the `executable_ask` policy and adds the
 * buyer's stated shipping and tax through the cost engine. A PSA premium
 * compares the `alerts` raw mark with the PSA 10 sold guide under the
 * `grading` policy (at least three sales), which must be a fresh reading.
 *
 * Anything short of that is reported as not eligible with its reason. The
 * evaluator treats that as "no observation": it cannot fire and it is not a
 * crossing.
 */
import { createHash } from 'crypto';
import type { Database } from 'sqlite3';
import { cost, pricing } from '@tcgtracker/shared';
import {
  getCardQuote,
  settleQueries,
  type CardQuote,
  type CardQuoteQuery,
  type QuoteClock,
} from '../pricing/quoteService';
import { allDbRows } from '../utils/dbAsync';
import { PPM, type AlertObservation, type AlertReading } from './evaluator';
import type { AlertGame, AlertRecord } from './rules';

/** A saved search wider than this is asked to narrow, never silently cut. */
export const SAVED_SEARCH_LIMIT = 200;

export interface AlertSource {
  read(alert: AlertRecord, now: Date): Promise<AlertReading>;
}

export type QuoteReader = (query: CardQuoteQuery, clock: QuoteClock) => Promise<CardQuote | null>;
export type SearchReader = (
  game: AlertGame,
  query: string,
  setId: string | null
) => Promise<{ ids: string[]; truncated: boolean }>;

const ineligible = (
  reason: Extract<AlertReading, { status: 'ineligible' }>['reason'],
  detail: string | null = null
): AlertReading => ({ status: 'ineligible', reason, detail });

interface Leg {
  cents: number;
  day: string;
  key: string;
  basis: string;
  traceRef: string;
}

/** A quote an alert may act on, or the reason it may not. */
export function legFromQuote(
  result: CardQuote | null,
  policyName: string,
  requireFresh: boolean
): { leg: Leg } | { reading: AlertReading } {
  if (!result) return { reading: ineligible('unknown_print') };
  const { quote, receipt } = result;
  if (quote.status !== 'resolved' || !quote.amount || !quote.freshness) {
    const reasons = quote.rejected.map((candidate) => candidate.reason);
    if (reasons.includes('too_old_for_purpose')) {
      const newest = quote.rejected
        .filter((candidate) => candidate.reason === 'too_old_for_purpose')
        .map((candidate) => candidate.observedDay)
        .sort()
        .pop();
      return { reading: ineligible('stale', newest ?? null) };
    }
    if (reasons.includes('carried_forward_not_allowed')) {
      return { reading: ineligible('carried_forward') };
    }
    return { reading: ineligible('no_observation', quote.unknownReason) };
  }
  if (quote.freshness.carriedForward) return { reading: ineligible('carried_forward') };
  if (requireFresh && quote.freshness.state !== 'fresh') {
    return { reading: ineligible('stale', quote.freshness.observedDay) };
  }
  if (quote.amount.currency !== 'USD' || quote.amount.scale !== 2) {
    return { reading: ineligible('no_observation', 'currency') };
  }
  const source = receipt.source;
  const basis = [
    source ? `${source.marketplaceLabel} ${source.kindLabel.toLowerCase()}` : null,
    receipt.line.finish,
    receipt.line.condition,
    `${policyName} policy`,
  ]
    .filter((part): part is string => Boolean(part))
    .join(', ');
  return {
    leg: {
      cents: quote.amount.minor,
      day: quote.freshness.observedDay,
      key: quote.selectedObservationId ?? `${quote.freshness.observedDay}:${quote.amount.minor}`,
      basis,
      traceRef: quote.traceRef,
    },
  };
}

export async function searchCatalog(
  db: Database,
  game: AlertGame,
  query: string,
  setId: string | null
): Promise<{ ids: string[]; truncated: boolean }> {
  const like = `%${query.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  const rows =
    game === 'onepiece'
      ? await allDbRows<{ id: string }>(
          db,
          `SELECT catalogId AS id FROM onepiece_catalog
            WHERE cardName LIKE ? ESCAPE '\\' AND (? IS NULL OR setId = ?)
            ORDER BY catalogId LIMIT ?`,
          [like, setId, setId, SAVED_SEARCH_LIMIT + 1]
        )
      : await allDbRows<{ id: string }>(
          db,
          `SELECT cardId AS id FROM catalog_cards
            WHERE cardName LIKE ? ESCAPE '\\' AND (? IS NULL OR setId = ?)
            ORDER BY cardId LIMIT ?`,
          [like, setId, setId, SAVED_SEARCH_LIMIT + 1]
        );
  const ids = rows.map((row) => row.id);
  return { ids: ids.slice(0, SAVED_SEARCH_LIMIT), truncated: ids.length > SAVED_SEARCH_LIMIT };
}

export function createAlertSource(deps: {
  quote?: QuoteReader;
  search: SearchReader;
}): AlertSource {
  const readQuote = deps.quote ?? getCardQuote;

  async function quoteFor(
    alert: AlertRecord,
    now: Date,
    extra: Pick<CardQuoteQuery, 'purpose' | 'grader' | 'grade'>
  ): Promise<CardQuote | null | 'ambiguous'> {
    let query: CardQuoteQuery = {
      game: alert.game,
      cardId: alert.cardId,
      finish: alert.finish,
      ...extra,
    };
    if (alert.game === 'onepiece' && !deps.quote) {
      // An image id shared by several printings names no exact print.
      const [settled] = await settleQueries([query]);
      if (settled.kind === 'ambiguous') return 'ambiguous';
      query = settled.query;
    }
    return readQuote(query, { now: () => now });
  }

  async function priceLeg(
    alert: AlertRecord,
    now: Date
  ): Promise<{ leg: Leg } | { reading: AlertReading }> {
    const result = await quoteFor(alert, now, { purpose: 'alerts' });
    if (result === 'ambiguous') return { reading: ineligible('unknown_print', 'ambiguous') };
    return legFromQuote(result, 'Alert', false);
  }

  return {
    async read(alert, now) {
      if (!alert.kind) return ineligible('unsupported_kind', alert.legacyType);

      if (alert.kind === 'saved_search') {
        const query = (alert.params.query ?? '').trim();
        if (query.length < 2) return ineligible('incomplete_rule', 'query');
        const found = await deps.search(alert.game, query, alert.params.setId ?? null);
        if (found.truncated) return ineligible('too_broad', String(SAVED_SEARCH_LIMIT));
        const members = [...found.ids].sort();
        const digest = createHash('sha1').update(members.join('\n')).digest('hex').slice(0, 16);
        return {
          status: 'eligible',
          observation: {
            key: `search:${members.length}:${digest}`,
            value: members.length,
            unit: 'matches',
            observedDay: pricing.marketDayOfInstant(now.toISOString()) ?? '',
            basis: 'Prints in the catalog whose name contains the search',
            traceRef: null,
            members,
          },
        };
      }

      if (alert.kind === 'landed_ask') {
        const shippingCents = alert.params.shippingCents;
        if (shippingCents == null) return ineligible('incomplete_rule', 'shipping');
        const result = await quoteFor(alert, now, { purpose: 'executable_ask' });
        if (result === 'ambiguous') return ineligible('unknown_print', 'ambiguous');
        const read = legFromQuote(result, 'Lowest ask', false);
        if ('reading' in read) return read.reading;
        // An asking price older than three days is no longer an offer.
        const ageDays = result?.quote.freshness?.ageDays ?? Infinity;
        if (ageDays > 3) return ineligible('stale', read.leg.day);
        const landed = cost.cashCost({
          paidPriceCents: read.leg.cents,
          buyerShippingCents: shippingCents,
          purchaseTaxPpm: alert.params.taxPpm ?? 0,
        });
        if (landed.totalCents == null) return ineligible('no_observation', 'landed');
        const observation: AlertObservation = {
          key: `${read.leg.key}|ship${shippingCents}|tax${alert.params.taxPpm ?? 0}`,
          value: landed.totalCents,
          unit: 'cents',
          observedDay: read.leg.day,
          basis: `${read.leg.basis}, plus your shipping and tax. An asking price, not a sale`,
          traceRef: read.leg.traceRef,
          parts: [
            { label: 'Lowest listing', value: read.leg.cents, unit: 'cents' },
            { label: 'Shipping', value: shippingCents, unit: 'cents' },
            { label: 'Sales tax', value: landed.purchaseTaxCents ?? 0, unit: 'cents' },
          ],
        };
        return { status: 'eligible', observation };
      }

      const raw = await priceLeg(alert, now);
      if ('reading' in raw) return raw.reading;

      if (alert.kind === 'psa_premium') {
        const slabResult = await quoteFor(alert, now, {
          purpose: 'grading',
          grader: 'psa',
          grade: '10',
        });
        if (slabResult === 'ambiguous') return ineligible('unknown_print', 'ambiguous');
        const slab = legFromQuote(slabResult, 'Grading', true);
        if ('reading' in slab) return slab.reading;
        if (!(raw.leg.cents > 0)) return ineligible('no_observation', 'raw');
        const premiumPpm = Math.round(((slab.leg.cents - raw.leg.cents) * PPM) / raw.leg.cents);
        return {
          status: 'eligible',
          observation: {
            key: `${raw.leg.key}|${slab.leg.key}`,
            value: premiumPpm,
            unit: 'ppm',
            // A pair is only as recent as its older half.
            observedDay: raw.leg.day < slab.leg.day ? raw.leg.day : slab.leg.day,
            basis: `PSA 10 sold guide over the raw price. ${slab.leg.basis}; ${raw.leg.basis}`,
            traceRef: slab.leg.traceRef,
            parts: [
              {
                label: 'PSA 10 guide',
                value: slab.leg.cents,
                unit: 'cents',
                observedDay: slab.leg.day,
              },
              { label: 'Raw price', value: raw.leg.cents, unit: 'cents', observedDay: raw.leg.day },
            ],
          },
        };
      }

      return {
        status: 'eligible',
        observation: {
          key: raw.leg.key,
          value: raw.leg.cents,
          unit: 'cents',
          observedDay: raw.leg.day,
          basis: raw.leg.basis,
          traceRef: raw.leg.traceRef,
        },
      };
    },
  };
}
