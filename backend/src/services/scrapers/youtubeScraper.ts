import { logger } from '../../utils/logger';
import { ScrapedSignal, ScraperDeps, SignalScraper, timedFetch } from './types';

const MAX_VIDEO_AGE_DAYS = 7;
const UNIT_MS: Record<string, number> = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
  year: 365 * 86_400_000,
};

/**
 * Reads YouTube's relative age ("3 days ago", "Streamed 5 hours ago") as an
 * approximate publication time. Returns `null` when the text has no age.
 */
export function parseRelativeAge(text: string | undefined, now: number): number | null {
  const match = /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(text ?? '');
  if (!match) return null;
  return now - Number(match[1]) * UNIT_MS[match[2].toLowerCase()];
}

interface VideoRenderer {
  videoId?: string;
  title?: { runs?: Array<{ text?: string }> };
  viewCountText?: { simpleText?: string };
  publishedTimeText?: { simpleText?: string };
  ownerText?: { runs?: Array<{ text?: string }> };
}

/** Turns a YouTube search results page into signals. Pure: the caller supplies the clock. */
export function parseYoutubeResults(html: string, now: number): ScrapedSignal[] {
  const dataMatch = html.match(/var ytInitialData = ({.*?});<\/script>/s);
  if (!dataMatch) return [];

  let contents: Array<{ videoRenderer?: VideoRenderer }>;
  try {
    const data = JSON.parse(dataMatch[1]);
    contents =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
        ?.contents?.[0]?.itemSectionRenderer?.contents || [];
  } catch (err) {
    logger.warn('YouTube HTML parsing failed:', err);
    return [];
  }

  const signals: ScrapedSignal[] = [];
  for (const item of contents.slice(0, 10)) {
    const video = item.videoRenderer;
    const title = video?.title?.runs?.[0]?.text || '';
    if (!video?.videoId || !title) continue;

    // A video with no readable age cannot be called recent, so it is skipped.
    const publishedMs = parseRelativeAge(video.publishedTimeText?.simpleText, now);
    if (publishedMs === null || now - publishedMs > MAX_VIDEO_AGE_DAYS * UNIT_MS.day) continue;

    const views = Number(video.viewCountText?.simpleText?.replace(/[^0-9]/g, '') || NaN);
    const hasPriceKeyword = /\b(price|invest|value|worth|expensive|rare)\b/i.test(title);
    const hasSetKeyword = /\b(set|release|new|opening|pull|chase)\b/i.test(title);
    const relevance = Math.min(
      1,
      0.2 + (hasPriceKeyword ? 0.3 : 0) + (hasSetKeyword ? 0.2 : 0) + (views > 10000 ? 0.1 : 0)
    );
    if (!hasPriceKeyword && !hasSetKeyword) continue;

    let sentiment = 0;
    if (/\b(amazing|incredible|best|insane|crazy)\b/i.test(title)) sentiment += 0.3;
    if (/\b(bad|worst|terrible|scam|avoid)\b/i.test(title)) sentiment -= 0.3;
    if (/\b(invest|buy|hold|moon)\b/i.test(title)) sentiment += 0.2;
    if (/\b(crash|drop|fall|lose|sell)\b/i.test(title)) sentiment -= 0.2;

    signals.push({
      sourceUrl: `https://youtube.com/watch?v=${video.videoId}`,
      sourceType: 'youtube',
      title: title.slice(0, 200),
      summary: Number.isFinite(views)
        ? `YouTube video with ${views.toLocaleString('en-US')} views.`
        : 'YouTube video.',
      sentiment: Math.max(-1, Math.min(1, sentiment)),
      relevance,
      riskType: hasPriceKeyword ? 'character_hype' : 'announcement',
      expiresAt: new Date(now + 3 * UNIT_MS.day).toISOString(),
      publishedAt: new Date(publishedMs).toISOString(),
      publishedPrecision: 'approximate',
      author: video.ownerText?.runs?.[0]?.text ?? null,
    });
  }
  return signals;
}

/**
 * Scrapes YouTube search results for card hype/review signals.
 * Uses YouTube's public search without API key by scraping the search results page.
 */
export class YoutubeScraper implements SignalScraper {
  name = 'youtube';

  constructor(private readonly deps: ScraperDeps = {}) {}

  private searchQueries(now: number): string[] {
    return [
      `pokemon card opening ${new Date(now).getUTCFullYear()}`,
      'pokemon TCG new set review',
      'pokemon card pull rates',
      'pokemon card price prediction',
      'one piece card game new set review',
    ];
  }

  async scrape(): Promise<ScrapedSignal[]> {
    const now = (this.deps.now ?? Date.now)();
    const signals: ScrapedSignal[] = [];

    for (const query of this.searchQueries(now)) {
      try {
        signals.push(...(await this.searchYouTube(query, now)));
        // Rate limit between searches
        await new Promise((r) => setTimeout(r, 2000));
      } catch (err) {
        logger.warn(`YouTube scraper failed for query "${query}":`, err);
      }
    }

    logger.info(`YouTube scraper found ${signals.length} signals`);
    return signals;
  }

  private async searchYouTube(query: string, now: number): Promise<ScrapedSignal[]> {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const response = await timedFetch(this.deps, url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!response.ok) {
      logger.warn(`YouTube search returned ${response.status}`);
      return [];
    }
    return parseYoutubeResults(await response.text(), now);
  }
}
