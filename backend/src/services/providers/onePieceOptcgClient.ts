import { getDb } from '../../db/database';
import { isHostAllowed, isIsolatedEnv, readIsolation } from '../../isolated/isolation';
import { allDbRows } from '../../utils/dbAsync';
import { buildOnePieceCatalogId } from '../onePieceCatalogId';

const BASE_URL = 'https://optcgapi.com/api';
const PROVIDER_HOST = 'optcgapi.com';

export interface OPTCGSetResponse {
  set_name: string;
  set_id: string;
}

export interface OPTCGDeckResponse {
  structure_deck_name: string;
  structure_deck_id: string;
}

export interface OPTCGCardResponse {
  /** The provider sends null for a card it has no price for. Unknown, not zero. */
  inventory_price: number | null;
  market_price: number | null;
  card_name: string;
  set_name: string;
  card_text: string;
  set_id: string;
  rarity: string;
  card_set_id: string;
  card_color: string;
  card_type: string;
  life: string | null;
  card_cost: string | null;
  card_power: string | null;
  sub_types: string | null;
  counter_amount: number | null;
  attribute: string | null;
  date_scraped: string;
  card_image_id: string;
  card_image: string;
}

interface OPTCGDonResponse {
  inventory_price: number;
  market_price: number;
  card_name: string;
  card_text: string;
  rarity: string;
  card_type: string;
  don_id: string | null;
  date_scraped: string;
  card_image_id: string;
  card_image: string;
  optcg_don_name?: string;
}

/**
 * Where a catalog answer came from. `provider` was fetched from OPTCG by this
 * process; `local` is the copy the last successful sync left in the database,
 * served when the provider cannot be reached.
 */
export interface CatalogOrigin {
  kind: 'provider' | 'local';
  /** ISO time the data was fetched (provider) or last synced (local). */
  asOf: string | null;
  /** Why the local copy was used. */
  reason?: string;
}

const CATALOG_CACHE_TTL_MS = 60 * 60 * 1000;
/** How long a local answer is reused before the database is read again. */
const LOCAL_CACHE_TTL_MS = 60 * 1000;
/** After a failed call, leave the provider alone for this long. */
const PROVIDER_RETRY_AFTER_MS = 5 * 60 * 1000;

let cachedCatalog: { fetchedAt: number; cards: OPTCGCardResponse[]; origin: CatalogOrigin } | null =
  null;
let cachedLocal: { loadedAt: number; cards: OPTCGCardResponse[]; origin: CatalogOrigin } | null =
  null;
let providerDown: { until: number; reason: string } | null = null;

/** A reason to skip the provider right now, or null when it should be tried. */
function providerSkipReason(): string | null {
  if (isIsolatedEnv() && !isHostAllowed(PROVIDER_HOST, readIsolation().allowHosts)) {
    return 'isolated mode blocks outbound requests';
  }
  if (providerDown && Date.now() < providerDown.until) return providerDown.reason;
  return null;
}

function noteProviderFailure(error: unknown): string {
  const reason = `provider unavailable: ${error instanceof Error ? error.message : String(error)}`;
  providerDown = { until: Date.now() + PROVIDER_RETRY_AFTER_MS, reason };
  return reason;
}

interface LocalCatalogRow {
  cardSetId: string;
  cardImageId: string;
  cardName: string;
  setId: string;
  setName: string;
  rarity: string | null;
  cardColor: string | null;
  cardType: string | null;
  cardCost: string | null;
  cardPower: string | null;
  counterAmount: number | null;
  life: string | null;
  subTypes: string | null;
  attribute: string | null;
  cardText: string | null;
  imageUrl: string | null;
  marketPrice: number | null;
  inventoryPrice: number | null;
  syncedAt: string | null;
}

const localRowToCard = (row: LocalCatalogRow): OPTCGCardResponse => ({
  inventory_price: row.inventoryPrice,
  market_price: row.marketPrice,
  card_name: row.cardName,
  set_name: row.setName,
  card_text: row.cardText ?? '',
  set_id: row.setId,
  rarity: row.rarity ?? '',
  card_set_id: row.cardSetId,
  card_color: row.cardColor ?? '',
  card_type: row.cardType ?? '',
  life: row.life,
  card_cost: row.cardCost,
  card_power: row.cardPower,
  sub_types: row.subTypes,
  counter_amount: row.counterAmount,
  attribute: row.attribute,
  date_scraped: row.syncedAt ?? '',
  card_image_id: row.cardImageId,
  card_image: row.imageUrl ?? '',
});

