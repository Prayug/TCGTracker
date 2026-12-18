import { logger } from '../../utils/logger';
import { ScrapedSignal, ScraperDeps, SignalScraper, timedFetch } from './types';

interface RedditPost {
  title?: string;
  selftext?: string;
  permalink?: string;
  author?: string;
  upvote_ratio?: number;
  num_comments?: number;
  created_utc?: number;
}

interface RedditListing {
  data?: { children?: Array<{ data?: RedditPost }> };
}

const MAX_POST_AGE_HOURS = 48;
const HOUR_MS = 60 * 60 * 1000;

function riskTypeOf(text: string): string {
  if (/\b(ban|banned|errata)\b/.test(text)) return 'ban_list';
  if (/\b(tournament|regionals?|competitive)\b/.test(text)) return 'tournament_meta';
  if (/\b(reprint|reprinted|reprints)\b/.test(text)) return 'reprint';
  if (/\bprice\b/.test(text) && /\b(drop|dropped|crash|crashed)\b/.test(text))
    return 'manipulation';
  return 'character_hype';
}

/**
 * Turns one subreddit listing into signals. Pure: the caller supplies the
 * clock. Every recent post is returned; whether it is about a card, character
 * or set is decided later by the entity linker, not by loose keyword hits.
 */
export function parseRedditListing(listing: RedditListing, now: number): ScrapedSignal[] {
  const signals: ScrapedSignal[] = [];
  for (const child of listing.data?.children ?? []) {
    const post = child.data;
    if (!post?.title || !post.permalink || typeof post.created_utc !== 'number') continue;

    const publishedMs = post.created_utc * 1000;
    const ageHours = (now - publishedMs) / HOUR_MS;
    if (ageHours > MAX_POST_AGE_HOURS || ageHours < -1) continue;

    const text = `${post.title} ${post.selftext ?? ''}`.toLowerCase();
    // Approval is the only read we have on a post's reception; a missing ratio is neutral.
    const ratio = typeof post.upvote_ratio === 'number' ? post.upvote_ratio : 0.5;
    const engagement = Math.min(0.2, (post.num_comments ?? 0) / 500);
    const sentiment = Math.max(-1, Math.min(1, (ratio - 0.5) * 2 + engagement));

    signals.push({
      sourceUrl: `https://reddit.com${post.permalink}`,
      sourceType: 'social',
      title: post.title.slice(0, 200),
      summary: post.selftext?.slice(0, 300) || post.title.slice(0, 300),
      sentiment,
      relevance: 0.5,
      riskType: riskTypeOf(text),
      expiresAt: new Date(now + 2 * 24 * HOUR_MS).toISOString(),
      publishedAt: new Date(publishedMs).toISOString(),
      publishedPrecision: 'exact',
      author: post.author && post.author !== '[deleted]' ? post.author : null,
    });
  }
  return signals;
}

/**
 * Scrapes r/pokemontcg hot posts for card-related sentiment signals.
 * Uses Reddit's public JSON API (no auth required).
 */
export class RedditSentimentScraper implements SignalScraper {
  name = 'reddit';

  private readonly SUBREDDITS = ['pokemontcg', 'OnePieceTCG'];

  constructor(private readonly deps: ScraperDeps = {}) {}

  async scrape(): Promise<ScrapedSignal[]> {
    const signals: ScrapedSignal[] = [];
    for (const sub of this.SUBREDDITS) {
      try {
        signals.push(...(await this.fetchSubredditPosts(sub)));
      } catch (err) {
        logger.warn(`Reddit scraper failed for r/${sub}:`, err);
      }
    }
    logger.info(`Reddit scraper found ${signals.length} signals`);
    return signals;
  }

  private async fetchSubredditPosts(subreddit: string): Promise<ScrapedSignal[]> {
    const response = await timedFetch(
      this.deps,
      `https://www.reddit.com/r/${subreddit}/hot.json?limit=25`,
      { headers: { 'User-Agent': 'TCGTracker/1.0 (card price analysis bot)' } }
    );
    if (!response.ok) {
      logger.warn(`Reddit API returned ${response.status} for r/${subreddit}`);
      return [];
    }
    const listing = (await response.json()) as RedditListing;
    return parseRedditListing(listing, (this.deps.now ?? Date.now)());
  }
}
