/**
 * Outside signals: one story however many outlets carry it, copies and bot-like
 * repetition add sources but not voices, source dates and disagreement are
 * kept, and an item is tied to a card only when the text names that print.
 * Outlets, accounts and headlines are invented.
 */
import sqlite3 from 'sqlite3';

let db: sqlite3.Database;
jest.mock('../../../db/database', () => ({ getDb: () => db }));

import { aiMigrations } from '../../../db/migrationModules/ai';
import { CatalogCard, EntityCatalog, linkSignal } from '../entityLinker';
import { storeSignalStories } from '../scraperRunner';
import { canonicalizeUrl, clusterSignals, LinkedSignal, sameStory } from '../signalHygiene';
import type { ScrapedSignal } from '../types';

const NOW = Date.parse('2026-03-03T12:00:00Z');

function signal(overrides: Partial<LinkedSignal>): LinkedSignal {
  return {
    sourceUrl: 'https://outlet.example/story',
    sourceType: 'news',
    title: 'Evolving Skies alternate arts get a reprint wave this spring',
    summary: 'The reprint covers the alternate art cards of the set.',
    sentiment: -0.5,
    relevance: 0.8,
    entityType: 'set',
    entityKey: 'set:evolving skies',
    setName: 'Evolving Skies',
    ...overrides,
  };
}

describe('canonical links', () => {
  it('drops tracking, fragments, www and trailing slashes so one page has one key', () => {
    const a = canonicalizeUrl('https://www.CardNews.example/story/reprint/?utm_source=x&id=7#top');
    const b = canonicalizeUrl('http://cardnews.example/story/reprint?id=7&fbclid=abc');
    expect(a).toEqual({
      url: 'https://cardnews.example/story/reprint?id=7',
      key: b?.key,
      outlet: 'cardnews.example',
    });
  });

  it('folds the shapes of YouTube and Reddit links', () => {
    const yt = [
      'https://youtu.be/abc123?t=30',
      'https://m.youtube.com/watch?v=abc123&feature=share',
    ];
    expect(new Set(yt.map((url) => canonicalizeUrl(url)?.key)).size).toBe(1);
    const reddit = [
      'https://old.reddit.com/r/PokemonTCG/comments/1abcde/some_title/?share_id=9',
      'https://www.reddit.com/r/pokemontcg/comments/1abcde/',
    ];
    expect(new Set(reddit.map((url) => canonicalizeUrl(url)?.key)).size).toBe(1);
  });

  it('refuses links that carry credentials or are not public web pages', () => {
    for (const url of [
      'https://x.example/a?token=abc',
      'https://user:pw@x.example/',
      'javascript:alert(1)',
      'http://127.0.0.1/admin',
      'https://localhost/x',
      'not a url',
    ]) {
      expect({ url, canonical: canonicalizeUrl(url) }).toEqual({ url, canonical: null });
    }
    expect(canonicalizeUrl('https://news.bbc.co.uk/a')?.outlet).toBe('bbc.co.uk');
  });
});

