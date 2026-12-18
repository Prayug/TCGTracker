import type { PokemonCard } from '../types/pokemon';
import type {
  MoverMarketStatus,
  MoverSourceSnapshot,
  MoversResult,
  TopMoverEntry,
} from '../services/moversApi';

/** Normalize price_history finishes (reverseholofoil) to tcgplayer-style keys (reverseHolofoil). */
export const toVariantKey = (subType?: string | null): string => {
  if (!subType) return 'normal';
  const cleaned = subType.replace(/[\s_-]+/g, '').toLowerCase();
  const known: Record<string, string> = {
    normal: 'normal',
    holofoil: 'holofoil',
    reverseholofoil: 'reverseHolofoil',
    '1stedition': '1stEdition',
    '1steditionholofoil': '1stEditionHolofoil',
    unlimited: 'unlimited',
    unlimitedholofoil: 'unlimitedHolofoil',
  };
  if (known[cleaned]) return known[cleaned];
  return subType.replace(/([a-z])([A-Z])/g, '$1$2');
};

export const formatVariantLabel = (subType?: string | null): string => {
  if (!subType) return '';
  return toVariantKey(subType)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());
};

export const moverSubtitle = (entry: TopMoverEntry): string => {
  const parts: string[] = [];
  const setLabel = entry.setName || entry.groupName;
  if (setLabel) {
    parts.push(entry.cardNumber ? `${setLabel} #${entry.cardNumber}` : setLabel);
  } else if (entry.cardNumber) {
    parts.push(`#${entry.cardNumber}`);
  }
  const variant = formatVariantLabel(entry.subTypeName);
  if (variant && variant.toLowerCase() !== 'normal') {
    parts.push(variant);
  }
  return parts.join(' · ');
};

export const moverKey = (e: TopMoverEntry): string =>
  e.uniqueIdentifier || `${e.cardId || 'prod'}-${e.subTypeName || e.productId}`;

export const moverToCard = (entry: TopMoverEntry): PokemonCard => {
  let parsedPrices:
    | Record<string, { market?: number; mid?: number; high?: number; low?: number }>
    | undefined;
  try {
    if (entry.tcgplayerPrices) {
      parsedPrices = JSON.parse(entry.tcgplayerPrices);
    }
  } catch {
    /* ignore */
  }

  const preferredVariant = toVariantKey(entry.subTypeName);
  if (!parsedPrices) parsedPrices = {};
  if (!parsedPrices[preferredVariant]) {
    parsedPrices[preferredVariant] = { market: entry.currentPrice };
  } else {
    parsedPrices[preferredVariant] = {
      ...parsedPrices[preferredVariant],
      market: entry.currentPrice,
    };
  }

  return {
    id: entry.cardId || `prod-${entry.productId}`,
    name: entry.productName,
    uniqueIdentifier: entry.uniqueIdentifier || undefined,
    preferredVariant,
    images: {
      small: entry.imageSmall || entry.imageLarge || '',
      large: entry.imageLarge || entry.imageSmall || '',
    },
    set: {
      id: entry.setId || '',
      name: entry.setName || entry.groupName || '',
      releaseDate: '',
      total: 0,
    },
    number: entry.cardNumber || '',
    rarity: entry.rarity || undefined,
    marketPrice: entry.currentPrice,
    tcgplayer: {
      productId: entry.tcgplayerProductId || undefined,
      prices: parsedPrices,
    },
  };
};

/* ------------------------------------------------------------------------- *
 * What a mover surface says about the data behind it.
 * One reading for Home, the catalog landing and the market overview.
 * ------------------------------------------------------------------------- */

export type MoverViewKind =
  | 'loading'
  | 'slow'
  | 'computing'
  | 'healthy'
  | 'partial'
  | 'stale'
  | 'real_zero'
  | 'no_qualifying'
  | 'no_baseline'
  | 'no_data'
  | 'unsupported'
  | 'offline'
  | 'rate_limited'
  | 'timeout'
  | 'error';

