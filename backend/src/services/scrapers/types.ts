export interface ScrapedSignal {
  cardId?: string;
  cardName?: string;
  setName?: string;
  sourceUrl: string;
  sourceType: 'news' | 'social' | 'youtube' | 'tournament' | 'set_release' | 'ban_list';
  title: string;
  summary: string;
  /** -1..1 */
  sentiment: number;
  /** 0..1 */
  relevance: number;
  riskType?: string;
  expiresAt?: string;
  /**
   * When the source says the item was published (ISO). Leave unset when the
   * source gave no date: the time we fetched it is not a publication date.
   */
  publishedAt?: string | null;
  /** `exact` timestamp, calendar `day`, or `approximate` ("3 days ago"). */
  publishedPrecision?: 'exact' | 'day' | 'approximate';
  /** Account or channel name. Hashed before it is stored. */
  author?: string | null;
}

export interface SignalScraper {
  name: string;
  scrape(): Promise<ScrapedSignal[]>;
}

export interface ScrapeResult {
  /** Stories after deduplication. */
  scraped: number;
  /** Stories written: new ones plus existing ones that gained a source. */
  stored: number;
  errors: string[];
  /** Raw items returned by the scrapers, before deduplication. */
  rawItems?: number;
  /** Stories that were new to the database. */
  newStories?: number;
  /** Stories merged into one already on file. */
  mergedStories?: number;
  /** Social items dropped because they named no card, character or set. */
  unlinked?: number;
}

/** Dependencies a scraper may be given so it can be tested without a network. */
export interface ScraperDeps {
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
}

export const SCRAPER_TIMEOUT_MS = 10_000;

/** `fetch` with a deadline, so one slow site cannot hold a scrape run open. */
export function timedFetch(
  deps: ScraperDeps,
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const fetchImpl = deps.fetchImpl ?? ((u: string, i?: RequestInit) => fetch(u, i));
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(SCRAPER_TIMEOUT_MS) });
}
