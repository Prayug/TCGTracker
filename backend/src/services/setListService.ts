import { getDb } from '../db/database';
import { setCodeService } from './setCodeService';
import { classifySetEra, getEraLabel, resolveSetImages, sortSetsForDisplay } from '../utils/setEra';

/** Print language of a set's catalog rows; 'mixed' when the rows disagree. */
export type SetLanguage = 'en' | 'ja' | 'mixed';

export interface EnrichedPokemonSet {
  id: string;
  name: string;
  releaseDate: string;
  total: number;
  series: string;
  era: string;
  eraLabel: string;
  images: {
    symbol: string;
    logo: string;
  };
  /** Absent when the catalog does not record languages (card_mappings fallback, old schema). */
  language?: SetLanguage;
}

interface RawSetRow {
  id: string;
  name: string;
  releaseDate: string | null;
  total: number;
  /** Catalog rows marked Japanese; null when the catalog has no language column. */
  jaCount?: number | null;
}

/** Language of a set from its catalog rows, or undefined when the catalog does not say. */
export const setLanguageOf = (
  row: Pick<RawSetRow, 'total' | 'jaCount'>
): SetLanguage | undefined => {
  if (row.jaCount == null || !row.total) return undefined;
  if (row.jaCount === 0) return 'en';
  return row.jaCount >= row.total ? 'ja' : 'mixed';
};

const isMissingLanguageColumn = (err: unknown): boolean =>
  /no such column: language/i.test(String((err as Error)?.message ?? err));

const dbAll = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve((rows as T[]) || []);
    });
  });

/** How long a failed set-metadata load is remembered before the upstream is tried again. */
const SET_META_RETRY_MS = 60_000;
let setMetaFailedAt: number | null = null;

/**
 * Series, logos and canonical ids come from the upstream set list. The sets
 * themselves come from the local catalog, so an unreachable upstream leaves
 * the list plainer, never empty or failing. Returns whether metadata is loaded.
 */
const loadSetMeta = async (now: number = Date.now()): Promise<boolean> => {
  if (setMetaFailedAt != null && now - setMetaFailedAt < SET_META_RETRY_MS) return false;
  try {
    await setCodeService.initialize();
    setMetaFailedAt = null;
    return true;
  } catch {
    setMetaFailedAt = now;
    return false;
  }
};

/** Test hook: forget a remembered metadata failure. */
export const resetSetMetaFailure = (): void => {
  setMetaFailedAt = null;
};

const CATALOG_SETS_SQL = (withLanguage: boolean) => `
    SELECT
      setId as id,
      setName as name,
      MAX(setReleaseDate) as releaseDate,
      COUNT(*) as total,
      ${withLanguage ? "SUM(CASE WHEN language = 'ja' THEN 1 ELSE 0 END)" : 'NULL'} as jaCount
    FROM catalog_cards
    GROUP BY setId, setName
    `;

const fetchRawSets = async (): Promise<RawSetRow[]> => {
  // Older catalogs have no language column; they list sets without a language.
  const catalogRows = await dbAll<RawSetRow>(CATALOG_SETS_SQL(true)).catch((err) => {
    if (isMissingLanguageColumn(err)) return dbAll<RawSetRow>(CATALOG_SETS_SQL(false));
    throw err;
  });

  if (catalogRows.length > 0) return catalogRows;

  return dbAll<RawSetRow>(
    `
    SELECT
      setId as id,
      setName as name,
      NULL as releaseDate,
      COUNT(*) as total
    FROM card_mappings
    GROUP BY setId, setName
    `
  );
};

export const getEnrichedSets = async (): Promise<EnrichedPokemonSet[]> => {
  const hasMeta = await loadSetMeta();

  const rows = await fetchRawSets();
  const enriched: EnrichedPokemonSet[] = [];

  for (const row of rows) {
    const apiMeta = hasMeta ? setCodeService.resolveApiSet(row.id, row.name) : undefined;
    const normalizedId =
      apiMeta?.id ||
      (hasMeta ? await setCodeService.normalizeSetIdForImageUrl(row.id, row.name) : null) ||
      row.id;
    const series = apiMeta?.series || '';
    const era = classifySetEra({
      id: apiMeta?.id || row.id,
      name: row.name,
      series,
    });
    const imageSetId = apiMeta?.id || normalizedId || row.id;
    const images = resolveSetImages(apiMeta?.images, imageSetId);

    enriched.push({
      id: row.id,
      name: row.name,
      releaseDate: apiMeta?.releaseDate || row.releaseDate || '1970-01-01',
      total: row.total,
      series,
      era,
      eraLabel: getEraLabel(era),
      images,
      ...(setLanguageOf(row) ? { language: setLanguageOf(row) } : {}),
    });
  }

  // Catalog can emit multiple names under one setId (e.g. svp). Prefer the larger checklist.
  const deduped = new Map<string, EnrichedPokemonSet>();
  for (const set of enriched) {
    const prev = deduped.get(set.id);
    if (!prev || set.total > prev.total) deduped.set(set.id, set);
  }

  return sortSetsForDisplay([...deduped.values()]);
};

export const enrichSetById = async (setId: string): Promise<EnrichedPokemonSet | null> => {
  const hasMeta = await loadSetMeta();

  const lookup = (withLanguage: boolean) =>
    new Promise<RawSetRow | undefined>((resolve, reject) => {
      getDb().get(
        `
      SELECT setId as id, setName as name, MAX(setReleaseDate) as releaseDate, COUNT(*) as total,
        ${withLanguage ? "SUM(CASE WHEN language = 'ja' THEN 1 ELSE 0 END)" : 'NULL'} as jaCount
      FROM catalog_cards
      WHERE setId = ? OR setName = ?
      GROUP BY setId, setName
      LIMIT 1
      `,
        [setId, setId],
        (err, result) => {
          if (err) reject(err);
          else resolve(result as RawSetRow | undefined);
        }
      );
    });
  // Older catalogs have no language column; the set is then described without one.
  const row = await lookup(true).catch((err) => {
    if (isMissingLanguageColumn(err)) return lookup(false);
    throw err;
  });

  if (!row) return null;

  const apiMeta = hasMeta ? setCodeService.resolveApiSet(row.id, row.name) : undefined;
  const normalizedId =
    apiMeta?.id ||
    (hasMeta ? await setCodeService.normalizeSetIdForImageUrl(row.id, row.name) : null) ||
    row.id;
  const series = apiMeta?.series || '';
  const era = classifySetEra({
    id: apiMeta?.id || row.id,
    name: row.name,
    series,
  });

  return {
    id: row.id,
    name: row.name,
    releaseDate: apiMeta?.releaseDate || row.releaseDate || '1970-01-01',
    total: row.total,
    series,
    era,
    eraLabel: getEraLabel(era),
    images: resolveSetImages(apiMeta?.images, apiMeta?.id || normalizedId || row.id),
    ...(setLanguageOf(row) ? { language: setLanguageOf(row) } : {}),
  };
};
