import { logger } from '../../utils/logger';
import { ScrapedSignal, ScraperDeps, SignalScraper, timedFetch } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** The publication date an article block states about itself, if any. */
function publishedDate(html: string): Pick<ScrapedSignal, 'publishedAt' | 'publishedPrecision'> {
  const stamp = /<time[^>]*\bdatetime="([^"]+)"/i.exec(html)?.[1];
  const parsed = stamp ? Date.parse(stamp) : NaN;
  if (!stamp || !Number.isFinite(parsed)) return { publishedAt: null };
  return {
    publishedAt: new Date(parsed).toISOString(),
    publishedPrecision: /T\d{2}:\d{2}/.test(stamp) ? 'exact' : 'day',
  };
}

function parseArticle(html: string, now: number): ScrapedSignal | null {
  const titleMatch = html.match(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/i);
  const title = titleMatch ? stripHtml(titleMatch[1]) : null;
  if (!title || title.length < 10) return null;

  const linkMatch = html.match(/href="(https?:\/\/[^"]*pkmnprices[^"]*)"/i);
  const url = linkMatch?.[1] || 'https://www.pkmnprices.com/';

  const descMatch = html.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
  const summary = descMatch ? stripHtml(descMatch[1]).slice(0, 300) : title;

  const combined = `${title} ${summary}`.toLowerCase();
  let sentiment = 0;
  if (/\b(bullish|up|gain|rise|increase|strong)\b/i.test(combined)) sentiment += 0.3;
  if (/\b(bearish|down|drop|fall|decrease|weak)\b/i.test(combined)) sentiment -= 0.3;
  if (/\b(hot|popular|trending|demand)\b/i.test(combined)) sentiment += 0.2;
  if (/\b(reprint|overprinted|common)\b/i.test(combined)) sentiment -= 0.2;

  let riskType = 'announcement';
  if (/\bprice\b/.test(combined) && /\b(drop|crash)\b/.test(combined)) riskType = 'manipulation';
  else if (/\b(tournament|meta)\b/.test(combined)) riskType = 'tournament_meta';
  else if (/\breprint/.test(combined)) riskType = 'reprint';
  else if (/\b(release|set)\b/.test(combined)) riskType = 'set_release';

  return {
    sourceUrl: url,
    sourceType: 'news',
    title: title.slice(0, 200),
    summary,
    sentiment: Math.max(-1, Math.min(1, sentiment)),
    relevance: 0.6,
    riskType,
    expiresAt: new Date(now + 7 * DAY_MS).toISOString(),
    ...publishedDate(html),
  };
}

/** Turns the pkmnprices.com front page into signals. Pure: the caller supplies the clock. */
export function parsePkmnPricesPage(html: string, now: number): ScrapedSignal[] {
  const signals: ScrapedSignal[] = [];
  const articles = html.match(/<article[^>]*>[\s\S]*?<\/article>/gi) || [];
  for (const article of articles.slice(0, 15)) {
    const signal = parseArticle(article, now);
    if (signal) signals.push(signal);
  }
  const newsItems =
    html.match(/<div[^>]*class="[^"]*(?:news|article|post|entry)[^"]*"[^>]*>[\s\S]*?<\/div>/gi) ||
    [];
  for (const item of newsItems.slice(0, 10)) {
    const signal = parseArticle(item, now);
    if (signal) signals.push(signal);
  }
  return signals;
}

/**
 * Scrapes news/articles from pkmnprices.com for card-related signals.
 * Uses the site's HTML structure to extract article data.
 */
export class PkmnPricesNewsScraper implements SignalScraper {
  name = 'pkmnprices';

  constructor(private readonly deps: ScraperDeps = {}) {}

  async scrape(): Promise<ScrapedSignal[]> {
    try {
      const response = await timedFetch(this.deps, 'https://www.pkmnprices.com/', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      if (!response.ok) {
        logger.warn(`pkmnprices.com returned ${response.status}`);
        return [];
      }
      const signals = parsePkmnPricesPage(await response.text(), (this.deps.now ?? Date.now)());
      logger.info(`pkmnprices scraper found ${signals.length} signals`);
      return signals;
    } catch (err) {
      logger.error('pkmnprices scraper failed:', err);
      return [];
    }
  }
}
