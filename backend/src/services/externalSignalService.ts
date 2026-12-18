import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import { normalizeName } from './scrapers/entityLinker';

export interface ExternalSignal {
  sourceUrl: string;
  sourceType: string;
  title: string;
  summary: string;
  sentiment: number;
  relevance: number;
  type: string;
  createdAt?: string;
  expiresAt?: string | null;
  /** When the source says it was published; `null` when it gave no date. */
  publishedAt?: string | null;
  publishedPrecision?: string | null;
  /** What the story is about: `card`, `character`, `set` or `market` (older rows: `null`). */
  entityType?: string | null;
  entityKey?: string | null;
  /** Every outlet or account that carried the story, copies included. */
  sourceCount?: number;
  /** Sources that are separate voices once copies are removed. */
  independentSources?: number;
  positiveSources?: number;
  negativeSources?: number;
  /** The same words arrived repeatedly from one account or many copies. */
  repetition?: boolean;
}

function mapRow(r: any): ExternalSignal {
  return {
    sourceUrl: r.source_url,
    sourceType: r.source_type,
    title: r.title,
    summary: r.summary,
    sentiment: r.sentiment_score,
    relevance: r.relevance_score,
    type: r.risk_type || 'unknown',
    createdAt: r.created_at,
    expiresAt: r.expires_at ?? null,
    publishedAt: r.published_at ?? null,
    publishedPrecision: r.published_precision ?? null,
    entityType: r.entity_type ?? null,
    entityKey: r.entity_key ?? null,
    sourceCount: r.source_count ?? 1,
    independentSources: r.independent_source_count ?? 1,
    positiveSources: r.positive_sources ?? 0,
    negativeSources: r.negative_sources ?? 0,
    repetition: Boolean(r.repetition_flag),
  };
}

function dbGet<T>(sql: string, params: unknown[]): Promise<T | undefined> {
  const db = getDb();
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row as T | undefined);
    });
  });
}

function dbAll<T>(sql: string, params: unknown[]): Promise<T[]> {
  const db = getDb();
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve((rows || []) as T[]);
    });
  });
}

/**
 * Which stored stories are about one card. Stories written by the entity
 * linker say what they are about:
 *  - a card story belongs to that card id only (or, without an id, to the
 *    card of that exact name in that exact set), never to another print that
 *    shares its name;
 *  - a character story belongs to every card whose name contains the
 *    character as a whole word ("Mew" is not "Mewtwo");
 *  - a set story belongs to every card of the set;
 *  - a market-wide story belongs to no single card.
 * Rows written before the linker existed keep the older name and set match,
 * with the same whole-word rule.
 */
function storyMatch(card: { cardId: string | null; cardName: string; setName: string }): {
  sql: string;
  params: unknown[];
} {
  const name = normalizeName(card.cardName);
  const set = normalizeName(card.setName);
  const paddedName = ` ${name} `;
  return {
    sql: `(
      (entity_type = 'card' AND (
        (? IS NOT NULL AND card_id = ?)
        OR ((card_id IS NULL OR ? IS NULL)
            AND ? <> '' AND LOWER(card_name) = LOWER(?)
            AND ? <> '' AND LOWER(set_name) = LOWER(?))
      ))
      OR (entity_type = 'character' AND ? <> '  '
          AND ? LIKE '% ' || SUBSTR(entity_key, 11) || ' %')
      OR (entity_type = 'set' AND ? <> '' AND entity_key = 'set:' || ?)
      OR (entity_type IS NULL AND (
        (? IS NOT NULL AND card_id = ?)
        OR (card_name IS NOT NULL AND ? <> '' AND (
          LOWER(card_name) = LOWER(?) OR LOWER(?) LIKE LOWER(card_name) || ' %'
        ))
        OR (card_name IS NULL AND card_id IS NULL AND set_name IS NOT NULL
            AND ? <> '' AND LOWER(set_name) = LOWER(?))
      ))
    )`,
    params: [
      card.cardId,
      card.cardId,
      card.cardId,
      card.cardName,
      card.cardName,
      card.setName,
      card.setName,
      paddedName,
      paddedName,
      set,
      set,
      card.cardId,
      card.cardId,
      card.cardName,
      card.cardName,
      card.cardName,
      card.setName,
      card.setName,
    ],
  };
}

