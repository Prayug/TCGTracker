import { pricing } from '@tcgtracker/shared';
import { axios } from '../../config/apiClient';
import { buildApiUrl } from '../../config/env';

/**
 * Decide which number is the headline "market estimate" for a card + finish,
 * and say exactly what it is. Precedence:
 *   1. Latest observation in the finish's own price series (dated).
 *   2. TCGplayer market price for that finish (listing-derived, undated).
 *   3. Catalog snapshot price on the card record (finish may differ).
 * Asking prices (listing low/mid) are never promoted to the headline.
 */
export interface QuoteInputs {
  /** Chart points. A restated point carries the day its figure was really read. */
  history: Array<{ date: string; price: number; carriedForward?: boolean; observedDay?: string }>;
  finishMarket: number | null;
  catalogPrice: number | null;
  finishLabel: string;
  isOnePiece: boolean;
  now?: Date;
  /** Variant key of the selected finish ("reverseHolofoil"); used to check the server quote matches. */
  finishKey?: string;
  /**
   * The /api/quotes answer for this card and finish. When it resolved for the
   * same finish it is the headline, so the page agrees with every other
   * consumer of the endpoint to the cent.
   */
  server?: ServerCardQuote | null;
}

/** What a figure on the page measures. Two figures are comparable only when these match. */
export interface FigureBasis {
  /** Short name used in sentences: "This page", "The analysis". */
  label: string;
  /** Dollars; `null` when unknown. */
  value: number | null;
  kind: pricing.ObservationKind | null;
  marketplace: pricing.Marketplace | null;
  /** Variant key; `null` when the figure does not say which finish it prices. */
  finish: string | null;
  /** "Near Mint", "Mixed conditions"; `null` when not stated. */
  condition: string | null;
  /** Market day the figure was observed. */
  day: string | null;
}

export interface Quote {
  value: number | null;
  kind: 'Market estimate';
  source: string;
  detail: string | null;
  asOf: string | null;
  stale: boolean;
  /** Why this basis was used, for the provenance tooltip. */
  note: string;
}

/** The headline with its basis and, when it came from /api/quotes, its receipt. */
export interface HeadlineQuote extends Quote {
  /** `asOf` as a calendar date ("Dec 5, 2026"), printed from its digits: no timezone can shift it. */
  asOfLabel: string | null;
  /** What the headline measures, for basis comparisons. */
  basis: FigureBasis;
  /** Shared-contract receipt and trace reference when the headline came from /api/quotes. */
  receipt: pricing.QuoteReceipt | null;
  traceRef: string | null;
}

/** GET /api/quotes/card/:id `data` payload. */
export interface ServerCardQuote {
  cardId: string;
  game: pricing.Game;
  finishDefaulted: boolean;
  finishes: Array<{ variantKey: string; edition: string; finish: string; label: string }>;
  quote: pricing.ResolvedQuote;
  receipt: pricing.QuoteReceipt;
}

export interface AmbiguousCardQuote {
  ambiguous: true;
  cardId: string;
  candidates: Array<{
    catalogId: string;
    cardImageId: string | null;
    cardSetId: string | null;
    cardName: string | null;
    setId: string | null;
    setName: string | null;
  }>;
}

export interface CardQuoteQuery {
  game: pricing.Game;
  finish?: string | null;
  purpose?: pricing.QuotePurpose;
  signal?: AbortSignal;
}

/**
 * The authoritative quote plus receipt for a card and finish. `null` when the
 * card has no quote record; an ambiguity (a One Piece image id shared by
 * several printings) is returned as such and never resolved by price.
 */
export async function fetchCardQuote(
  cardId: string,
  query: CardQuoteQuery
): Promise<ServerCardQuote | AmbiguousCardQuote | null> {
  const params = new URLSearchParams({ game: query.game });
  if (query.finish) params.set('finish', query.finish);
  if (query.purpose) params.set('purpose', query.purpose);
  const url = buildApiUrl(`/api/quotes/card/${encodeURIComponent(cardId)}?${params.toString()}`);
  const response = await axios.get<{ data?: ServerCardQuote } & Partial<AmbiguousCardQuote>>(url, {
    timeout: 15_000,
    signal: query.signal,
    validateStatus: (status) => status === 200 || status === 404 || status === 409,
  });
  if (response.status === 409 && response.data?.ambiguous) {
    return {
      ambiguous: true,
      cardId: response.data.cardId ?? cardId,
      candidates: response.data.candidates ?? [],
    };
  }
  return response.status === 200 && response.data?.data ? response.data.data : null;
}

