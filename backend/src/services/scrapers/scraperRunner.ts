import type { Database } from 'sqlite3';
import { getDb } from '../../db/database';
import { allDbRows, runDb } from '../../utils/dbAsync';
import { logger } from '../../utils/logger';
import { CatalogCard, EntityCatalog, linkSignal } from './entityLinker';
import { PkmnPricesNewsScraper } from './pkmnPricesNewsScraper';
import { PokemonTcgioSetScraper } from './pokemonTcgioSetScraper';
import { RedditSentimentScraper } from './redditSentimentScraper';
import { SetCalendarScraper } from './setCalendarScraper';
import {
  clusterSignals,
  contentWords,
  LEAN_THRESHOLD,
  LinkedSignal,
  sameStory,
  SignalStory,
  StorySource,
  stripOutletSuffix,
  wordOverlap,
} from './signalHygiene';
import { ScrapedSignal, ScrapeResult, SignalScraper } from './types';
import { YoutubeScraper } from './youtubeScraper';

/** Expired stories stay on file this long so past price moves can still be read against them. */
export const SIGNAL_RETENTION_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

export function loadEntityCatalog(db: Database): Promise<EntityCatalog> {
  return allDbRows<{ setName: string }>(
    db,
    `SELECT DISTINCT setName FROM catalog_cards WHERE setName IS NOT NULL AND TRIM(setName) <> ''`
  ).then((rows) => ({
    sets: rows.map((row) => row.setName),
    findCards: (name: string, setName: string | null) =>
      allDbRows<CatalogCard>(
        db,
        `SELECT cardId, cardName, setName, cardNumber FROM catalog_cards
         WHERE cardName = ? COLLATE NOCASE
           AND (? IS NULL OR setName = ? COLLATE NOCASE)
         LIMIT 25`,
        [name, setName, setName]
      ),
  }));
}

interface StoredStoryRow {
  id: number;
  title: string | null;
  summary: string | null;
  story_key: string | null;
  source_type: string | null;
  expires_at: string | null;
  published_at: string | null;
  published_precision: string | null;
  relevance_score: number | null;
  repetition_flag: number | null;
}

interface StoredSourceRow {
  outlet: string;
  author_key: string | null;
  source_type: string;
  sentiment_score: number;
  is_copy: number;
}

const voiceOf = (source: {
  sourceType: string;
  authorKey: string | null;
  outlet: string;
  urlKey?: string;
}) =>
  source.sourceType === 'social'
    ? (source.authorKey ?? source.urlKey ?? source.outlet)
    : (source.authorKey ?? source.outlet);

async function upsertSource(
  db: Database,
  signalId: number,
  source: StorySource,
  nowIso: string
): Promise<void> {
  await runDb(
    db,
    `INSERT INTO external_signal_sources
       (signal_id, url, url_key, source_type, outlet, author_key, published_at, published_precision,
        sentiment_score, is_copy, first_seen_at, last_seen_at, times_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(signal_id, url_key) DO UPDATE SET
       last_seen_at = excluded.last_seen_at,
       times_seen = times_seen + 1`,
    [
      signalId,
      source.url,
      source.urlKey,
      source.sourceType,
      source.outlet,
      source.authorKey,
      source.publishedAt,
      source.publishedPrecision,
      source.sentiment,
      source.isCopy ? 1 : 0,
      nowIso,
      nowIso,
    ]
  );
}

