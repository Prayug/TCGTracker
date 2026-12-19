import { OnePieceCard, OnePieceSet } from '../types/onepiece';
import { cacheService } from './cacheService';
import { buildApiUrl } from '../config/env';
import { fetchFullOptcgCatalog, searchOptcgCatalog } from './onePieceOptcgCatalog';

/** Vite dev proxy in development; direct API only as last resort in production. */
function getOptcgBaseUrl(): string {
  if (import.meta.env.DEV) {
    return '/api/optcg';
  }
  return 'https://optcgapi.com/api';
}

interface OPTCGCardResponse {
  inventory_price: number;
  market_price: number;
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

/** One printing a caller can choose when an id names several (the shape /api/quotes uses). */
export interface OnePiecePrintCandidate {
  catalogId: string;
  cardImageId: string;
  cardSetId: string;
  cardName: string;
  setId: string;
  setName: string;
}

/**
 * An image id or card number shared by several printings. The server answers 409
 * with the candidates; the caller asks again by catalog id. Price never picks one.
 */
export class OnePieceAmbiguousIdError extends Error {
  constructor(
    readonly requestedId: string,
    readonly candidates: OnePiecePrintCandidate[]
  ) {
    super(`${candidates.length} printings carry ${requestedId}; choose one by catalog id.`);
    this.name = 'OnePieceAmbiguousIdError';
  }
}

/** Server errors worth asking OPTCG directly about; a 404 or 409 is the catalog's answer. */
class BackendUnavailable extends Error {}

function buildCatalogId(
  raw: Pick<OPTCGCardResponse, 'set_id' | 'card_image_id' | 'card_name'>
): string {
  return `${raw.set_id}::${raw.card_image_id}::${raw.card_name}`;
}

function mapCard(raw: OPTCGCardResponse): OnePieceCard {
  return {
    id: buildCatalogId(raw),
    name: raw.card_name,
    images: {
      small: raw.card_image,
      large: raw.card_image,
    },
    set: {
      id: raw.set_id,
      name: raw.set_name,
    },
    number: raw.card_set_id,
    rarity: raw.rarity || undefined,
    cardColor: raw.card_color || undefined,
    cardType: raw.card_type || undefined,
    cardCost: raw.card_cost || undefined,
    cardPower: raw.card_power || undefined,
    counterAmount: raw.counter_amount ?? undefined,
    life: raw.life || undefined,
    subTypes: raw.sub_types || undefined,
    attribute: raw.attribute || undefined,
    cardText: raw.card_text || undefined,
    marketPrice: raw.market_price ?? undefined,
    inventoryPrice: raw.inventory_price ?? undefined,
    cardImageId: raw.card_image_id,
  };
}

async function fetchBackend<T>(
  endpoint: string,
  params?: Record<string, string>,
  retries = 2
): Promise<T> {
  const url = new URL(buildApiUrl(endpoint));
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      if (v) url.searchParams.append(k, v);
    });
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45000);

    try {
      const response = await fetch(url.toString(), {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        if ([429, 500, 502, 503, 504].includes(response.status) && attempt < retries) {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        throw new Error(`API ${response.status}: ${response.statusText}`);
      }

      return (await response.json()) as T;
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err as Error;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }

  throw lastError ?? new Error('Unknown API error');
}

async function fetchOptcgFallback<T>(path: string): Promise<T> {
  const base = getOptcgBaseUrl();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const response = await fetch(`${base}${normalized}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`OPTCG API ${response.status}: ${response.statusText}`);
  }
  return response.json();
}

class OnePieceApiService {
  async getSets(): Promise<OnePieceSet[]> {
    const cacheKey = 'op_sets_all';
    const cached = cacheService.get<OnePieceSet[]>(cacheKey);
    if (cached) return cached;

    try {
      const response = await fetchBackend<{ data?: OnePieceSet[] }>('/api/cards/onepiece/sets');
      const sets = response.data ?? [];
      cacheService.set(cacheKey, sets, 60 * 60 * 1000);
      return sets;
    } catch (err) {
      console.error('Error fetching One Piece sets from backend, trying OPTCG:', err);
      try {
        const raw = await fetchOptcgFallback<{ set_name: string; set_id: string }[]>('/allSets/');
        const sets = raw.map((s) => ({ id: s.set_id, name: s.set_name }));
        cacheService.set(cacheKey, sets, 60 * 60 * 1000);
        return sets;
      } catch {
        return [];
      }
    }
  }

  async getSetCards(setId: string): Promise<OnePieceCard[]> {
    const cacheKey = `op_cards_v2_${setId}`;
    const cached = cacheService.get<OnePieceCard[]>(cacheKey);
    if (cached) return cached;

    try {
      const response = await fetchBackend<{ data?: OnePieceCard[] }>(
        `/api/cards/onepiece/set/${encodeURIComponent(setId)}`
      );
      const cards = response.data ?? [];
      cacheService.set(cacheKey, cards, 15 * 60 * 1000);
      return cards;
    } catch (err) {
      console.error(
        `Error fetching One Piece cards for set ${setId} from backend, trying OPTCG:`,
        err
      );
      try {
        const raw = await fetchOptcgFallback<OPTCGCardResponse[]>(
          `/sets/${encodeURIComponent(setId)}/`
        );
        const cards = raw.map(mapCard);
        cacheService.set(cacheKey, cards, 15 * 60 * 1000);
        return cards;
      } catch (fallbackErr) {
        console.error(`One Piece set cards fallback failed for ${setId}:`, fallbackErr);
        return [];
      }
    }
  }

  async searchCards(query?: string, setId?: string): Promise<OnePieceCard[]> {
    if (!query || query.trim().length < 2) return [];

    const cacheKey = `op_search_v4_${query}_${setId || 'all'}`;
    const cached = cacheService.get<OnePieceCard[]>(cacheKey);
    if (cached) return cached;

    try {
      const response = await fetchBackend<{ data?: OnePieceCard[] }>('/api/cards/onepiece', {
        query: query.trim(),
        setId: setId || '',
        limit: '2000',
      });
      const cards = (response.data || []).filter((c) => c?.id);
      // Results carry the day's market mark; a minute keeps a row from trailing the card page.
      cacheService.set(cacheKey, cards, 60 * 1000);
      return cards;
    } catch (err) {
      console.error('Backend One Piece search failed, falling back to full OPTCG catalog:', err);

      try {
        const catalog = await fetchFullOptcgCatalog(fetchOptcgFallback);
        const filtered = searchOptcgCatalog(catalog, query, setId);
        cacheService.set(cacheKey, filtered, 10 * 60 * 1000);
        return filtered;
      } catch (fallbackErr) {
        console.error('One Piece search fallback failed:', fallbackErr);
        // Neither source answered: that is a failed search, not a search that found nothing.
        throw new Error('One Piece search is unavailable', { cause: fallbackErr });
      }
    }
  }

  /**
   * One printing by catalog id, image id or card number. An id several printings
   * share throws OnePieceAmbiguousIdError with the candidates (from the server's
   * 409, or from OPTCG when the server is down); it never picks by price.
   */
  async getCardById(cardSetId: string): Promise<OnePieceCard | null> {
    const cacheKey = `op_card_${cardSetId}`;
    const cached = cacheService.get<OnePieceCard>(cacheKey);
    if (cached) return cached;

    let card: OnePieceCard | null;
    try {
      card = await this.fetchCardFromBackend(cardSetId);
    } catch (err) {
      if (!(err instanceof BackendUnavailable)) throw err;
      console.error(`Backend card fetch failed for ${cardSetId}, trying OPTCG:`, err);
      card = await this.fetchCardFromOptcg(cardSetId);
    }
    if (card) cacheService.set(cacheKey, card, 30 * 60 * 1000);
    return card;
  }

  private async fetchCardFromBackend(id: string): Promise<OnePieceCard | null> {
    let response: Response;
    try {
      response = await fetch(buildApiUrl(`/api/cards/onepiece/card/${encodeURIComponent(id)}`), {
        headers: { Accept: 'application/json' },
      });
    } catch (err) {
      throw new BackendUnavailable((err as Error).message);
    }
    if (response.status === 404) return null;
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as {
        ambiguous?: boolean;
        candidates?: OnePiecePrintCandidate[];
      } | null;
      if (body?.ambiguous && Array.isArray(body.candidates)) {
        throw new OnePieceAmbiguousIdError(id, body.candidates);
      }
    }
    if (!response.ok) throw new BackendUnavailable(`API ${response.status}`);
    const body = (await response.json()) as { data?: OnePieceCard };
    return body.data ?? null;
  }

  private async fetchCardFromOptcg(id: string): Promise<OnePieceCard | null> {
    let variants: OPTCGCardResponse[];
    try {
      const raw = await fetchOptcgFallback<OPTCGCardResponse | OPTCGCardResponse[]>(
        `/sets/card/${encodeURIComponent(id)}/`
      );
      variants = Array.isArray(raw) ? raw : [raw];
    } catch {
      return null;
    }
    const exact = variants.filter((v) => v.card_image_id === id || buildCatalogId(v) === id);
    const pick = exact.length === 1 ? exact[0] : variants.length === 1 ? variants[0] : null;
    if (pick) return mapCard(pick);
    if (variants.length === 0) return null;
    throw new OnePieceAmbiguousIdError(
      id,
      (exact.length > 1 ? exact : variants).map((v) => ({
        catalogId: buildCatalogId(v),
        cardImageId: v.card_image_id,
        cardSetId: v.card_set_id,
        cardName: v.card_name,
        setId: v.set_id,
        setName: v.set_name,
      }))
    );
  }

  extractCardPrice(card: OnePieceCard): number {
    return card.marketPrice ?? card.inventoryPrice ?? 0;
  }

  async getPriceHistory(
    catalogId: string,
    currentPrice?: number
  ): Promise<{ date: string; price: number }[]> {
    const cacheKey = `op_price_history_v2_${catalogId}_${currentPrice ?? 'auto'}`;
    const cached = cacheService.get<{ date: string; price: number }[]>(cacheKey);
    if (cached) return cached;

    try {
      const response = await fetchBackend<{
        priceHistory?: { date: string; price: number }[];
        currentPrice?: number;
      }>(`/api/prices/onepiece/${encodeURIComponent(catalogId)}`);
      const history = (response.priceHistory || []).filter((e) => e.price > 0 && e.date);
      cacheService.set(cacheKey, history, 5 * 60 * 1000);
      return history;
    } catch (err) {
      console.error(`Error fetching price history for ${catalogId}:`, err);
      return [];
    }
  }
}

export const onePieceApi = new OnePieceApiService();