describe('stories, copies and voices', () => {
  it('a syndicated wire story is one story with every outlet as a source, dated by its earliest source', () => {
    const [story, ...rest] = clusterSignals([
      signal({
        sourceUrl: 'https://a-news.example/x?utm_source=feed',
        title: 'Evolving Skies alternate arts get a reprint wave this spring | A News',
        publishedAt: '2026-03-02T10:00:00Z',
      }),
      signal({
        sourceUrl: 'https://b-news.example/y',
        title: 'Evolving Skies alternate arts get a reprint wave this spring - B News',
        publishedAt: '2026-03-02T12:00:00Z',
      }),
      signal({
        sourceUrl: 'https://c-news.example/z',
        publishedAt: '2026-03-01T09:00:00Z',
        publishedPrecision: 'day',
      }),
      // The same page scraped again.
      signal({ sourceUrl: 'https://a-news.example/x', publishedAt: '2026-03-02T10:00:00Z' }),
    ]);
    expect(rest).toEqual([]);
    expect(story.sources.map((source) => source.outlet)).toEqual([
      'c-news.example',
      'a-news.example',
      'b-news.example',
    ]);
    expect(story.independentSources).toBe(1);
    expect(story.sources.filter((source) => source.isCopy)).toHaveLength(2);
    expect(story.publishedAt).toBe('2026-03-01T09:00:00Z');
    expect(story.publishedPrecision).toBe('day');
    expect(story.sentiment).toBe(-50);
    expect(story.repetition).toBe(false);
  });

  it('separate write-ups of the same news are separate voices, and their disagreement is kept', () => {
    const [story] = clusterSignals([
      signal({
        sourceUrl: 'https://a-news.example/1',
        summary: 'Retailers expect more booster boxes on shelves by April.',
        sentiment: 0.6,
      }),
      signal({
        sourceUrl: 'https://b-news.example/2',
        title: 'Evolving Skies alternate arts get a reprint wave this spring | B News',
        summary: 'Collectors worry that prices of the chase cards will soften.',
        sentiment: -0.5,
      }),
    ]);
    expect(story.independentSources).toBe(2);
    expect(story.positiveSources).toBe(1);
    expect(story.negativeSources).toBe(1);
    expect(story.sentiment).toBe(5);
  });

  it('copied social chatter from many accounts is one voice and is flagged as repetition', () => {
    const text = "Umbreon VMAX alt art is about to explode, buy now before it's gone";
    const [story] = clusterSignals(
      ['u_one', 'u_two', 'u_three', 'u_four'].map((author, i) =>
        signal({
          sourceType: 'social',
          sourceUrl: `https://reddit.com/r/pkmntcg/comments/p${i}/`,
          title: text,
          summary: '',
          sentiment: 0.9,
          author,
          entityType: 'character',
          entityKey: 'character:umbreon',
        })
      )
    );
    expect(story.sources).toHaveLength(4);
    expect(story.independentSources).toBe(1);
    expect(story.repetition).toBe(true);
    // Accounts are kept only as hashes.
    for (const source of story.sources) expect(source.authorKey).not.toMatch(/u_/);
  });

  it('one account posting the same thing again and again is not a crowd', () => {
    const [story] = clusterSignals(
      [1, 2, 3].map((i) =>
        signal({
          sourceType: 'social',
          sourceUrl: `https://reddit.com/r/pkmntcg/comments/q${i}/`,
          title: 'Moonbreon is the best buy in the hobby right now',
          summary: `post ${i}`,
          author: 'same_account',
          entityType: 'character',
          entityKey: 'character:umbreon',
        })
      )
    );
    expect(story.independentSources).toBe(1);
    expect(story.repetition).toBe(true);
  });

  it('the same headline about different entities is not one story', () => {
    const stories = clusterSignals([
      signal({ entityKey: 'set:evolving skies' }),
      signal({ entityKey: 'set:fusion strike', setName: 'Fusion Strike' }),
    ]);
    expect(stories).toHaveLength(2);
    expect(
      sameStory(
        'Reprint confirmed for the Evolving Skies alternate arts | CardNews',
        'Reprint confirmed for the Evolving Skies alternate arts'
      )
    ).toBe(true);
    expect(sameStory('Reprint confirmed', 'Reprint denied by the company')).toBe(false);
  });
});

describe('tying items to entities', () => {
  const CARDS: CatalogCard[] = [
    { cardId: 'sv3pt5-6', cardName: 'Charizard ex', setName: '151', cardNumber: '006' },
    { cardId: 'sv3pt5-151', cardName: 'Mew ex', setName: '151', cardNumber: '151' },
    { cardId: 'swsh7-215', cardName: 'Umbreon VMAX', setName: 'Evolving Skies', cardNumber: '215' },
    { cardId: 'swsh7-95', cardName: 'Umbreon VMAX', setName: 'Evolving Skies', cardNumber: '95' },
  ];
  const catalog: EntityCatalog = {
    sets: ['151', 'Evolving Skies', 'Base'],
    findCards: async (name, setName) =>
      CARDS.filter(
        (card) =>
          card.cardName.toLowerCase() === name.toLowerCase() &&
          (setName === null || card.setName.toLowerCase() === setName.toLowerCase())
      ),
  };
  const raw = (title: string, extra: Partial<ScrapedSignal> = {}): ScrapedSignal => ({
    sourceUrl: 'https://outlet.example/a',
    sourceType: 'news',
    title,
    summary: '',
    sentiment: 0,
    relevance: 0.5,
    ...extra,
  });
  const keyOf = async (title: string, extra?: Partial<ScrapedSignal>) =>
    (await linkSignal(raw(title, extra), catalog)).entityKey;

  it('names a card only when the text pins one print down', async () => {
    expect(await keyOf('Umbreon VMAX 215/203 sells for a record')).toBe('card:swsh7-215');
    expect(await keyOf('Umbreon VMAX from Evolving Skies keeps climbing')).toBe(
      'character:umbreon'
    );
    expect(await keyOf('Mew ex is everywhere this week')).toBe('character:mew');
  });

  it('a collector number that matches no print on file is not pinned to the one that is', async () => {
    // The only Charizard ex on file is number 006; 199/165 is another print.
    expect(await keyOf('Charizard ex 199/165 hits a new high')).toBe('character:charizard');
  });

  it('reads Mewtwo as Mewtwo, releases as sets, and leaves general news unpinned', async () => {
    expect(await keyOf('Mewtwo prices jump after the anime episode')).toBe('character:mewtwo');
    expect(
      await keyOf('Pikachu leads the art of the new set', {
        sourceType: 'set_release',
        setName: 'Evolving Skies',
      })
    ).toBe('set:evolving skies');
    expect(await keyOf('Card shop restocks are slow everywhere')).toBe('market');
  });
});