function earliest(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

function latest(a: string | null, b: string | null): string | null {
  if (!a || !b) return a ?? b;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

async function insertStory(db: Database, story: SignalStory, nowIso: string): Promise<void> {
  const { lastID } = await runDb(
    db,
    `INSERT INTO external_market_signals
       (card_id, source_url, source_type, title, summary, sentiment_score, relevance_score, risk_type,
        expires_at, set_name, card_name, story_key, published_at, published_precision,
        first_seen_at, last_seen_at, entity_type, entity_key, source_count, independent_source_count,
        positive_sources, negative_sources, repetition_flag)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      story.cardId,
      story.sources.find((source) => source.url)?.url ?? null,
      story.sourceType,
      story.title,
      story.summary,
      story.sentiment,
      story.relevance,
      story.riskType,
      story.expiresAt,
      story.setName,
      story.cardName,
      story.storyKey,
      story.publishedAt,
      story.publishedPrecision,
      nowIso,
      nowIso,
      story.entityType,
      story.entityKey,
      story.sources.length,
      story.independentSources,
      story.positiveSources,
      story.negativeSources,
      story.repetition ? 1 : 0,
    ]
  );
  for (const source of story.sources) await upsertSource(db, lastID, source, nowIso);
}

async function mergeStory(
  db: Database,
  row: StoredStoryRow,
  story: SignalStory,
  nowIso: string
): Promise<void> {
  const existing = await allDbRows<StoredSourceRow>(
    db,
    'SELECT outlet, author_key, source_type, sentiment_score, is_copy FROM external_signal_sources WHERE signal_id = ?',
    [row.id]
  );
  const voices = new Set(
    existing
      .filter((source) => !source.is_copy)
      .map((source) =>
        voiceOf({
          sourceType: source.source_type,
          authorKey: source.author_key,
          outlet: source.outlet,
        })
      )
  );
  // The same words as the story already on file add a source, not a voice.
  const sameWords =
    wordOverlap(
      contentWords(`${stripOutletSuffix(row.title ?? '')} ${row.summary ?? ''}`),
      contentWords(`${stripOutletSuffix(story.title)} ${story.summary}`)
    ) >= 0.9;

  for (const source of story.sources) {
    const voice = voiceOf(source);
    const isCopy = source.isCopy || sameWords || voices.has(voice);
    if (!isCopy) voices.add(voice);
    await upsertSource(db, row.id, { ...source, isCopy }, nowIso);
  }

  const sources = await allDbRows<StoredSourceRow>(
    db,
    'SELECT outlet, author_key, source_type, sentiment_score, is_copy FROM external_signal_sources WHERE signal_id = ?',
    [row.id]
  );
  const independent = sources.filter((source) => !source.is_copy);
  const copiedSocial = sources.filter((s) => s.is_copy && s.source_type === 'social').length;
  const sentiment =
    independent.length > 0
      ? Math.round(independent.reduce((sum, s) => sum + s.sentiment_score, 0) / independent.length)
      : story.sentiment;
  const published = earliest(row.published_at, story.publishedAt);

  await runDb(
    db,
    `UPDATE external_market_signals SET
       sentiment_score = ?, relevance_score = ?, expires_at = ?, published_at = ?,
       published_precision = ?, last_seen_at = ?, first_seen_at = COALESCE(first_seen_at, created_at),
       story_key = COALESCE(story_key, ?), entity_type = ?, entity_key = ?,
       source_count = ?, independent_source_count = ?, positive_sources = ?, negative_sources = ?,
       repetition_flag = ?
     WHERE id = ?`,
    [
      sentiment,
      Math.max(row.relevance_score ?? 0, story.relevance),
      latest(row.expires_at, story.expiresAt),
      published,
      published === row.published_at ? row.published_precision : story.publishedPrecision,
      nowIso,
      story.storyKey,
      story.entityType,
      story.entityKey,
      sources.length,
      Math.max(1, independent.length),
      independent.filter((s) => s.sentiment_score >= LEAN_THRESHOLD).length,
      independent.filter((s) => s.sentiment_score <= -LEAN_THRESHOLD).length,
      row.repetition_flag || story.repetition || copiedSocial >= 2 ? 1 : 0,
      row.id,
    ]
  );
}

export interface StoreResult {
  newStories: number;
  mergedStories: number;
  /** Stories that could not be written. Reported, never counted as stored. */
  failed: number;
}

/**
 * Writes stories. A story already on file (same entity and the same headline,
 * or the same release) gains sources instead of a second row, so repeated
 * scrape runs never inflate how often something appears to have been said.
 */
export async function storeSignalStories(
  db: Database,
  stories: SignalStory[],
  now: number
): Promise<StoreResult> {
  const nowIso = new Date(now).toISOString();
  let newStories = 0;
  let mergedStories = 0;
  let failed = 0;

  for (const story of stories) {
    try {
      const candidates = await allDbRows<StoredStoryRow>(
        db,
        `SELECT id, title, summary, story_key, source_type, expires_at, published_at,
                published_precision, relevance_score, repetition_flag
         FROM external_market_signals
         WHERE entity_key = ? AND (expires_at IS NULL OR expires_at >= ?)
         ORDER BY id ASC`,
        [story.entityKey, nowIso]
      );
      const isRelease = story.sourceType === 'set_release' && story.entityType === 'set';
      const match = candidates.find(
        (row) =>
          row.story_key === story.storyKey ||
          (isRelease && row.source_type === 'set_release') ||
          (row.title !== null && sameStory(row.title, story.title))
      );
      if (match) {
        await mergeStory(db, match, story, nowIso);
        mergedStories += 1;
      } else {
        await insertStory(db, story, nowIso);
        newStories += 1;
      }
    } catch (err) {
      failed += 1;
      logger.warn(`Failed to store signal story: ${(err as Error).message}`);
    }
  }
  return { newStories, mergedStories, failed };
}

/** Removes stories that expired longer ago than the retention window. */
export async function pruneExpiredSignals(db: Database, now: number): Promise<number> {
  const cutoff = new Date(now - SIGNAL_RETENTION_DAYS * DAY_MS).toISOString();
  await runDb(
    db,
    `DELETE FROM external_signal_sources WHERE signal_id IN (
       SELECT id FROM external_market_signals WHERE expires_at IS NOT NULL AND expires_at < ?
     )`,
    [cutoff]
  );
  const { changes } = await runDb(
    db,
    'DELETE FROM external_market_signals WHERE expires_at IS NOT NULL AND expires_at < ?',
    [cutoff]
  );
  return changes;
}

export interface SignalScrapeOptions {
  scrapers?: SignalScraper[];
  now?: () => number;
  db?: Database;
  catalog?: EntityCatalog;
}

function defaultScrapers(now: () => number): SignalScraper[] {
  const deps = { now };
  return [
    new PokemonTcgioSetScraper(),
    new RedditSentimentScraper(deps),
    new YoutubeScraper(deps),
    new PkmnPricesNewsScraper(deps),
    new SetCalendarScraper(),
  ];
}

/**
 * Runs the scrapers, ties each item to a card, character or set, folds
 * duplicates and copies into stories, and stores them.
 */
export async function runSignalScrape(options: SignalScrapeOptions = {}): Promise<ScrapeResult> {
  const now = options.now ?? Date.now;
  const db = options.db ?? getDb();
  const scrapers = options.scrapers ?? defaultScrapers(now);

  const raw: ScrapedSignal[] = [];
  const errors: string[] = [];

  // Run scrapers sequentially to respect rate limits
  for (const scraper of scrapers) {
    try {
      logger.info(`Running scraper: ${scraper.name}`);
      const signals = await scraper.scrape();
      raw.push(...signals);
      logger.info(`Scraper ${scraper.name} returned ${signals.length} signals`);
    } catch (err) {
      const msg = `Scraper ${scraper.name} failed: ${(err as Error).message}`;
      logger.error(msg);
      errors.push(msg);
    }
  }

  const catalog = options.catalog ?? (await loadEntityCatalog(db));
  const linked: LinkedSignal[] = [];
  let unlinked = 0;
  for (const signal of raw) {
    const item = await linkSignal(signal, catalog);
    // Social chatter that names nothing we track is noise, not a market signal.
    if (item.entityType === 'market' && item.sourceType === 'social') {
      unlinked += 1;
      continue;
    }
    linked.push(item);
  }

  const stories = clusterSignals(linked);
  const { newStories, mergedStories, failed } = await storeSignalStories(db, stories, now());
  if (failed > 0) errors.push(`${failed} of ${stories.length} stories could not be stored`);
  const pruned = await pruneExpiredSignals(db, now()).catch(() => 0);
  if (pruned > 0) logger.info(`Removed ${pruned} signals past retention`);

  logger.info(
    `Signal scrape complete: ${raw.length} items, ${stories.length} stories (${newStories} new, ${mergedStories} merged)`
  );
  return {
    scraped: stories.length,
    stored: newStories + mergedStories,
    errors,
    rawItems: raw.length,
    newStories,
    mergedStories,
    unlinked,
  };
}
