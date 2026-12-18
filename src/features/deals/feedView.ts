/**
 * What the Deals page says about the feed, as one state with plain words.
 *
 * The server names the crawl's state; this adds the three the server cannot
 * know (still loading, cannot reach the server, offline) and turns each into a
 * title and a detail line. Pure: the clock is passed in.
 */
import type {
  DealEmptyReason,
  DealFeedState,
  DealFeedTab,
  DealsMeta,
  FeedCounts,
  RejectReason,
} from './types';
import { REJECT_REASON_LABELS } from './types';

/** How the page is doing at reaching TCGTracker, apart from what eBay is doing. */
export type ConnectionState = 'connecting' | 'online' | 'reconnecting' | 'offline';

/**
 * `reconnecting`: TCGTracker could not be reached (no answer, or a gateway
 * answering for it). `server_error`: TCGTracker answered, but with an error.
 */
export type FeedViewState =
  | 'connecting'
  | 'reconnecting'
  | 'server_error'
  | 'offline'
  | DealFeedState;

/** Statuses a proxy or tunnel returns when it cannot reach TCGTracker at all. */
const UNREACHABLE_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 530]);

export interface FeedView {
  state: FeedViewState;
  tone: 'neutral' | 'warn';
  title: string;
  detail: string | null;
  /** A crawl is running: show its progress. */
  scanning: boolean;
  /** Epoch ms the deals on screen were read, when they are not from right now. */
  showingAsOf: number | null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** "3 min ago", "2 hours ago". Ages under a minute are "just now". */
export function formatAge(ms: number): string {
  const age = Math.max(0, ms);
  if (age < MINUTE) return 'just now';
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < 48 * HOUR) {
    const hours = Math.floor(age / HOUR);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  return `${Math.floor(age / (24 * HOUR))} days ago`;
}

/** "in 20s", "in 42 min", "in about 3 hours". */
export function formatWait(ms: number): string {
  const wait = Math.max(0, ms);
  if (wait < 1_000) return 'now';
  if (wait < MINUTE) return `in ${Math.ceil(wait / 1_000)}s`;
  if (wait < HOUR) return `in ${Math.ceil(wait / MINUTE)} min`;
  const hours = Math.ceil(wait / HOUR);
  return hours === 1 ? 'in about 1 hour' : `in about ${hours} hours`;
}

export function formatClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** Results saved by a build that did not name the state yet. */
function legacyState(meta: DealsMeta): DealFeedState {
  if (!meta.ebayConfigured) return 'not_configured';
  if (meta.error === 'rate_limited') return 'upstream_quota';
  if (meta.scanning) return 'first_scan';
  if (meta.error === 'unavailable') return 'upstream_unavailable';
  return 'fresh';
}

export interface FeedViewInput {
  meta: DealsMeta | null;
  connection: ConnectionState;
  /** When the result on screen was received from the server. */
  receivedAt: number | null;
  /** The result on screen was restored from this device, not just fetched. */
  fromDevice: boolean;
  /** When the page will next try the server, if it is waiting to. */
  nextAttemptAt: number | null;
  /** HTTP status of the last failed request; null when it got no answer. */
  lastErrorStatus?: number | null;
  now: number;
}

export function deriveFeedView(input: FeedViewInput): FeedView {
  const { meta, connection, receivedAt, now } = input;
  const shownAge = receivedAt != null ? formatAge(now - receivedAt) : null;
  const kept = meta && shownAge ? ` Showing deals from ${shownAge}.` : '';
  const status = input.lastErrorStatus ?? null;

  if (connection === 'offline') {
    return {
      state: 'offline',
      tone: 'warn',
      title: 'You are offline',
      detail: `Deals refresh when your connection is back.${kept}`,
      scanning: false,
      showingAsOf: meta ? receivedAt : null,
    };
  }
  if (connection === 'reconnecting') {
    const retry =
      input.nextAttemptAt != null && input.nextAttemptAt > now
        ? `Trying again ${formatWait(input.nextAttemptAt - now)}.`
        : 'Trying again now.';
    const answered = status != null && !UNREACHABLE_STATUSES.has(status);
    return {
      state: answered ? 'server_error' : 'reconnecting',
      tone: 'warn',
      title: !answered
        ? 'Cannot reach TCGTracker'
        : status === 429
          ? 'TCGTracker asked us to wait'
          : 'TCGTracker could not load deals',
      detail: `${retry}${kept}`,
      scanning: false,
      showingAsOf: meta ? receivedAt : null,
    };
  }
  if (!meta || connection === 'connecting') {
    // Deals on screen before the server answers are from earlier (this device's
    // copy, or the answer before the connection dropped): never a live scan.
    return {
      state: 'connecting',
      tone: 'neutral',
      title: 'Loading deals',
      detail:
        meta && shownAge
          ? `Showing deals ${input.fromDevice ? 'saved on this device ' : ''}from ${shownAge}.`
          : null,
      scanning: false,
      showingAsOf: meta ? receivedAt : null,
    };
  }

  const state = meta.state ?? legacyState(meta);
  const snapshotAt = meta.snapshot ? Date.parse(meta.snapshot.completedAt) : NaN;
  const lastScan = Number.isFinite(snapshotAt) ? formatAge(now - snapshotAt) : null;
  const carried = (meta.snapshot?.servedDeals ?? 0) > 0;
  const showingAsOf = input.fromDevice ? receivedAt : carried ? snapshotAt : null;
  const base = { state, scanning: meta.scanning, showingAsOf } as const;
  const scanned = meta.listingsScanned.toLocaleString();

  switch (state) {
    case 'not_configured':
      return {
        ...base,
        tone: 'warn',
        title: 'eBay is not connected',
        detail: 'This server has no eBay credentials, so no listings can be read.',
      };
    case 'first_scan':
      return {
        ...base,
        tone: 'neutral',
        title: 'Scanning eBay',
        detail: 'Deals appear below as the scan finds them.',
      };
    case 'revalidating':
      return {
        ...base,
        tone: 'neutral',
        title: 'Checking eBay for new listings',
        detail: lastScan
          ? `Showing the last scan, finished ${lastScan}, while this one runs.`
          : 'Showing the last scan while this one runs.',
      };
    case 'upstream_quota': {
      const retryAt = meta.stateDetail?.retryAt ? Date.parse(meta.stateDetail.retryAt) : NaN;
      const when = Number.isFinite(retryAt)
        ? `${formatClock(retryAt)} (${formatWait(retryAt - now)})`
        : 'shortly';
      const quota = meta.cooldownReason !== 'throttle';
      return {
        ...base,
        tone: 'warn',
        title: quota ? 'eBay search limit reached' : 'eBay asked us to slow down',
        detail: `${quota ? 'Scanning can resume at' : 'Continuing at'} ${when}. ${
          meta.listingsScanned > 0
            ? `Deals from the ${scanned} listings read so far stay below.`
            : lastScan
              ? `Deals from the last scan, finished ${lastScan}, stay below.`
              : 'No listings have been read yet.'
        }`,
      };
    }
    case 'upstream_unavailable':
      return {
        ...base,
        tone: 'warn',
        title: 'eBay is not responding',
        detail: `The scan stopped after several tries and will try again in about a minute.${
          lastScan ? ` Deals from the last scan, finished ${lastScan}, stay below.` : ''
        }`,
      };
    case 'stale_crawl': {
      const reason = meta.stateDetail?.staleReason;
      if (reason === 'stalled_crawl') {
        const stalled = meta.stateDetail?.stalledForMs ?? 0;
        return {
          ...base,
          tone: 'warn',
          title: 'The scan has stopped making progress',
          detail: `No update for ${Math.max(1, Math.round(stalled / MINUTE))} min. Deals found so far stay below.`,
        };
      }
      if (reason === 'crawl_incomplete') {
        return {
          ...base,
          tone: 'warn',
          title: 'The last scan did not finish',
          detail: `It read ${scanned} listings before it stopped. Refresh to continue.`,
        };
      }
      return {
        ...base,
        tone: 'warn',
        title: lastScan ? `Last scan finished ${lastScan}` : 'No finished scan yet',
        detail: 'Listings below may have sold or ended. Refresh to scan again.',
      };
    }
    default: {
      const depth =
        meta.crawl?.truncated && meta.crawl.maxPagesPerQuery
          ? ` Read the newest ${(meta.crawl.maxPagesPerQuery * 200).toLocaleString()} listings of each search; a full rescan reads deeper.`
          : '';
      return {
        ...base,
        tone: 'neutral',
        title: lastScan ? `Scan finished ${lastScan}` : 'Scan finished',
        detail: `${scanned} listings compared to market prices.${depth}`,
      };
    }
  }
}

export type EmptyAction = 'show_smaller_discounts' | 'reset_filters' | 'refresh' | 'open_review';

export interface EmptyView {
  /** A stable name for the case, for tests and screenshots. */
  kind:
    | 'no_data'
    | 'not_configured'
    | 'card_not_found'
    | 'waiting_for_scan'
    | 'filters_hide_all'
    | 'below_deal_bar'
    | 'tab_empty'
    | DealEmptyReason;
  title: string;
  message: string;
  action: EmptyAction | null;
}

/** "3 proxies or custom cards, 2 lots or multi-card listings". Largest first. */
export function describeRejections(counts: FeedCounts | undefined, limit = 4): string {
  if (!counts) return '';
  const parts = (Object.entries(counts.rejected) as Array<[RejectReason, number]>)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([reason, n]) => `${n.toLocaleString()} ${REJECT_REASON_LABELS[reason][n === 1 ? 0 : 1]}`);
  return parts.join(', ');
}