describe('storing stories', () => {
  const run = (sql: string): Promise<void> =>
    new Promise((resolve, reject) => db.run(sql, (err) => (err ? reject(err) : resolve())));
  const all = <T>(sql: string): Promise<T[]> =>
    new Promise((resolve, reject) =>
      db.all(sql, (err, rows) => (err ? reject(err) : resolve(rows as T[])))
    );

  beforeEach(async () => {
    db = new sqlite3.Database(':memory:');
    await run('PRAGMA foreign_keys = ON');
    for (const migration of aiMigrations) await migration.up(db);
  });
  afterEach(() => new Promise<void>((resolve) => db.close(() => resolve())));

  const wire = () =>
    clusterSignals([
      signal({ sourceUrl: 'https://a-news.example/x', publishedAt: '2026-03-02T10:00:00Z' }),
      signal({ sourceUrl: 'https://b-news.example/y', publishedAt: '2026-03-01T09:00:00Z' }),
    ]);

  it('scraping the same story again adds sightings, not rows or voices', async () => {
    expect(await storeSignalStories(db, wire(), NOW)).toEqual({
      newStories: 1,
      mergedStories: 0,
      failed: 0,
    });
    expect(await storeSignalStories(db, wire(), NOW + 3_600_000)).toEqual({
      newStories: 0,
      mergedStories: 1,
      failed: 0,
    });
    const rows = await all<Record<string, unknown>>(
      'SELECT source_count, independent_source_count, published_at, entity_key FROM external_market_signals'
    );
    expect(rows).toEqual([
      {
        source_count: 2,
        independent_source_count: 1,
        published_at: '2026-03-01T09:00:00Z',
        entity_key: 'set:evolving skies',
      },
    ]);
    const seen = await all<{ times_seen: number }>(
      'SELECT times_seen FROM external_signal_sources ORDER BY id'
    );
    expect(seen.map((row) => row.times_seen)).toEqual([2, 2]);
  });

  it('a new outlet with its own reporting joins the story as a new voice', async () => {
    await storeSignalStories(db, wire(), NOW);
    await storeSignalStories(
      db,
      clusterSignals([
        signal({
          sourceUrl: 'https://c-news.example/own-take',
          summary: 'Shop owners say preorders for the reprint sold out within a day.',
          sentiment: 0.4,
        }),
      ]),
      NOW
    );
    const [row] = await all<Record<string, number>>(
      'SELECT source_count, independent_source_count, positive_sources, negative_sources FROM external_market_signals'
    );
    expect(row).toEqual({
      source_count: 3,
      independent_source_count: 2,
      positive_sources: 1,
      negative_sources: 1,
    });
  });

  it('the AI migrations can run again on a database that already has them', async () => {
    await storeSignalStories(db, wire(), NOW);
    for (const migration of aiMigrations) await migration.up(db);
    const rows = await all<{ n: number }>('SELECT COUNT(*) AS n FROM external_market_signals');
    expect(rows).toEqual([{ n: 1 }]);
  });

  it('a story that cannot be written is counted as failed, not as stored', async () => {
    await run('DROP TABLE external_signal_sources');
    expect(await storeSignalStories(db, wire(), NOW)).toEqual({
      newStories: 0,
      mergedStories: 0,
      failed: 1,
    });
  });
});