export function isAmbiguousQuote(
  value: ServerCardQuote | AmbiguousCardQuote | null | undefined
): value is AmbiguousCardQuote {
  return Boolean(value && 'ambiguous' in value && value.ambiguous);
}

export interface BatchQuoteItem {
  cardId: string;
  found: boolean;
  requestedId?: string;
  ambiguous?: boolean;
  candidates?: AmbiguousCardQuote['candidates'];
  error?: string;
  quote?: {
    price: number | null;
    finish: string;
    finishDefaulted: boolean;
    kind: pricing.ObservationKind | null;
    feed: string | null;
    freshness: pricing.FreshnessState | null;
    observedDay: string | null;
    line: pricing.QuoteReceipt['line'];
    traceRef: string;
  };
  receipt?: pricing.QuoteReceipt;
}

/** Quotes for a list (set checklist, vault, wishlist, binder) in one request. */
export async function fetchCardQuotes(
  items: Array<{ cardId: string; game: pricing.Game; finish?: string | null }>,
  options?: { purpose?: pricing.QuotePurpose; detail?: boolean; signal?: AbortSignal }
): Promise<BatchQuoteItem[]> {
  if (items.length === 0) return [];
  const { data } = await axios.post<{ data?: BatchQuoteItem[] }>(
    buildApiUrl('/api/quotes/batch'),
    {
      items: items.map((item) => ({
        cardId: item.cardId,
        game: item.game,
        ...(item.finish ? { finish: item.finish } : {}),
        ...(options?.purpose ? { purpose: options.purpose } : {}),
      })),
      detail: options?.detail ?? false,
    },
    { timeout: 20_000, signal: options?.signal }
  );
  return data?.data ?? [];
}

const CONDITION_LABELS: Record<string, string> = {
  near_mint: 'Near Mint',
  lightly_played: 'Lightly Played',
  moderately_played: 'Moderately Played',
  heavily_played: 'Heavily Played',
  damaged: 'Damaged',
  mixed: 'Mixed conditions',
  unspecified: 'Condition not stated',
};

function sameFinishKey(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = pricing.parseVariantKey(a);
  const pb = pricing.parseVariantKey(b);
  return pa.edition === pb.edition && pa.finish === pb.finish;
}

/** Whole market days from a dated point to the viewer's "now". Date-only strings are read as written. */
function ageInMarketDays(date: string, now: Date): number | null {
  const day = pricing.marketDayOfInstant(date);
  const today = pricing.marketDayOfInstant(now.toISOString());
  return day && today ? pricing.daysBetween(day, today) : null;
}

const STALE_DAYS = 14;

