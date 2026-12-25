import { pricing } from '@tcgtracker/shared';
import { createEventLoopBreather } from '../utils/eventLoop';
import { nativeSha256Hex } from '../utils/nativeSha256';
import {
  loadOnePieceObservations,
  loadPokemonObservations,
  loadSnapshotId,
  matchOnePieceIds,
  type CardObservations,
  type FinishOption,
  type OnePiecePrintRef,
} from './observationStore';

/**
 * Resolves quotes for catalog cards from the stored tables. This is the one
 * place the backend turns "a card, a finish, a purpose" into a number; every
 * reader that needs a headline goes through it.
 */

export interface CardQuoteQuery {
  game: pricing.Game;
  cardId: string;
  /** Variant key ("holofoil", "1stEditionHolofoil"). Omit for the card's default finish. */
  finish?: string | null;
  purpose: pricing.QuotePurpose;
  /** Raw condition. Defaults to Near Mint. Ignored when a slab is named. */
  condition?: pricing.RawCondition;
  /** Slab: grading company and the label as written ("10", "10 black", "10 pristine"). */
  grader?: string | null;
  grade?: string | null;
  /** ISO instant or market day. Defaults to the caller-supplied "now". */
  cutoff?: string | null;
  currency?: pricing.CurrencyCode;
}

export interface CardQuote {
  cardId: string;
  game: pricing.Game;
  /** True when the caller named no finish and the catalog default was used. */
  finishDefaulted: boolean;
  finishes: FinishOption[];
  quote: pricing.ResolvedQuote;
  receipt: pricing.QuoteReceipt;
}

export interface QuoteClock {
  /** Current instant. Injected so nothing below reads the system clock. */
  now: () => Date;
}

const RAW_CONDITIONS: pricing.RawCondition[] = [
  'near_mint',
  'lightly_played',
  'moderately_played',
  'heavily_played',
  'damaged',
];
const CURRENCIES: pricing.CurrencyCode[] = ['USD', 'EUR', 'JPY', 'GBP', 'CAD', 'AUD'];

export const isQuotePurpose = (value: unknown): value is pricing.QuotePurpose =>
  typeof value === 'string' && pricing.QUOTE_PURPOSES.indexOf(value as pricing.QuotePurpose) >= 0;
export const isRawCondition = (value: unknown): value is pricing.RawCondition =>
  typeof value === 'string' && RAW_CONDITIONS.indexOf(value as pricing.RawCondition) >= 0;
export const isCurrencyCode = (value: unknown): value is pricing.CurrencyCode =>
  typeof value === 'string' && CURRENCIES.indexOf(value as pricing.CurrencyCode) >= 0;

/** Default cutoff: the current market day, so every screen asking today shares one request. */
export function defaultCutoff(clock: QuoteClock): string {
  return pricing.marketDayOfInstant(clock.now().toISOString()) as string;
}

function assetFor(query: CardQuoteQuery): pricing.AssetScope {
  if (query.grader && query.grade) {
    return { kind: 'slab', ...pricing.parseSlabGrade(query.grader, query.grade) };
  }
  return { kind: 'raw', condition: query.condition ?? 'near_mint' };
}

/** Pure: resolve one query against observations already loaded. */
export function resolveCardQuote(
  query: CardQuoteQuery,
  loaded: CardObservations,
  cutoff: string,
  snapshotId: string | null
): CardQuote {
  const requested = query.finish && query.finish.trim() !== '' ? query.finish : null;
  const variantKey = requested ?? loaded.finishes[0]?.variantKey ?? 'normal';
  const identity = pricing.legacyIdentity(loaded.card, variantKey, assetFor(query));
  const quote = pricing.resolveQuote(
    {
      identity,
      purpose: query.purpose,
      cutoff,
      currency: query.currency ?? 'USD',
      snapshotId,
    },
    loaded.observations,
    { sha256: nativeSha256Hex }
  );
  return {
    cardId: query.cardId,
    game: query.game,
    finishDefaulted: requested == null,
    finishes: loaded.finishes,
    quote,
    receipt: pricing.buildReceipt(quote),
  };
}

async function loadFor(
  queries: readonly CardQuoteQuery[],
  cutoffDay: string
): Promise<Map<string, CardObservations>> {
  const pokemon = queries.filter((q) => q.game === 'pokemon').map((q) => q.cardId);
  const onePiece = queries.filter((q) => q.game === 'onepiece').map((q) => q.cardId);
  const [pokemonRows, onePieceRows] = await Promise.all([
    loadPokemonObservations(pokemon, cutoffDay),
    loadOnePieceObservations(onePiece, cutoffDay),
  ]);
  const out = new Map<string, CardObservations>();
  pokemonRows.forEach((value, key) => out.set(`pokemon\u0001${key}`, value));
  onePieceRows.forEach((value, key) => out.set(`onepiece\u0001${key}`, value));
  return out;
}

