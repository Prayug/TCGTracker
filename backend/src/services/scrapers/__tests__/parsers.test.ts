/**
 * The scrapers' pure parsers, on hand-written pages shaped like the real ones.
 * A source date is kept only when the source gives one; the time of the scrape
 * never stands in for it. Posts, videos and articles are invented.
 */
import { parsePkmnPricesPage } from '../pkmnPricesNewsScraper';
import { parseRedditListing } from '../redditSentimentScraper';
import { parseRelativeAge, parseYoutubeResults } from '../youtubeScraper';

const NOW = Date.parse('2026-03-10T12:00:00Z');
const HOUR = 60 * 60 * 1000;

describe('Reddit listings', () => {
  it('keeps recent posts with their own timestamp and drops old or future-dated ones', () => {
    const post = (title: string, hoursAgo: number, extra: Record<string, unknown> = {}) => ({
      data: {
        title,
        permalink: `/r/pokemontcg/comments/${title.length}/x/`,
        created_utc: (NOW - hoursAgo * HOUR) / 1000,
        upvote_ratio: 0.9,
        num_comments: 10,
        author: 'collector_one',
        ...extra,
      },
    });
    const signals = parseRedditListing(
      {
        data: {
          children: [
            post('Pulled the Umbreon VMAX alt art today', 3),
            post('Old thread from last week', 72),
            post('Clock skew post', -5),
            post('Deleted account post', 1, { author: '[deleted]', selftext: '' }),
            { data: { title: 'No timestamp', permalink: '/r/x/comments/y/' } },
          ],
        },
      },
      NOW
    );
    expect(signals.map((s) => s.title)).toEqual([
      'Pulled the Umbreon VMAX alt art today',
      'Deleted account post',
    ]);
    expect(signals[0]).toMatchObject({
      sourceUrl: 'https://reddit.com/r/pokemontcg/comments/37/x/',
      sourceType: 'social',
      publishedAt: new Date(NOW - 3 * HOUR).toISOString(),
      publishedPrecision: 'exact',
      author: 'collector_one',
    });
    expect(signals[1].author).toBeNull();
    expect(signals[1].summary).toBe('Deleted account post');
  });
});

describe('YouTube results', () => {
  it('reads "N units ago" as an approximate date and skips videos with no readable age', () => {
    expect(parseRelativeAge('Streamed 5 hours ago', NOW)).toBe(NOW - 5 * HOUR);
    expect(parseRelativeAge('Premieres tomorrow', NOW)).toBeNull();

    const video = (videoId: string, title: string, age?: string) => ({
      videoRenderer: {
        videoId,
        title: { runs: [{ text: title }] },
        viewCountText: { simpleText: '12,345 views' },
        ...(age ? { publishedTimeText: { simpleText: age } } : {}),
        ownerText: { runs: [{ text: 'Card Channel' }] },
      },
    });
    const data = {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      video('a1', 'Is Umbreon VMAX worth the price now?', '2 days ago'),
                      video('b2', 'Umbreon VMAX price check', undefined),
                      video('c3', 'Opening the new set', '1 year ago'),
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };
    const html = `<script>var ytInitialData = ${JSON.stringify(data)};</script>`;
    const signals = parseYoutubeResults(html, NOW);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      sourceUrl: 'https://youtube.com/watch?v=a1',
      publishedAt: new Date(NOW - 2 * 24 * HOUR).toISOString(),
      publishedPrecision: 'approximate',
      author: 'Card Channel',
      summary: 'YouTube video with 12,345 views.',
    });
    expect(parseYoutubeResults('<html>no data</html>', NOW)).toEqual([]);
  });
});

describe('news pages', () => {
  it('takes the date an article states about itself, and none when it states none', () => {
    const html = `
      <article><h2>Evolving Skies reprint confirmed for spring</h2>
        <time datetime="2026-03-08">March 8</time>
        <a href="https://www.pkmnprices.com/news/reprint">read</a>
        <p>Retailers expect more booster boxes.</p></article>
      <article><h3>Charizard ex prices are trending up this week</h3>
        <time datetime="2026-03-09T15:30:00Z">yesterday</time>
        <p>Demand is strong.</p></article>
      <article><h2>Undated weekly roundup of the market</h2><p>Notes.</p></article>`;
    const signals = parsePkmnPricesPage(html, NOW);
    expect(
      signals.map((s) => [s.title, s.publishedAt, s.publishedPrecision ?? null, s.riskType])
    ).toEqual([
      ['Evolving Skies reprint confirmed for spring', '2026-03-08T00:00:00.000Z', 'day', 'reprint'],
      [
        'Charizard ex prices are trending up this week',
        '2026-03-09T15:30:00.000Z',
        'exact',
        'announcement',
      ],
      ['Undated weekly roundup of the market', null, null, 'announcement'],
    ]);
    expect(signals[0].sourceUrl).toBe('https://www.pkmnprices.com/news/reprint');
  });
});