export function resolveQuote(input: QuoteInputs): HeadlineQuote {
  const now = input.now ?? new Date();
  const source = input.isOnePiece ? 'Market' : 'TCGplayer';
  const detail = input.isOnePiece ? null : `${input.finishLabel} · Near Mint`;
  const finishKey = input.finishKey ?? (input.isOnePiece ? 'normal' : null);
  const local = (
    fields: Pick<Quote, 'value' | 'source' | 'detail' | 'asOf' | 'stale' | 'note'>,
    basis: Pick<FigureBasis, 'kind' | 'finish' | 'condition'>
  ): HeadlineQuote => {
    const day = fields.asOf ? pricing.marketDayOfInstant(fields.asOf) : null;
    return {
      ...fields,
      kind: 'Market estimate',
      asOfLabel: pricing.formatMarketDay(day),
      basis: {
        label: 'This page',
        value: fields.value,
        kind: fields.value == null ? null : basis.kind,
        marketplace: fields.value == null ? null : 'tcgplayer',
        finish: basis.finish,
        condition: basis.condition,
        day,
      },
      receipt: null,
      traceRef: null,
    };
  };

  // 1. The server's resolved quote for this exact finish.
  const server = input.server;
  if (
    server &&
    server.quote.status === 'resolved' &&
    server.quote.amount &&
    server.quote.basis &&
    server.quote.freshness &&
    (finishKey == null || sameFinishKey(server.quote.identity.finish, finishKey)) &&
    (finishKey == null ||
      pricing.parseVariantKey(finishKey).edition === server.quote.identity.printing.edition)
  ) {
    const { quote, receipt } = server;
    const basis = quote.basis as pricing.QuoteBasis;
    const freshness = quote.freshness as pricing.QuoteFreshness;
    const condition =
      basis.asset.kind === 'raw'
        ? (CONDITION_LABELS[basis.asset.condition] ?? null)
        : pricing.assetLabel(basis.asset);
    return {
      value: pricing.moneyToNumber(quote.amount as pricing.Money),
      kind: 'Market estimate',
      source: receipt.source?.marketplaceLabel ?? source,
      detail: `${receipt.line.finish} · ${receipt.line.condition}`,
      asOf: freshness.observedDay,
      asOfLabel: pricing.formatMarketDay(freshness.observedDay),
      stale: freshness.state === 'stale',
      note: receipt.why[0]?.text ?? receipt.purposeSummary,
      basis: {
        label: 'This page',
        value: pricing.moneyToNumber(quote.amount as pricing.Money),
        kind: basis.kind,
        marketplace: basis.marketplace,
        finish: finishKey ?? quote.identity.finish,
        condition,
        day: freshness.observedDay,
      },
      receipt,
      traceRef: quote.traceRef,
    };
  }

  const nearMint = { kind: 'market_mark' as const, finish: finishKey, condition: 'Near Mint' };

  // 2. The server answered for this exact finish and has no price. That is the
  // answer: every list reads the same resolver and shows "No price", so a figure
  // from the catalog record or an older local series would contradict them.
  if (
    server &&
    server.quote.status === 'unknown' &&
    (finishKey == null || sameFinishKey(server.quote.identity.finish, finishKey)) &&
    (finishKey == null ||
      server.quote.identity.printing == null ||
      pricing.parseVariantKey(finishKey).edition === server.quote.identity.printing.edition)
  ) {
    return {
      ...local(
        {
          value: null,
          source,
          detail,
          asOf: null,
          stale: false,
          note: 'No market price has been recorded for this finish.',
        },
        nearMint
      ),
      receipt: server.receipt ?? null,
      traceRef: server.quote.traceRef ?? null,
    };
  }

  const last = [...input.history].filter((p) => p.price > 0).pop();
  if (last) {
    // A copied-forward point is dated by the day it was really read.
    const restated = Boolean(last.carriedForward && last.observedDay);
    const readOn = restated ? (last.observedDay as string) : last.date;
    const ageDays = ageInMarketDays(readOn, now);
    const stale = ageDays == null || ageDays > STALE_DAYS;
    // A stale series loses to a live finish quote when one exists.
    if (!stale || !(input.finishMarket && input.finishMarket > 0)) {
      return local(
        {
          value: last.price,
          source,
          detail,
          asOf: readOn,
          stale,
          note: restated
            ? 'Last real read for this finish; later days repeat it.'
            : 'Latest daily snapshot for this finish.',
        },
        nearMint
      );
    }
  }
  if (input.finishMarket && input.finishMarket > 0) {
    return local(
      {
        value: input.finishMarket,
        source,
        detail,
        asOf: null,
        stale: false,
        note: 'TCGplayer market price for this finish (recent sales-weighted).',
      },
      nearMint
    );
  }
  if (input.catalogPrice && input.catalogPrice > 0) {
    return local(
      {
        value: input.catalogPrice,
        source: 'Catalog snapshot',
        detail: input.isOnePiece ? null : 'finish not specified',
        asOf: null,
        stale: false,
        note: 'Only the catalog snapshot is available; it may describe a different finish.',
      },
      { kind: 'market_mark', finish: input.isOnePiece ? 'normal' : null, condition: null }
    );
  }
  return local(
    {
      value: null,
      source,
      detail,
      asOf: null,
      stale: false,
      note: 'No market price is available for this finish.',
    },
    nearMint
  );
}

export type FigureDifferenceCode = 'kind' | 'marketplace' | 'finish' | 'condition' | 'observed_day';

export interface FigureComparison {
  /** Both figures are known, so a gap can be stated. */
  comparable: boolean;
  /** b minus a in cents; `null` when either is unknown. */
  deltaCents: number | null;
  /** Nothing differs in what the two figures measure (as far as both state it). */
  sameBasis: boolean;
  /** Same basis but different cents: one of the two did not come from the same quote. */
  sameBasisDisagreement: boolean;
  differences: Array<{ code: FigureDifferenceCode; a: string; b: string; text: string }>;
  /** One sentence a screen can show before the user acts on either number. */
  headline: string;
}

/**
 * Reconcile two dollar figures by what they measure, not by how far apart
 * they are. A 3% gap between a Holofoil mark and a Reverse Holofoil mark is a
 * different basis; a 40% gap between two reads of the same finish, kind,
 * condition and day is a disagreement. Size alone decides neither.
 *
 * An attribute one side does not state (`null`) is reported as a difference
 * against a side that does state it: "not stated" is not "the same".
 */