export interface MoverView {
  kind: MoverViewKind;
  /** quiet: nothing to say. notice: the lists stand, with a caveat. problem: the request failed. */
  tone: 'quiet' | 'notice' | 'problem';
  title: string | null;
  detail: string | null;
  /** The rows on screen are a copy saved on an earlier visit. */
  fromCache: boolean;
  /** Latest day the prices are for, and the day they are compared with. */
  asOfDate: string | null;
  baselineDate: string | null;
  elapsedDays: number | null;
  /** "Nov 23 to Nov 30 (7 days)". */
  span: string | null;
  /** What the price floor left out, in words. */
  floorNote: string | null;
  canRetry: boolean;
}

export interface MoverViewInput {
  result: MoversResult | null;
  loading: boolean;
  slow: boolean;
  /** The server is still building its first summary for this query. */
  computing?: boolean;
  waitingSince?: number | null;
}

export interface MoverViewOptions {
  gameLabel: string;
  /** Rows actually shown after any display filter. */
  shownCount: number;
  now: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Nov 30", or "Nov 30, 2025" outside the current year. A date-only value has no time zone. */
export function formatMarketDay(isoDate: string | null | undefined, now: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate ?? '');
  if (!match) return 'an unknown date';
  const [, year, month, day] = match;
  const label = `${MONTHS[Number(month) - 1] ?? month} ${Number(day)}`;
  return Number(year) === new Date(now).getFullYear() ? label : `${label}, ${year}`;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const money = (value: number) => (Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`);

export function moverSpan(
  baselineDate: string | null | undefined,
  asOfDate: string | null | undefined,
  elapsedDays: number | null | undefined,
  now: number
): string | null {
  if (!baselineDate || !asOfDate) return null;
  const days = elapsedDays != null ? ` (${plural(elapsedDays, 'day')})` : '';
  return `${formatMarketDay(baselineDate, now)} to ${formatMarketDay(asOfDate, now)}${days}`;
}

function lateFeedSentence(snapshots: MoverSourceSnapshot[], now: number): string {
  const used = snapshots.filter((s) => s.role === 'used');
  const repeating = used.find((s) => s.carriedForwardDays > 0);
  if (repeating) {
    return `${plural(repeating.carriedForwardDays, 'later day')} from ${repeating.label} only ${
      repeating.carriedForwardDays === 1 ? 'repeats' : 'repeat'
    } earlier prices, so ${repeating.carriedForwardDays === 1 ? 'it is' : 'they are'} not counted as new.`;
  }
  const partial = used.find((s) => s.incompleteDays > 0);
  if (partial) {
    const share =
      partial.newestIncompleteCoverage != null
        ? `, ${Math.round(partial.newestIncompleteCoverage * 100)}% loaded`
        : '';
    return `A newer update from ${partial.label} is only partly in${share}, so it is not ranked yet.`;
  }
  const newest = used
    .map((s) => s.latestSeenDate)
    .filter((d): d is string => Boolean(d))
    .sort()
    .pop();
  return newest
    ? `Nothing newer than ${formatMarketDay(newest, now)} has arrived.`
    : 'Nothing newer has arrived.';
}

function floorNoteOf(market: MoverMarketStatus | undefined): string | null {
  const floor = market?.floor;
  if (!floor || floor.minPrice == null) return null;
  const parts: string[] = [];
  if (floor.belowPriceFloor) {
    parts.push(`${plural(floor.belowPriceFloor, 'print')} under ${money(floor.minPrice)}`);
  }
  if (floor.belowMoveFloor && floor.minAbsDollar != null) {
    parts.push(`${plural(floor.belowMoveFloor, 'move')} smaller than ${money(floor.minAbsDollar)}`);
  }
  if (floor.hiddenByRequestedFloor > 0 && floor.requestedMinPrice != null) {
    parts.push(
      `${plural(floor.hiddenByRequestedFloor, 'mover')} under ${money(floor.requestedMinPrice)}`
    );
  }
  return parts.length ? `Left out: ${parts.join(', ')}.` : null;
}

function savedCopySentence(result: MoversResult, now: number): string {
  if (!result.data || result.fetchedAt == null) return 'There is no saved copy to show.';
  const asOf = result.data.market?.freshness.asOfDate ?? result.data.date;
  const saved = new Date(result.fetchedAt).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `Showing the copy saved ${saved}${asOf ? `, prices as of ${formatMarketDay(asOf, now)}` : ''}.`;
}

/** Read the state of a mover request into what the page should say. */
export function describeMovers(input: MoverViewInput, options: MoverViewOptions): MoverView {
  const { result } = input;
  const { now, gameLabel, shownCount } = options;
  const data = result?.data ?? null;
  const market = data?.market;
  const asOfDate = market?.freshness.asOfDate ?? data?.date ?? null;
  const baselineDate = market?.window.baselineDate ?? null;
  const elapsedDays = market?.window.elapsedDays ?? null;
  const base = {
    fromCache: false,
    asOfDate,
    baselineDate,
    elapsedDays,
    span: moverSpan(baselineDate, asOfDate, elapsedDays, now),
    floorNote: floorNoteOf(market),
    canRetry: false,
  };

  if (result?.failure) {
    const { failure } = result;
    const copy = savedCopySentence(result, now);
    const common = { ...base, tone: 'problem' as const, fromCache: Boolean(data), canRetry: true };
    if (failure.kind === 'rate_limited') {
      const wait = failure.retryAfterMs
        ? ` It asked us to wait ${plural(Math.ceil(failure.retryAfterMs / 1000), 'second')}.`
        : '';
      return {
        ...common,
        kind: 'rate_limited',
        title: 'The price service is limiting requests',
        detail: `Too many requests in a short time.${wait} ${copy}`,
      };
    }
    if (failure.kind === 'offline') {
      return {
        ...common,
        kind: 'offline',
        title: 'The price service is not reachable',
        detail: `${failure.status ? `It answered with a gateway error (${failure.status}). ` : ''}${copy}`,
      };
    }
    if (failure.kind === 'timeout') {
      return {
        ...common,
        kind: 'timeout',
        title:
          failure.status === 202
            ? 'The ranking is still being prepared'
            : 'The price service took too long',
        detail:
          failure.status === 202
            ? `It was not ready after ${plural(3, 'minute')} of waiting. ${copy}`
            : `No answer within 15 seconds. ${copy}`,
      };
    }
    return {
      ...common,
      kind: 'error',
      title: 'The price service returned an error',
      detail: `${failure.status ? `HTTP ${failure.status}. ` : ''}${copy}`,
    };
  }

  if (!data) {
    if (input.computing) {
      return {
        ...base,
        kind: 'computing',
        tone: 'notice',
        title: 'Preparing this ranking',
        detail:
          'The first ranking for this period is being worked out from the price history. It takes a minute or two, then stays ready.',
      };
    }
    if (input.slow) {
      const seconds =
        input.waitingSince != null
          ? Math.max(1, Math.round((now - input.waitingSince) / 1000))
          : null;
      return {
        ...base,
        kind: 'slow',
        tone: 'notice',
        title: 'Still waiting on the price service',
        detail: seconds
          ? `No answer after ${plural(seconds, 'second')}. You can keep browsing while it loads.`
          : 'You can keep browsing while it loads.',
      };
    }
    return { ...base, kind: 'loading', tone: 'quiet', title: null, detail: null };
  }

  if (!market && shownCount === 0) {
    // A server older than this client sends lists with no account of what it compared.
    return {
      ...base,
      kind: 'no_data',
      tone: 'notice',
      title: 'No movers came back',
      detail:
        'The price service sent empty lists without saying which prices it compared, so this says nothing about the market. Search still works.',
      canRetry: true,
    };
  }

  const status = market?.status ?? 'healthy';
  const counts = market?.counts ?? null;
  const span = base.span;
  const spanText = span ? `between ${span.replace(' to ', ' and ').replace(/ \(.*\)$/, '')}` : '';
  // An old comparison is never read out as today's market, whatever it found.
  const staleAge = market?.freshness.ageDays;
  const staleNote =
    market?.freshness.state === 'stale'
      ? ` These prices are ${staleAge != null ? plural(staleAge, 'day') : 'several days'} old. ${lateFeedSentence(
          market.snapshots,
          now
        )}`
      : '';

  switch (status) {
    case 'unsupported':
      return {
        ...base,
        kind: 'unsupported',
        tone: 'notice',
        title: `No price history is tracked for ${gameLabel} on this basis`,
        detail: 'Movers need two dated prices from the same source. Search still works.',
      };
    case 'computing':
      return {
        ...base,
        kind: 'computing',
        tone: 'notice',
        title: 'Preparing this ranking',
        detail:
          'The first ranking for this period is being worked out from the price history. It takes a minute or two, then stays ready.',
      };
    case 'no_data':
      return {
        ...base,
        kind: 'no_data',
        tone: 'notice',
        title: `No ${gameLabel} prices are on file yet`,
        detail: 'Movers appear once two daily price updates have been recorded.',
      };
    case 'no_baseline': {
      const win = market?.window;
      const nearest = market?.snapshots.find((s) => s.nearestEarlierDate)?.nearestEarlierDate;
      return {
        ...base,
        kind: 'no_baseline',
        tone: 'notice',
        title: 'No earlier prices to compare with',
        detail: `Prices are in for ${formatMarketDay(asOfDate, now)}, but there is no complete update ${
          win ? `${win.minElapsedDays} to ${win.maxElapsedDays} days` : 'far enough'
        } before it.${nearest ? ` The closest earlier one is ${formatMarketDay(nearest, now)}.` : ''} Try another period.`,
      };
    }
    case 'real_zero':
      return {
        ...base,
        kind: 'real_zero',
        tone: 'notice',
        title: `Nothing moved by ${money(market?.floor.minAbsDollar ?? 1)} or more`,
        detail: `${
          counts
            ? `${plural(counts.denominator, 'print')} compared ${spanText}: ${counts.unchanged.toLocaleString('en-US')} did not change and ${counts.belowMoveFloor.toLocaleString('en-US')} moved by less than ${money(market?.floor.minAbsDollar ?? 1)}.`
            : `Prices were compared ${spanText} and none moved enough to rank.`
        }${staleNote}`,
      };
    case 'no_qualifying':
      return {
        ...base,
        kind: 'no_qualifying',
        tone: 'notice',
        title: 'No moves passed the checks',
        detail: `${
          counts
            ? counts.denominator === 0
              ? `${plural(counts.universe, 'print')} priced on ${formatMarketDay(asOfDate, now)}, but none has a usable earlier price from the same source.`
              : `${plural(counts.movedBeforeQuality, 'print')} moved ${spanText}, but each was a single jump, a one-day spike or too thinly observed to trust.`
            : 'Prices moved, but none of the moves could be confirmed.'
        }${staleNote}`,
      };
    default:
      break;
  }

  // healthy, partial or stale: there is a ranking. Say what qualifies it.
  if (shownCount === 0) {
    const requested = market?.floor.requestedMinPrice;
    const hidden = market?.floor.hiddenByRequestedFloor ?? 0;
    return {
      ...base,
      kind: 'no_qualifying',
      tone: 'notice',
      title: requested ? `No movers over ${money(requested)}` : 'No movers to show',
      detail: `${
        hidden > 0 && requested
          ? `${plural(hidden, 'mover')} ${spanText} cost under ${money(requested)}.`
          : `Nothing qualified ${spanText}.`
      }${staleNote}`,
    };
  }
  if (status === 'stale') {
    const age = market?.freshness.ageDays;
    return {
      ...base,
      kind: 'stale',
      tone: 'notice',
      title: `Prices are ${age != null ? plural(age, 'day') : 'several days'} old`,
      detail: `The last complete price update is ${formatMarketDay(asOfDate, now)}. ${lateFeedSentence(
        market?.snapshots ?? [],
        now
      )} These are the moves up to that day.`,
    };
  }
  if (status === 'partial') {
    const sidelined = counts
      ? counts.excluded.source_carried_forward +
        counts.excluded.source_incomplete +
        counts.excluded.source_lagging +
        counts.excluded.source_no_baseline
      : 0;
    const late = (market?.snapshots ?? []).filter((s) => s.role === 'excluded').map((s) => s.label);
    return {
      ...base,
      kind: 'partial',
      tone: 'notice',
      title: 'Part of the market is not ranked',
      detail: `${counts ? `${sidelined.toLocaleString('en-US')} of ${plural(counts.universe, 'print')}` : 'Some prints'} priced on ${formatMarketDay(asOfDate, now)} only have prices from ${
        late.length ? late.join(' and ') : 'a late feed'
      }, which is late or repeating old prices.`,
    };
  }
  return { ...base, kind: 'healthy', tone: 'quiet', title: null, detail: null };
}