export interface EmptyViewInput {
  meta: DealsMeta | null;
  tab: DealFeedTab;
  cardId?: string;
  /** Deals the server sent for the whole feed, before this page's filters and tab. */
  serverDeals: number;
  /** Deals left for this tab before this page's filters. */
  tabDeals: number;
  /** Names of the filters the reader changed from their defaults. Empty: no active filters. */
  changedFilters: string[];
  /** The deal bar the page applies when no filter is changed. */
  defaultBar: { minDiscount: number; minSavings: number };
}

const NO_FILTERS = 'No filters are active.';

export function deriveEmptyView(input: EmptyViewInput): EmptyView {
  const { meta, tab, changedFilters } = input;
  if (!meta) {
    return { kind: 'no_data', title: 'No deals to show yet', message: '', action: null };
  }
  if (!meta.ebayConfigured) {
    // The status line above already says eBay is not connected; say what still works.
    return {
      kind: 'not_configured',
      title: 'No listings to compare on this server',
      message:
        'Listings you saved stay in Saved, and the match precision report below still runs. New deals appear once this server can read eBay.',
      action: null,
    };
  }
  if (meta.candidateStrategy === 'card_not_found') {
    return {
      kind: 'card_not_found',
      title: 'This card is not in the current game',
      message: 'Switch games or pick the card from Browse. A card watch only searches one game.',
      action: null,
    };
  }
  const counts = meta.counts;
  const scanned = (counts?.scanned ?? meta.listingsScanned).toLocaleString();

  if (tab === 'review') {
    return {
      kind: 'tab_empty',
      title: 'Nothing to review',
      message:
        'Matches made on an assumption (set not named, more than one print fits, signed copies) wait here until you confirm or reject them.',
      action: null,
    };
  }

  // Deals exist on the server side of this page's filters.
  if (input.tabDeals > 0) {
    if (changedFilters.length > 0) {
      return {
        kind: 'filters_hide_all',
        title: `Your filters hide ${input.tabDeals === 1 ? 'the 1 listing' : `all ${input.tabDeals.toLocaleString()} listings`} under market`,
        message: `Changed: ${changedFilters.join(', ')}.`,
        action: 'reset_filters',
      };
    }
    return {
      kind: 'below_deal_bar',
      title: 'Nothing clears the deal bar right now',
      message: `${input.tabDeals.toLocaleString()} matched ${
        input.tabDeals === 1 ? 'listing is' : 'listings are'
      } priced under market, but by less than ${input.defaultBar.minDiscount}% or $${
        input.defaultBar.minSavings
      }. ${NO_FILTERS}`,
      action: 'show_smaller_discounts',
    };
  }
  if (input.serverDeals > 0 && tab !== 'best') {
    const what = tab === 'graded' ? 'graded' : tab === 'raw' ? 'raw' : 'auction';
    return {
      kind: 'tab_empty',
      title: `No ${what} listings under market right now`,
      message:
        tab === 'graded'
          ? 'A slab is only compared with a price for the same company and grade. A PSA 9 is never priced as a PSA 10.'
          : tab === 'auctions'
            ? 'A current bid is not a purchase price. Auctions show a bid ceiling, and count as deals only in their last two hours.'
            : 'Every current deal is a graded card.',
      action: null,
    };
  }

  const reason =
    meta.emptyReason ?? (meta.listingsScanned > 0 ? 'zero_matches' : 'not_scanned_yet');
  switch (reason) {
    case 'not_scanned_yet':
      return meta.scanning
        ? {
            kind: 'waiting_for_scan',
            title: 'Deals appear here as the scan finds them',
            message: '',
            action: null,
          }
        : {
            kind: 'not_scanned_yet',
            title: 'No listings have been read yet',
            message: 'The scan has not been able to read eBay. The status above says why.',
            action: null,
          };
    case 'all_expired':
      return {
        kind: 'all_expired',
        title: 'The deals found earlier have ended',
        message: `${(counts?.expired ?? 0).toLocaleString()} ${
          counts?.expired === 1 ? 'listing has' : 'listings have'
        } ended since the last scan. Refresh to look for new ones.`,
        action: 'refresh',
      };
    case 'all_dismissed':
      return {
        kind: 'all_dismissed',
        title: 'You have dismissed every current deal',
        message: 'New deals show up here after the next scan.',
        action: 'refresh',
      };
    case 'all_rejected': {
      const why = describeRejections(counts);
      const review = counts?.poolReview ?? 0;
      return {
        kind: 'all_rejected',
        title: 'Every match was ruled out',
        message: `Read ${scanned} listings.${why ? ` Ruled out: ${why}.` : ''}${
          review > 0
            ? ` ${review.toLocaleString()} ${review === 1 ? 'match is' : 'matches are'} waiting in Review.`
            : ''
        } ${NO_FILTERS}`,
        action: review > 0 ? 'open_review' : null,
      };
    }
    case 'none_under_market':
      return {
        kind: 'none_under_market',
        title: 'Nothing is listed under market right now',
        message: `Read ${scanned} listings. ${(counts?.poolDeals ?? 0).toLocaleString()} matched a tracked card, each priced at or above its market price. ${NO_FILTERS}`,
        action: null,
      };
    case 'filters_hide_all':
      return {
        kind: 'filters_hide_all',
        title: 'Your filters hide every deal',
        message:
          changedFilters.length > 0
            ? `Changed: ${changedFilters.join(', ')}.`
            : 'Reset them to see deals.',
        action: 'reset_filters',
      };
    default:
      return {
        kind: 'zero_matches',
        title: 'No tracked cards among the listings read',
        message: `Read ${scanned} listings; none matched a card TCGTracker has a price for. ${NO_FILTERS}`,
        action: null,
      };
  }
}