/**
 * Quotes for a list of queries that share one cutoff. Unknown cards map to
 * `null`; a known card with no usable price still returns a quote whose
 * status is `unknown`, with the reasons.
 */
export async function getCardQuotes(
  queries: readonly CardQuoteQuery[],
  clock: QuoteClock,
  cutoffOverride?: string | null
): Promise<Array<CardQuote | null>> {
  const cutoff =
    cutoffOverride && cutoffOverride.trim() !== '' ? cutoffOverride : defaultCutoff(clock);
  // Each distinct cutoff loads its own rows, exactly as a single request for
  // that cutoff would, so a list item and a single request share one answer
  // and one trace reference.
  const dayOf = (value: string): string => pricing.marketDayOfInstant(value) ?? value.slice(0, 10);
  const effective = queries.map((query) => query.cutoff ?? cutoff);
  const groups = new Map<string, CardQuoteQuery[]>();
  queries.forEach((query, index) => {
    const day = dayOf(effective[index]);
    const group = groups.get(day);
    if (group) group.push(query);
    else groups.set(day, [query]);
  });
  const days = Array.from(groups.keys());
  const [snapshotId, loadedByDay] = await Promise.all([
    loadSnapshotId(),
    Promise.all(days.map((day) => loadFor(groups.get(day) as CardQuoteQuery[], day))),
  ]);
  // Resolving is all CPU. A long list lets other requests in between cards.
  const breathe = createEventLoopBreather();
  const quotes: Array<CardQuote | null> = [];
  for (let index = 0; index < queries.length; index++) {
    const query = queries[index];
    const loaded = loadedByDay[days.indexOf(dayOf(effective[index]))];
    const rows = loaded.get(`${query.game}\u0001${query.cardId}`);
    quotes.push(rows ? resolveCardQuote(query, rows, effective[index], snapshotId) : null);
    await breathe();
  }
  return quotes;
}

export async function getCardQuote(
  query: CardQuoteQuery,
  clock: QuoteClock
): Promise<CardQuote | null> {
  const [quote] = await getCardQuotes([query], clock, query.cutoff);
  return quote;
}

export type SettledQuery =
  /** The query names one printing. `requestedId` is set when an image id was given instead of the catalog id. */
  | { kind: 'query'; query: CardQuoteQuery; requestedId?: string }
  /** A One Piece image id carried by more than one printing. The caller must name one by catalog id. */
  | { kind: 'ambiguous'; requestedId: string; candidates: OnePiecePrintRef[] };

/**
 * Rewrites One Piece queries that carry an image id to the catalog id of the
 * one printing it names, and marks those whose id is shared by several
 * printings. Pokemon queries and unknown ids pass through unchanged.
 */
export async function settleQueries(queries: readonly CardQuoteQuery[]): Promise<SettledQuery[]> {
  const onePieceIds = queries.filter((q) => q.game === 'onepiece').map((q) => q.cardId);
  const matches = await matchOnePieceIds(onePieceIds);
  return queries.map((query): SettledQuery => {
    const match = query.game === 'onepiece' ? matches.get(query.cardId) : undefined;
    if (!match) return { kind: 'query', query };
    if (match.kind === 'ambiguous') {
      return { kind: 'ambiguous', requestedId: query.cardId, candidates: match.candidates };
    }
    if (match.matchedBy === 'catalog_id') return { kind: 'query', query };
    return {
      kind: 'query',
      query: { ...query, cardId: match.catalogId },
      requestedId: query.cardId,
    };
  });
}

/** Compact form for list screens: the line at rest plus what is needed to open the receipt. */
export interface QuoteSummary {
  cardId: string;
  game: pricing.Game;
  purpose: pricing.QuotePurpose;
  status: 'resolved' | 'unknown';
  /** Dollars as a number for existing consumers; `null` when unknown, never 0. */
  price: number | null;
  amount: pricing.MoneyView | null;
  line: pricing.QuoteReceipt['line'];
  finish: string;
  finishDefaulted: boolean;
  kind: pricing.ObservationKind | null;
  feed: string | null;
  freshness: pricing.FreshnessState | null;
  observedDay: string | null;
  unknownReason: pricing.ResolvedQuote['unknownReason'];
  traceRef: string;
}

export function summarize(result: CardQuote): QuoteSummary {
  const { quote, receipt } = result;
  return {
    cardId: result.cardId,
    game: result.game,
    purpose: quote.purpose,
    status: quote.status,
    price: quote.amount ? pricing.moneyToNumber(quote.amount) : null,
    amount: quote.amount ? pricing.moneyView(quote.amount) : null,
    line: receipt.line,
    finish: quote.identity.finish,
    finishDefaulted: result.finishDefaulted,
    kind: quote.basis ? quote.basis.kind : null,
    feed: quote.basis ? quote.basis.feed : null,
    freshness: quote.freshness ? quote.freshness.state : null,
    observedDay: quote.freshness ? quote.freshness.observedDay : null,
    unknownReason: quote.unknownReason,
    traceRef: quote.traceRef,
  };
}
