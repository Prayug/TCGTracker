import type { Pack, PackOpeningHistory, PackPull, PokemonCard, ValueRange } from '../types/pokemon';
import { env } from '../config/env';
import { proxyImageUrl } from './pokemonApi';
import {
  CatalogMode,
  CatalogPack,
  DrawnCard,
  DrawResponse,
  PackCatalog,
  PackDraw,
  PackGame,
  PackMode,
  PackRequestError,
  ResolvedPull,
} from '../features/packs/types';

/**
 * Client for the play-money bracket packs.
 *
 * A rip is one small request: the server samples the pull from a pool it keeps
 * warm, so the browser never downloads the catalog. Every request has a time
 * limit and can be cancelled, and a draw carries its own id so that asking
 * again returns the same pull instead of rolling a new one.
 */

const PACK_HISTORY_KEY = 'tcg_tiered_pack_history';
const PACK_HISTORY_KEY_OP = 'tcg_tiered_pack_history_onepiece';
/** Openings kept in this browser's history; older ones drop off. */
export const PACK_HISTORY_LIMIT = 100;
/** The server accepts this many already-pulled identities per draw. */
const SESSION_PULL_LIMIT = 2000;

export const CATALOG_TIMEOUT_MS = 8000;
export const DRAW_TIMEOUT_MS = 10000;
const CATALOG_MAX_AGE_MS = 60 * 1000;

export interface PackServiceDeps {
  fetch: typeof fetch;
  apiUrl: () => string;
  now: () => Date;
  /** A fresh draw id. Randomness enters here and nowhere else. */
  randomId: () => string;
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

function randomDrawId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const defaultDeps: PackServiceDeps = {
  fetch: (...args) => globalThis.fetch(...args),
  apiUrl: () => env.apiUrl,
  now: () => new Date(),
  randomId: randomDrawId,
  storage: () => {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  },
};

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

type StoredPull = PackPull & { drawId?: string };

function bracketLabel(minCents: number, maxCents: number): string {
  const dollars = (cents: number) =>
    cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
  return `$${dollars(minCents)}-${dollars(maxCents)}`;
}

/** The chance a bracket is really rolled: effective when known, else configured. */
export function bracketPercent(bracket: CatalogMode['brackets'][number]): number {
  return bracket.effectivePercent ?? bracket.configuredPercent;
}

function toValueRanges(mode: CatalogMode): ValueRange[] {
  return mode.brackets.map((bracket) => ({
    min: bracket.minCents / 100,
    max: bracket.maxCents / 100,
    probability: bracketPercent(bracket),
    label: bracketLabel(bracket.minCents, bracket.maxCents),
  }));
}

/** The pack in the shape the result and history views were built around. */
export function toLegacyPack(pack: CatalogPack): Pack {
  const price = pack.priceCents / 100;
  return {
    id: pack.id,
    name: pack.name,
    tier: pack.tier,
    price,
    // Kept for stored history entries, which always held the list price here.
    averageValue: price,
    cardsPerPack: pack.cardsPerPack,
    description: pack.description,
    valueRanges: toValueRanges(pack.modes.normal),
    boostedValueRanges: toValueRanges(pack.modes.boosted),
  };
}

const ERA_BANDS = ['modern', 'sm_xy', 'bw_dp', 'vintage'] as const;

/** The server's card in the shape the shared card components expect. */
export function toPokemonCard(wire: DrawnCard): PokemonCard {
  const small = proxyImageUrl(wire.images?.small ?? wire.images?.large);
  const large = proxyImageUrl(wire.images?.large ?? wire.images?.small);
  const eraBand = ERA_BANDS.find((band) => band === wire.eraBand);
  return {
    id: wire.id,
    name: wire.name,
    number: wire.number,
    ...(wire.rarity ? { rarity: wire.rarity } : {}),
    // No art is an empty source: the card views show their labelled slip.
    images: { small: small ?? '', large: large ?? '' },
    set: { id: wire.set.id, name: wire.set.name, releaseDate: '', total: 0 },
    marketPrice: wire.marketPrice,
    ...(wire.psa10Price != null ? { psa10Price: wire.psa10Price } : {}),
    ...(eraBand ? { eraBand } : {}),
  };
}

export function toPackPull(pull: ResolvedPull): StoredPull {
  const value = pull.valueCents / 100;
  return {
    drawId: pull.draw.drawId,
    pack: toLegacyPack(pull.pack),
    cards: [pull.card],
    totalValue: value,
    profit: (pull.valueCents - pull.pack.priceCents) / 100,
    openedAt: pull.openedAt,
    pullKind: pull.kind,
    ...(pull.kind === 'slab'
      ? {
          grader: pull.grader ?? 'PSA',
          grade: pull.grade ?? '10',
          rawPrice: pull.rawPriceCents / 100,
        }
      : {}),
  };
}

export class TieredPackService {
  private catalogs = new Map<PackGame, { catalog: PackCatalog; at: number }>();
  private catalogRequests = new Map<PackGame, Promise<PackCatalog>>();
  private sessionPulls: Record<PackGame, string[]> = { pokemon: [], onepiece: [] };
  private delivered = new Set<string>();

