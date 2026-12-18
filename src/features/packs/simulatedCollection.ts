import { env } from '../../config/env';
import { authService } from '../../services/authService';
import type { PackGame, ResolvedPull } from './types';

/**
 * The simulated collection: cards pulled from simulated packs.
 *
 * It has its own storage key and its own server table. Nothing here reads or
 * writes the vault, so a simulated pull never counts as owned, never enters
 * the vault's market value and never has a cost basis or profit and loss.
 */

const STORAGE_KEY = 'tcg_simulated_collection_v1';
const MAX_ENTRIES = 2000;
const SYNC_TIMEOUT_MS = 8000;

export type Simulator = 'bracket' | 'set';

export interface SimulatedPull {
  /** `${drawId}:${cardId}`: saving the same pull twice keeps one entry. */
  key: string;
  serverId?: number;
  game: PackGame;
  simulator: Simulator;
  drawId: string;
  packId: string;
  packName: string;
  cardId: string;
  cardName: string;
  setName: string | null;
  cardNumber: string | null;
  rarity: string | null;
  imageUrl: string | null;
  pullKind: 'raw' | 'slab';
  grader: string | null;
  grade: string | null;
  /** Null when the card had no price: unknown, never 0. */
  valueCents: number | null;
  packPriceCents: number | null;
  poolVersion: string | null;
  openedAt: string;
}

export type SimulatedPullInput = Omit<SimulatedPull, 'key' | 'serverId'>;

export function simulatedPullKey(pull: Pick<SimulatedPull, 'drawId' | 'cardId'>): string {
  return `${pull.drawId}:${pull.cardId}`;
}

export function fromResolvedPull(pull: ResolvedPull): SimulatedPullInput {
  return {
    game: pull.draw.game,
    simulator: 'bracket',
    drawId: pull.draw.drawId,
    packId: pull.pack.id,
    packName: pull.pack.name,
    cardId: pull.card.id,
    cardName: pull.card.name,
    setName: pull.card.set?.name ?? null,
    cardNumber: pull.card.number ?? null,
    rarity: pull.card.rarity ?? null,
    imageUrl: pull.card.images?.small ?? pull.card.images?.large ?? null,
    pullKind: pull.kind,
    grader: pull.grader,
    grade: pull.grade,
    valueCents: pull.valueCents,
    packPriceCents: pull.pack.priceCents,
    poolVersion: pull.poolVersion,
    openedAt: pull.openedAt,
  };
}

export interface SimulatedTotals {
  cards: number;
  /** Sum of the pulls that have a value. */
  valueCents: number;
  /** Pulls with no price; they are counted, not valued at 0. */
  unpriced: number;
}

export function simulatedTotals(pulls: SimulatedPull[]): SimulatedTotals {
  let valueCents = 0;
  let unpriced = 0;
  for (const pull of pulls) {
    if (pull.valueCents == null) unpriced += 1;
    else valueCents += pull.valueCents;
  }
  return { cards: pulls.length, valueCents, unpriced };
}

export interface SimulatedCollectionDeps {
  storage: () => Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Returns a signed-in request function, or null for a guest. */
  account: () => ((path: string, init: RequestInit) => Promise<Response>) | null;
}

function accountFetch(): SimulatedCollectionDeps['account'] {
  return () => {
    const signedIn = authService.isAuthenticated();
    if (!signedIn) return null;
    return (path, init) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
      return globalThis
        .fetch(`${env.apiUrl}${path}`, {
          ...init,
          credentials: 'include',
          signal: controller.signal,
        })
        .finally(() => clearTimeout(timer));
    };
  };
}

const defaultDeps: SimulatedCollectionDeps = {
  storage: () => {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  },
  account: accountFetch(),
};

export class SimulatedCollection {
  private listeners = new Set<() => void>();

  constructor(private readonly deps: SimulatedCollectionDeps = defaultDeps) {}

