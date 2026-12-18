import { env } from '../../../config/env';
import type {
  AlbumLayout,
  Binder,
  BinderPlan,
  ConstraintOptions,
  NextPocket,
  ReflowPlan,
  SharedAlbum,
} from '../types';
import type { Placement } from '../binderLayout';

const API = () => env.apiUrl;

function getAuthHeaders(): Record<string, string> {
  // Session is HttpOnly cookie (`tcg_token`); credentials: 'include' is enough.
  return {};
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...getAuthHeaders(),
    ...(options?.headers as Record<string, string>),
  };
  let res: Response;
  try {
    res = await fetch(`${API()}${path}`, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new Error('Unable to reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    // Provide user-friendly messages for common backend errors
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      throw new Error(
        'The binder service is temporarily unavailable. Please try again in a moment.'
      );
    }
    const body = await res.text().catch(() => '');
    throw new Error(`API ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json() as Promise<T>;
}

/** An albums API refusal: `code` says why (stale_version, copy_in_use, needs_resolution, ...). */
export class AlbumApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

async function albumRequest<T>(path: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API()}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
    });
  } catch {
    throw new AlbumApiError(0, 'offline', 'Unable to reach the server. Your change was not saved.');
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message =
      typeof body.error === 'string'
        ? body.error
        : res.status === 401
          ? 'Sign in to keep albums.'
          : `The album service answered ${res.status}.`;
    throw new AlbumApiError(
      res.status,
      typeof body.code === 'string' ? body.code : 'error',
      message,
      body
    );
  }
  return body as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export interface PlanRequest {
  prompt: string;
  budgetDollars?: number;
  pokemonTypes?: string[];
  rarityPreferences?: string[];
  eraBias?: string;
  specificSets?: string[];
  excludeSets?: string[];
  themeKeywords?: string[];
  compositionRules?: string[];
  maxSingleCardPrice?: number;
}

export const binderService = {
  async getConstraints(): Promise<ConstraintOptions> {
    return request('/api/binders/plan/constraints');
  },

  async generatePlan(data: PlanRequest): Promise<BinderPlan> {
    const res = await request<{ plan: BinderPlan }>('/api/binders/plan', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.plan;
  },

  /** Albums with pocket types, layout and version (camelCase). */
  async listBinders(): Promise<Binder[]> {
    const res = await albumRequest<{ binders: Binder[] }>('/api/binders/albums');
    return res.binders;
  },

  async getBinder(id: number): Promise<Binder> {
    const res = await albumRequest<{ binder: Binder }>(`/api/binders/albums/${id}`);
    return res.binder;
  },

  async createAlbum(data: {
    name: string;
    game: 'pokemon' | 'onepiece';
    layout: AlbumLayout;
    pages: number;
    themeDescription?: string;
  }): Promise<Binder> {
    return (await albumRequest<{ binder: Binder }>('/api/binders/albums', post(data))).binder;
  },

  async updateAlbum(
    id: number,
    data: {
      expectedVersion?: number;
      name?: string;
      themeDescription?: string | null;
      pages?: number;
      cover?: { kind: 'swatch'; id: string } | { kind: 'art'; cardId: string } | null;
    }
  ): Promise<Binder> {
    const res = await albumRequest<{ binder: Binder }>(`/api/binders/albums/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.binder;
  },

  async arrange(id: number, expectedVersion: number, placements: Placement[]): Promise<Binder> {
    const res = await albumRequest<{ binder: Binder }>(
      `/api/binders/albums/${id}/arrange`,
      post({ expectedVersion, placements })
    );
    return res.binder;
  },

  async lockPockets(
    id: number,
    expectedVersion: number,
    slotIds: number[],
    locked: boolean
  ): Promise<Binder> {
    const res = await albumRequest<{ binder: Binder }>(
      `/api/binders/albums/${id}/lock`,
      post({ expectedVersion, slotIds, locked })
    );
    return res.binder;
  },

  async clearPockets(id: number, expectedVersion: number, slotIds: number[]): Promise<Binder> {
    const res = await albumRequest<{ binder: Binder }>(
      `/api/binders/albums/${id}/clear`,
      post({ expectedVersion, slotIds })
    );
    return res.binder;
  },

  /** Put one specific owned copy (a vault lot) in a pocket. `mirror` makes a virtual mirror. */
  async fillPocket(
    id: number,
    data: { index: number; lotId: string; mirror?: boolean; expectedVersion?: number }
  ): Promise<Binder> {
    return (await albumRequest<{ binder: Binder }>(`/api/binders/albums/${id}/fill`, post(data)))
      .binder;
  },

  async planPocket(
    id: number,
    data: {
      expectedVersion: number;
      index: number;
      cardId: string;
      cardSnapshot?: string;
      marketPriceCents?: number;
    }
  ): Promise<Binder> {
    return (await albumRequest<{ binder: Binder }>(`/api/binders/albums/${id}/plan`, post(data)))
      .binder;
  },

  async changeLayout(
    id: number,
    data: {
      layout: AlbumLayout;
      dryRun?: boolean;
      expectedVersion?: number;
      resolution?: 'keep-order' | 'unlock';
    }
  ): Promise<{ plan: ReflowPlan; binder: Binder }> {
    return albumRequest(`/api/binders/albums/${id}/layout`, post(data));
  },

  /** The next pocket you can fill (Card Show Mode and Home). `null` when nothing waits. */
  async nextPocket(query: { cardId?: string; game?: string } = {}): Promise<NextPocket | null> {
    const qs = new URLSearchParams();
    if (query.cardId) qs.set('cardId', query.cardId);
    if (query.game) qs.set('game', query.game);
    const res = await albumRequest<{ pocket: NextPocket | null }>(
      `/api/binders/next-pocket${qs.size ? `?${qs}` : ''}`
    );
    return res.pocket;
  },

  async share(id: number): Promise<{ token: string; path: string }> {
    return albumRequest(`/api/binders/albums/${id}/share`, post({}));
  },

  async unshare(id: number): Promise<void> {
    await albumRequest(`/api/binders/albums/${id}/share`, { method: 'DELETE' });
  },

  async getShared(token: string): Promise<SharedAlbum> {
    const res = await albumRequest<{ album: SharedAlbum }>(
      `/api/binders/shared/${encodeURIComponent(token)}`
    );
    return res.album;
  },

  async createBinder(data: {
    name?: string;
    game?: string;
    themeDescription?: string;
    budgetCents?: number;
    constraintsJson?: string;
    slots?: {
      pageNumber: number;
      slotPosition: number;
      cardId: string;
      cardSnapshot?: string;
      marketPriceCents?: number;
    }[];
  }): Promise<Binder> {
    const res = await request<{ binder: Binder }>('/api/binders', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.binder;
  },

  async updateBinder(id: number, data: Partial<Binder>): Promise<Binder> {
    const res = await request<{ binder: Binder }>(`/api/binders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.binder;
  },

  async deleteBinder(id: number): Promise<void> {
    await request(`/api/binders/${id}`, { method: 'DELETE' });
  },

  async commitToVault(id: number): Promise<number> {
    const res = await request<{ cardsAdded: number }>(`/api/binders/${id}/commit/vault`, {
      method: 'POST',
    });
    return res.cardsAdded;
  },

  async commitToWishlist(
    id: number
  ): Promise<{ cardId: string; cardSnapshot: unknown; marketPrice: number | null }[]> {
    const res = await request<{
      cards: { cardId: string; cardSnapshot: unknown; marketPrice: number | null }[];
    }>(`/api/binders/${id}/commit/wishlist`, { method: 'POST' });
    return res.cards;
  },

  async updateSlot(
    binderId: number,
    slotId: number,
    data: {
      cardId?: string;
      cardSnapshot?: string;
      marketPriceCents?: number;
      notes?: string;
    }
  ): Promise<Binder> {
    const res = await request<{ binder: Binder }>(`/api/binders/${binderId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.binder;
  },

  async refreshBinder(id: number): Promise<{ binder: Binder; plan: BinderPlan }> {
    return request(`/api/binders/${id}/refresh`, { method: 'POST' });
  },
};