/**
 * Finds active external market signals relevant to a card. Signals are
 * populated by the scraper pipeline (see services/scrapers/) and matched by
 * what each story is about (see `storyMatch`). Pass the card id when known so
 * card-level stories can be matched exactly.
 */
export async function searchExternalSignals(
  cardName: string,
  setName: string,
  cardId: string | null = null
): Promise<ExternalSignal[]> {
  try {
    const match = storyMatch({ cardId, cardName, setName });
    const rows = await dbAll<any>(
      `SELECT * FROM external_market_signals
       WHERE (expires_at IS NULL OR expires_at >= datetime('now'))
         AND ${match.sql}
       ORDER BY relevance_score DESC, created_at DESC
       LIMIT 10`,
      match.params
    );
    return rows.map(mapRow);
  } catch (err) {
    logger.warn(`External signal search failed for ${cardName}:`, err);
    return [];
  }
}

async function resolveCardIdentity(cardId: string): Promise<{ cardName: string; setName: string }> {
  const fromMappings = await dbGet<{ cardName?: string; setName?: string }>(
    `SELECT cardName, setName FROM card_mappings WHERE cardId = ? LIMIT 1`,
    [cardId]
  ).catch(() => undefined);

  if (fromMappings?.cardName || fromMappings?.setName) {
    return {
      cardName: fromMappings.cardName ?? '',
      setName: fromMappings.setName ?? '',
    };
  }

  const fromCatalog = await dbGet<{ cardName?: string; setName?: string }>(
    `SELECT cardName, setName FROM catalog_cards WHERE cardId = ? LIMIT 1`,
    [cardId]
  ).catch(() => undefined);

  return {
    cardName: fromCatalog?.cardName ?? '',
    setName: fromCatalog?.setName ?? '',
  };
}

export async function getExternalSignalsForCard(cardId: string): Promise<ExternalSignal[]> {
  try {
    const { cardName, setName } = await resolveCardIdentity(cardId);
    const match = storyMatch({ cardId, cardName, setName });
    const rows = await dbAll<any>(
      `SELECT * FROM external_market_signals
       WHERE (expires_at IS NULL OR expires_at >= datetime('now'))
         AND ${match.sql}
       ORDER BY relevance_score DESC, created_at DESC
       LIMIT 20`,
      match.params
    );
    return rows.map(mapRow);
  } catch (err) {
    // Never 500 the Insights UI for missing tables / transient DB errors —
    // return an empty list so the panel can show a calm empty state.
    logger.warn(`External signals lookup failed for ${cardId}:`, err);
    return [];
  }
}

/**
 * Stories about one card whose source date falls in a window, expired ones
 * included: a past price move is read against what was said at the time.
 * Stories without a source date are returned too, so the caller can count
 * them as undated instead of guessing when they happened.
 */
export async function getExternalSignalsForCardInWindow(
  cardId: string,
  fromIsoDay: string,
  toIsoDay: string
): Promise<ExternalSignal[]> {
  const { cardName, setName } = await resolveCardIdentity(cardId);
  const match = storyMatch({ cardId, cardName, setName });
  const rows = await dbAll<any>(
    `SELECT * FROM external_market_signals
     WHERE ${match.sql}
       AND (published_at IS NULL OR (substr(published_at, 1, 10) >= ? AND substr(published_at, 1, 10) <= ?))
     ORDER BY published_at IS NULL, published_at ASC, id ASC
     LIMIT 50`,
    [...match.params, fromIsoDay, toIsoDay]
  );
  return rows.map(mapRow);
}