  private readAll(): SimulatedPull[] {
    try {
      const raw = this.deps.storage()?.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as SimulatedPull[]) : [];
    } catch {
      return [];
    }
  }

  private writeAll(pulls: SimulatedPull[]): boolean {
    try {
      const storage = this.deps.storage();
      if (!storage) return false;
      storage.setItem(STORAGE_KEY, JSON.stringify(pulls.slice(0, MAX_ENTRIES)));
      this.listeners.forEach((listener) => listener());
      return true;
    } catch {
      return false;
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(game: PackGame): SimulatedPull[] {
    return this.readAll()
      .filter((pull) => pull.game === game)
      .sort((a, b) => (a.openedAt < b.openedAt ? 1 : a.openedAt > b.openedAt ? -1 : 0));
  }

  has(key: string): boolean {
    return this.readAll().some((pull) => pull.key === key);
  }

  /** Add pulls; returns how many were new. Signed-in accounts also get a copy. */
  add(inputs: SimulatedPullInput[]): number {
    const all = this.readAll();
    const known = new Set(all.map((pull) => pull.key));
    const added: SimulatedPull[] = [];
    for (const input of inputs) {
      const key = simulatedPullKey(input);
      if (known.has(key)) continue;
      known.add(key);
      added.push({ ...input, key });
    }
    if (added.length === 0) return 0;
    if (!this.writeAll([...added, ...all])) return 0;
    void this.pushToAccount(added);
    return added.length;
  }

  remove(key: string): void {
    const all = this.readAll();
    const target = all.find((pull) => pull.key === key);
    if (!target) return;
    this.writeAll(all.filter((pull) => pull.key !== key));
    const request = this.deps.account();
    if (request && target.serverId != null) {
      void request(`/api/packs/simulated/${target.serverId}`, { method: 'DELETE' }).catch(
        () => undefined
      );
    }
  }

  clear(game: PackGame): void {
    this.writeAll(this.readAll().filter((pull) => pull.game !== game));
    const request = this.deps.account();
    if (request) {
      void request(`/api/packs/simulated?game=${game}`, { method: 'DELETE' }).catch(
        () => undefined
      );
    }
  }

  private async pushToAccount(pulls: SimulatedPull[]): Promise<void> {
    const request = this.deps.account();
    if (!request) return;
    try {
      await request('/api/packs/simulated', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pulls: pulls.map((pull) => {
            const input: Partial<SimulatedPull> = { ...pull };
            delete input.key;
            delete input.serverId;
            return input;
          }),
        }),
      });
    } catch {
      // The browser copy is already saved; the account copy is retried by the
      // next refresh, which pushes anything the server does not have.
    }
  }

  /**
   * For a signed-in account: merge the server's pulls into this browser and
   * send it any the server is missing. A guest's collection stays local.
   */
  async refreshFromAccount(game: PackGame): Promise<void> {
    const request = this.deps.account();
    if (!request) return;
    try {
      const response = await request(`/api/packs/simulated?game=${game}`, { method: 'GET' });
      if (!response.ok) return;
      const body = (await response.json()) as {
        pulls?: Array<SimulatedPullInput & { id: number }>;
      };
      const remote = body.pulls ?? [];
      const all = this.readAll();
      const byKey = new Map(all.map((pull) => [pull.key, pull]));
      let changed = false;
      for (const { id, ...input } of remote) {
        const key = simulatedPullKey(input);
        const local = byKey.get(key);
        if (!local) {
          byKey.set(key, { ...input, key, serverId: id });
          changed = true;
        } else if (local.serverId !== id) {
          byKey.set(key, { ...local, serverId: id });
          changed = true;
        }
      }
      if (changed) this.writeAll([...byKey.values()]);
      const remoteKeys = new Set(remote.map((pull) => simulatedPullKey(pull)));
      const missing = this.list(game).filter((pull) => !remoteKeys.has(pull.key));
      if (missing.length > 0) await this.pushToAccount(missing.slice(0, 500));
    } catch {
      // Offline or signed out mid-request: the local collection is unaffected.
    }
  }
}

export const simulatedCollection = new SimulatedCollection();