  constructor(private readonly deps: PackServiceDeps = defaultDeps) {}

  // ---- Requests ------------------------------------------------------------

  private async request(
    path: string,
    init: RequestInit,
    { signal, timeoutMs }: Required<Pick<RequestOptions, 'timeoutMs'>> & RequestOptions
  ): Promise<{ status: number; body: unknown }> {
    if (signal?.aborted) throw new PackRequestError('cancelled', 'Cancelled');

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort);

    try {
      const response = await this.deps.fetch(`${this.deps.apiUrl()}${path}`, {
        ...init,
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      return { status: response.status, body };
    } catch (error) {
      if (signal?.aborted) throw new PackRequestError('cancelled', 'Cancelled');
      if (timedOut) {
        throw new PackRequestError(
          'timeout',
          `No answer after ${Math.round(timeoutMs / 1000)} seconds.`
        );
      }
      throw new PackRequestError(
        'network',
        error instanceof Error && error.message
          ? `Could not reach the pack service (${error.message}).`
          : 'Could not reach the pack service.'
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** The last catalog fetched for a game, however old, or null. */
  cachedCatalog(game: PackGame): PackCatalog | null {
    return this.catalogs.get(game)?.catalog ?? null;
  }

  /** Pack definitions with the odds the server's current pool produces. */
  async getCatalog(
    game: PackGame,
    options: RequestOptions & { force?: boolean } = {}
  ): Promise<PackCatalog> {
    const cached = this.catalogs.get(game);
    const fresh =
      cached &&
      cached.catalog.pool.status === 'ready' &&
      this.deps.now().getTime() - cached.at < CATALOG_MAX_AGE_MS;
    if (fresh && !options.force) return cached.catalog;

    // Callers that pass a signal get their own request so one view's cancel
    // cannot fail another's.
    if (options.signal) return this.fetchCatalog(game, options);
    let pending = this.catalogRequests.get(game);
    if (!pending) {
      pending = this.fetchCatalog(game, options).finally(() => this.catalogRequests.delete(game));
      this.catalogRequests.set(game, pending);
    }
    return pending;
  }

  private async fetchCatalog(game: PackGame, options: RequestOptions): Promise<PackCatalog> {
    const { status, body } = await this.request(
      `/api/packs/tiered?game=${game}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      { signal: options.signal, timeoutMs: options.timeoutMs ?? CATALOG_TIMEOUT_MS }
    );
    const catalog = body as PackCatalog | null;
    if (status !== 200 || !catalog || !Array.isArray(catalog.packs) || !catalog.pool) {
      throw new PackRequestError('server', `The pack service answered ${status}.`, { status });
    }
    this.catalogs.set(game, { catalog, at: this.deps.now().getTime() });
    return catalog;
  }

  // ---- Draws ---------------------------------------------------------------

  /** Start a new draw. Call this once per rip; retries reuse the result. */
  createDraw(packId: string, mode: PackMode, game: PackGame): PackDraw {
    return {
      drawId: this.deps.randomId(),
      packId,
      mode,
      game,
      createdAt: this.deps.now().toISOString(),
    };
  }

  /**
   * Ask the server to resolve a draw: one bounded attempt. Throws a
   * PackRequestError that says whether trying the same draw again can work.
   */
  async resolveDraw(
    draw: PackDraw,
    pack: CatalogPack,
    options: RequestOptions = {}
  ): Promise<ResolvedPull> {
    const { status, body } = await this.request(
      '/api/packs/tiered/draw',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          drawId: draw.drawId,
          packId: draw.packId,
          mode: draw.mode,
          game: draw.game,
          excluded: this.sessionPulls[draw.game],
        }),
      },
      { signal: options.signal, timeoutMs: options.timeoutMs ?? DRAW_TIMEOUT_MS }
    );

    const payload = (body ?? {}) as Record<string, unknown>;
    if (status === 503 && payload.error === 'pool_warming') {
      throw new PackRequestError('warming', 'The card pool is being prepared.', {
        status,
        retryAfterMs: typeof payload.retryAfterMs === 'number' ? payload.retryAfterMs : 1500,
        pool: payload.pool as PackRequestError['details']['pool'],
      });
    }
    if (status === 409 && payload.error === 'pack_empty') {
      throw new PackRequestError(
        'empty',
        'No card in the pool falls in this pack’s price brackets right now.',
        { status }
      );
    }
    const response = body as DrawResponse | null;
    if (status !== 200 || !response?.pull?.card || response.drawId !== draw.drawId) {
      throw new PackRequestError('server', `The pack service answered ${status}.`, { status });
    }

    const card = toPokemonCard(response.pull.card);
    const pull: ResolvedPull = {
      draw,
      pack,
      card,
      kind: response.pull.kind,
      identity: response.pull.identity,
      valueCents: response.pull.valueCents,
      rawPriceCents: response.pull.rawPriceCents,
      grader: response.pull.grader,
      grade: response.pull.grade,
      bracket: response.bracket,
      poolVersion: response.poolVersion,
      pricesTo: response.pricesTo,
      repeatedBracket: response.repeatedBracket,
      openedAt: draw.createdAt,
    };
    this.deliver(pull);
    return pull;
  }

  /** Record a delivered pull exactly once, however many times it was fetched. */
  private deliver(pull: ResolvedPull): void {
    if (this.delivered.has(pull.draw.drawId)) return;
    this.delivered.add(pull.draw.drawId);

    const pulled = this.sessionPulls[pull.draw.game];
    if (!pulled.includes(pull.identity)) pulled.push(pull.identity);
    if (pulled.length > SESSION_PULL_LIMIT) pulled.splice(0, pulled.length - SESSION_PULL_LIMIT);

    this.addToHistory(toPackPull(pull), pull.draw.game);
  }

  /** Forget which cards this session has pulled, so repeats are allowed again. */
  resetSession(game?: PackGame): void {
    if (game) this.sessionPulls[game] = [];
    else this.sessionPulls = { pokemon: [], onepiece: [] };
  }

  // ---- History (this browser) ---------------------------------------------

  private historyKey(game: PackGame): string {
    return game === 'onepiece' ? PACK_HISTORY_KEY_OP : PACK_HISTORY_KEY;
  }

  private readPulls(game: PackGame): StoredPull[] {
    try {
      const stored = this.deps.storage()?.getItem(this.historyKey(game));
      if (!stored) return [];
      const parsed: unknown = JSON.parse(stored);
      return Array.isArray(parsed) ? (parsed as StoredPull[]) : [];
    } catch {
      return [];
    }
  }

  getHistory(game: PackGame = 'pokemon'): PackOpeningHistory {
    const pulls = this.readPulls(game);
    const totalSpent = pulls.reduce((sum, pull) => sum + pull.pack.price, 0);
    const totalValue = pulls.reduce((sum, pull) => sum + pull.totalValue, 0);
    return {
      pulls,
      totalSpent,
      totalValue,
      totalProfit: totalValue - totalSpent,
      packsOpened: pulls.length,
    };
  }

  private addToHistory(pull: StoredPull, game: PackGame): void {
    try {
      const pulls = this.readPulls(game);
      if (pull.drawId && pulls.some((existing) => existing.drawId === pull.drawId)) return;
      pulls.unshift(pull);
      this.deps
        .storage()
        ?.setItem(this.historyKey(game), JSON.stringify(pulls.slice(0, PACK_HISTORY_LIMIT)));
    } catch {
      // History is a convenience; a full or blocked store must not fail a rip.
    }
  }

  clearHistory(game: PackGame = 'pokemon'): void {
    try {
      this.deps.storage()?.removeItem(this.historyKey(game));
    } catch {
      /* storage unavailable */
    }
  }
}

export const tieredPackService = new TieredPackService();