/** The catalog as the last successful sync stored it. Throws `cause` when there is none. */
async function loadLocalCatalog(
  reason: string,
  cause: unknown
): Promise<{ cards: OPTCGCardResponse[]; origin: CatalogOrigin }> {
  if (cachedLocal && Date.now() - cachedLocal.loadedAt < LOCAL_CACHE_TTL_MS) {
    return { cards: cachedLocal.cards, origin: { ...cachedLocal.origin, reason } };
  }
  const rows = await allDbRows<LocalCatalogRow>(
    getDb(),
    `SELECT cardSetId, cardImageId, cardName, setId, setName, rarity, cardColor, cardType,
            cardCost, cardPower, counterAmount, life, subTypes, attribute, cardText, imageUrl,
            marketPrice, inventoryPrice, syncedAt
     FROM onepiece_catalog`
  );
  if (rows.length === 0) throw cause instanceof Error ? cause : new Error(reason);
  let asOf: string | null = null;
  for (const row of rows) if (row.syncedAt && (!asOf || row.syncedAt > asOf)) asOf = row.syncedAt;
  const origin: CatalogOrigin = { kind: 'local', asOf, reason };
  cachedLocal = { loadedAt: Date.now(), cards: rows.map(localRowToCard), origin };
  return { cards: cachedLocal.cards, origin };
}