export function compareFigures(a: FigureBasis, b: FigureBasis): FigureComparison {
  const differences: FigureComparison['differences'] = [];
  const add = (
    code: FigureDifferenceCode,
    av: string | null,
    bv: string | null,
    noun: string
  ): void => {
    if (av === bv) return;
    const left = av ?? 'not stated';
    const right = bv ?? 'not stated';
    differences.push({ code, a: left, b: right, text: `${noun}: ${left} against ${right}.` });
  };
  const finishOf = (figure: FigureBasis): string | null => {
    if (figure.finish == null) return null;
    const { edition, finish } = pricing.parseVariantKey(figure.finish);
    const prefix = edition === 'unlimited' ? '' : `${pricing.editionLabel(edition)} `;
    return `${prefix}${pricing.finishLabel(finish)}`;
  };
  const comparable = a.value != null && b.value != null;
  if (comparable) {
    add(
      'kind',
      a.kind ? pricing.KIND_LABELS[a.kind] : null,
      b.kind ? pricing.KIND_LABELS[b.kind] : null,
      'Different kind of price'
    );
    add(
      'marketplace',
      a.marketplace ? pricing.MARKETPLACE_LABELS[a.marketplace] : null,
      b.marketplace ? pricing.MARKETPLACE_LABELS[b.marketplace] : null,
      'Different marketplace'
    );
    add('finish', finishOf(a), finishOf(b), 'Different finish');
    add('condition', a.condition, b.condition, 'Different condition');
    add(
      'observed_day',
      pricing.formatMarketDay(a.day),
      pricing.formatMarketDay(b.day),
      'Read on different days'
    );
  }
  const aCents = a.value == null ? null : pricing.decimalToMinor(a.value, 2);
  const bCents = b.value == null ? null : pricing.decimalToMinor(b.value, 2);
  const deltaCents = aCents != null && bCents != null ? bCents - aCents : null;
  const sameBasis = comparable && differences.length === 0;
  const sameBasisDisagreement = sameBasis && deltaCents !== 0;
  let headline: string;
  if (!comparable) {
    headline = 'One of these has no price, so there is nothing to reconcile.';
  } else if (sameBasis) {
    headline = sameBasisDisagreement
      ? `${a.label} and ${b.label} claim to measure the same thing but differ. One of them is wrong.`
      : `${a.label} and ${b.label} measure the same thing and agree.`;
  } else {
    headline = `${a.label} and ${b.label} measure different things. ${differences
      .map((d) => d.text)
      .join(' ')}`;
  }
  return { comparable, deltaCents, sameBasis, sameBasisDisagreement, differences, headline };
}

/**
 * A list price (search, set checklist, Home lookup) from `getCardQuote` in
 * utils/cardPrice.ts, in basis terms, so it can be reconciled with the detail
 * headline by `compareFigures`.
 */
export function listFigure(
  label: string,
  quote: {
    value: number | null;
    basis: {
      kind: pricing.ObservationKind;
      marketplace: pricing.Marketplace;
      finish: string | null;
      condition: string;
      day: string | null;
    } | null;
  }
): FigureBasis {
  const basis = quote.basis;
  return {
    label,
    value: quote.value != null && quote.value > 0 ? quote.value : null,
    kind: basis?.kind ?? null,
    marketplace: basis?.marketplace ?? null,
    finish: basis?.finish ?? null,
    condition: basis ? (CONDITION_LABELS[basis.condition] ?? null) : null,
    day: basis?.day ?? null,
  };
}

/** The buy analysis's reference price, in basis terms, from its `priceBasis` block. */
export function thesisFigure(
  thesis:
    | {
        currentPrice: number | null;
        priceBasis?: {
          finish: string;
          kind: pricing.ObservationKind | null;
          marketplace: pricing.Marketplace | null;
          condition: string | null;
          observedDay: string | null;
        } | null;
      }
    | null
    | undefined
): FigureBasis | null {
  if (!thesis) return null;
  const basis = thesis.priceBasis ?? null;
  return {
    label: 'The analysis',
    value: thesis.currentPrice != null && thesis.currentPrice > 0 ? thesis.currentPrice : null,
    kind: basis?.kind ?? null,
    marketplace: basis?.marketplace ?? null,
    finish: basis?.finish ?? null,
    condition: basis?.condition ?? null,
    day: basis?.observedDay ? pricing.marketDayOfInstant(basis.observedDay) : null,
  };
}

/**
 * @deprecated A size tolerance cannot tell whether two numbers measure the
 * same thing. Use `compareFigures` (or `pricing.compareQuotes` for two
 * resolved quotes). Kept only for callers outside this feature.
 */
export function figuresDisagree(
  a: number | null | undefined,
  b: number | null | undefined,
  tolerance = 0.25
): boolean {
  if (!a || !b || a <= 0 || b <= 0) return false;
  const ratio = a / b;
  return ratio > 1 + tolerance || ratio < 1 / (1 + tolerance);
}