export async function fetchOptcgJson<T>(path: string): Promise<T> {
  const url = path.startsWith('http')
    ? path
    : `${BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`OPTCG API ${response.status}: ${response.statusText}`);
  }

  return response.json() as Promise<T>;
}

const normalizeDonCard = (raw: OPTCGDonResponse): OPTCGCardResponse => ({
  inventory_price: raw.inventory_price,
  market_price: raw.market_price,
  card_name: raw.card_name,
  set_name: 'Don!! Cards',
  card_text: raw.card_text || '',
  set_id: 'DON',
  rarity: raw.rarity || 'DON!!',
  card_set_id: raw.card_image_id || raw.optcg_don_name || raw.card_name,
  card_color: '',
  card_type: raw.card_type || 'DON!!',
  life: null,
  card_cost: null,
  card_power: null,
  sub_types: null,
  counter_amount: null,
  attribute: null,
  date_scraped: raw.date_scraped,
  card_image_id: raw.card_image_id,
  card_image: raw.card_image,
});

const dedupeCards = (cards: OPTCGCardResponse[]): OPTCGCardResponse[] => {
  const seen = new Map<string, OPTCGCardResponse>();
  for (const card of cards) {
    seen.set(buildOnePieceCatalogId(card), card);
  }
  return Array.from(seen.values());
};

/**
 * The complete English OPTCG catalog (booster sets, starter decks, promos and
 * Don!! cards, about 5,300 rows) with where it came from.
 *
 * A normal read uses the provider and falls back to the last synced copy when
 * the provider cannot be reached, so browsing survives an outage. `forceRefresh`
 * is for sync jobs: it only ever returns provider data and throws otherwise, so
 * a stale copy is never written back as a new observation.
 */
export async function getOptcgCatalog(
  forceRefresh = false
): Promise<{ cards: OPTCGCardResponse[]; origin: CatalogOrigin }> {
  if (
    !forceRefresh &&
    cachedCatalog &&
    Date.now() - cachedCatalog.fetchedAt < CATALOG_CACHE_TTL_MS
  ) {
    return { cards: cachedCatalog.cards, origin: cachedCatalog.origin };
  }

  const skip = forceRefresh ? null : providerSkipReason();
  if (skip) return loadLocalCatalog(skip, new Error(`OPTCG catalog unavailable: ${skip}`));

  try {
    const [setCards, stCards, promoCards, donCards] = await Promise.all([
      fetchOptcgJson<OPTCGCardResponse[]>('/allSetCards/'),
      fetchOptcgJson<OPTCGCardResponse[]>('/allSTCards/'),
      fetchOptcgJson<OPTCGCardResponse[]>('/promos/filtered/?card_name='),
      fetchOptcgJson<OPTCGDonResponse[]>('/allDonCards/').then((rows) =>
        rows.map(normalizeDonCard)
      ),
    ]);
    const merged = dedupeCards([...setCards, ...stCards, ...promoCards, ...donCards]);
    const origin: CatalogOrigin = { kind: 'provider', asOf: new Date().toISOString() };
    cachedCatalog = { fetchedAt: Date.now(), cards: merged, origin };
    providerDown = null;
    return { cards: merged, origin };
  } catch (error) {
    if (forceRefresh) throw error;
    return loadLocalCatalog(noteProviderFailure(error), error);
  }
}

export async function getAllOptcgCards(forceRefresh = false): Promise<OPTCGCardResponse[]> {
  return (await getOptcgCatalog(forceRefresh)).cards;
}

const FIXED_SETS: OPTCGSetResponse[] = [
  { set_id: 'PROMO', set_name: 'Promo Cards' },
  { set_id: 'DON', set_name: 'Don!! Cards' },
];

/** Set list with its origin. Falls back to the sets present in the local catalog. */
export async function getOptcgSetList(): Promise<{
  sets: OPTCGSetResponse[];
  origin: CatalogOrigin;
}> {
  const fromLocal = async (reason: string, cause: unknown) => {
    const { cards, origin } = await loadLocalCatalog(reason, cause);
    const seen = new Map<string, OPTCGSetResponse>();
    for (const card of cards) {
      if (!seen.has(card.set_id))
        seen.set(card.set_id, { set_id: card.set_id, set_name: card.set_name });
    }
    for (const fixed of FIXED_SETS) if (!seen.has(fixed.set_id)) seen.set(fixed.set_id, fixed);
    return { sets: Array.from(seen.values()), origin };
  };

  const skip = providerSkipReason();
  if (skip) return fromLocal(skip, new Error(`OPTCG sets unavailable: ${skip}`));

  try {
    const [boosters, decks] = await Promise.all([
      fetchOptcgJson<OPTCGSetResponse[]>('/allSets/'),
      fetchOptcgJson<OPTCGDeckResponse[]>('/allDecks/'),
    ]);
    const starterSets: OPTCGSetResponse[] = decks.map((d) => ({
      set_id: d.structure_deck_id,
      set_name: d.structure_deck_name,
    }));
    return {
      sets: [...boosters, ...starterSets, ...FIXED_SETS],
      origin: { kind: 'provider', asOf: new Date().toISOString() },
    };
  } catch (error) {
    return fromLocal(noteProviderFailure(error), error);
  }
}

export async function getOptcgSets(): Promise<OPTCGSetResponse[]> {
  return (await getOptcgSetList()).sets;
}

async function fetchProviderSetCards(setId: string): Promise<OPTCGCardResponse[]> {
  if (setId === 'PROMO') {
    return fetchOptcgJson<OPTCGCardResponse[]>('/promos/filtered/?card_name=');
  }
  if (setId === 'DON') {
    const don = await fetchOptcgJson<OPTCGDonResponse[]>('/allDonCards/');
    return don.map(normalizeDonCard);
  }
  if (setId.startsWith('ST-')) {
    const all = await fetchOptcgJson<OPTCGCardResponse[]>('/allSTCards/');
    return all.filter((c) => c.set_id === setId);
  }

  return fetchOptcgJson<OPTCGCardResponse[]>(`/sets/${encodeURIComponent(setId)}/`);
}

/** One set's cards with their origin. Falls back to the local catalog's copy of the set. */
export async function getOptcgSet(
  setId: string
): Promise<{ cards: OPTCGCardResponse[]; origin: CatalogOrigin }> {
  const fromLocal = async (reason: string, cause: unknown) => {
    const { cards, origin } = await loadLocalCatalog(reason, cause);
    return { cards: cards.filter((c) => c.set_id === setId), origin };
  };

  const skip = providerSkipReason();
  if (skip) return fromLocal(skip, new Error(`OPTCG set unavailable: ${skip}`));

  try {
    const cards = await fetchProviderSetCards(setId);
    return { cards, origin: { kind: 'provider', asOf: new Date().toISOString() } };
  } catch (error) {
    return fromLocal(noteProviderFailure(error), error);
  }
}

export async function getOptcgSetCards(setId: string): Promise<OPTCGCardResponse[]> {
  return (await getOptcgSet(setId)).cards;
}

export async function getOptcgCardVariants(cardSetId: string): Promise<OPTCGCardResponse[]> {
  const all = await getAllOptcgCards();
  const matches = all.filter((c) => c.card_set_id === cardSetId);
  if (matches.length > 0) return matches;

  try {
    const data = await fetchOptcgJson<OPTCGCardResponse | OPTCGCardResponse[]>(
      `/sets/card/${encodeURIComponent(cardSetId)}/`
    );
    return Array.isArray(data) ? data : [data];
  } catch {
    try {
      const promo = await fetchOptcgJson<OPTCGCardResponse | OPTCGCardResponse[]>(
        `/promos/card/${encodeURIComponent(cardSetId)}/`
      );
      return Array.isArray(promo) ? promo : [promo];
    } catch {
      return [];
    }
  }
}

export function clearOptcgCatalogCache(): void {
  cachedCatalog = null;
  cachedLocal = null;
  providerDown = null;
}
