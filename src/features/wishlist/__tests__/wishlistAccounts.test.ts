import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Per-user isolation on one device: the wishlist in local storage follows the
 * signed-in account through the real login sync (server answers stubbed per
 * user), so one collector's wants never show for, or get pushed to, another.
 */

const session = { user: null as null | { id: number } };
vi.mock('../../../services/authService', () => ({
  authService: { getUser: () => session.user, getToken: () => null },
}));
vi.mock('../../../services/vaultSyncService', () => ({ syncVaultOnLogin: vi.fn(async () => {}) }));
vi.mock('../../vault/sync', () => ({
  vaultClient: { ensureProjection: vi.fn() },
  VaultLocalError: class extends Error {},
}));
vi.mock('../../../services/alertService', () => ({
  alertServiceFrontend: { getAlerts: vi.fn(async () => []), createAlert: vi.fn() },
  alertErrorMessage: () => null,
}));
vi.mock('../../../services/priceTrackingService', () => ({
  priceTrackingService: {
    getAlerts: () => [],
    replaceTrackedFromRemote: vi.fn(),
    syncTrackedToServer: vi.fn(async () => {}),
  },
}));

/** The server: rows per user id, and every sync each user pushed. */
const server = new Map<number, Array<Record<string, unknown>>>();
const pushes: Array<{ user: number; ids: string[] }> = [];
vi.mock('axios', () => {
  const get = vi.fn(async () => ({
    data: { success: true, data: { items: server.get(session.user?.id ?? -1) ?? [] } },
  }));
  const post = vi.fn(async (_url: string, body: { items: Array<{ id: string }> }) => {
    const user = session.user?.id ?? -1;
    pushes.push({ user, ids: body.items.map((i) => i.id) });
    return { data: { success: true, data: { synced: body.items.length } } };
  });
  const api = {
    get,
    post,
    defaults: {} as Record<string, unknown>,
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
    create: () => api,
    isAxiosError: () => false,
  };
  return { default: api, ...api };
});

import { cardWishlistService } from '../../../services/cardWishlistService';
import {
  handleLogoutLocalData,
  saveGuestSnapshot,
  syncUserDataOnLogin,
} from '../../../services/userDataSyncService';
import { listWants } from '../wants';

const row = (user: number, id: string, cardId: string) => ({
  client_id: id,
  card_id: `${cardId}::holofoil`,
  card_name: `Card ${cardId}`,
  game: 'pokemon',
  list_type: 'wishlist',
  priority: 'high',
  target_price: 12,
  notes: null,
  card_data: JSON.stringify({
    id,
    cardId,
    cardName: `Card ${cardId}`,
    game: 'pokemon',
    listType: 'wishlist',
    priority: 'high',
    addedAt: '2026-12-01T00:00:00.000Z',
    card: { id: cardId, name: `Card ${cardId}` },
    finish: 'holofoil',
    targetCents: 1200,
    targetCurrency: 'USD',
    priceWhenAdded: null,
    origin: { kind: 'set', label: `user ${user}` },
    alert: null,
    acquired: null,
  }),
});

const ids = () => listWants('pokemon', { includeAcquired: true }).map((w) => w.id);
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  server.clear();
  pushes.length = 0;
  session.user = null;
  server.set(1, [row(1, 'a1', 'sv1-1')]);
  server.set(2, [row(2, 'b1', 'sv1-2')]);
});

describe('wants on a shared device', () => {
  it('each account sees only its own wants, and signing out brings back the guest list', async () => {
    cardWishlistService.add({ id: 'sv1-9', name: 'Guest card' } as never, { game: 'pokemon' });
    const guest = ids();
    saveGuestSnapshot();

    session.user = { id: 1 };
    await syncUserDataOnLogin();
    expect(ids()).toEqual(['a1']);
    expect(listWants('pokemon')[0]).toMatchObject({
      finish: 'holofoil',
      target: { cents: 1200, currency: 'USD' },
    });

    session.user = null;
    handleLogoutLocalData();
    expect(ids()).toEqual(guest);

    // Switching straight from one account to another clears the first one's copy.
    session.user = { id: 1 };
    await syncUserDataOnLogin();
    session.user = { id: 2 };
    await syncUserDataOnLogin();
    expect(ids()).toEqual(['b1']);
    await flush();
    expect(pushes.filter((p) => p.user === 2).flatMap((p) => p.ids)).not.toContain('a1');
  });

  it('an account with no server list never receives another account’s wants', async () => {
    server.set(2, []);
    session.user = { id: 1 };
    await syncUserDataOnLogin();
    expect(ids()).toEqual(['a1']);

    session.user = { id: 2 };
    await syncUserDataOnLogin();
    await flush();
    expect(ids()).toEqual([]);
    expect(pushes.filter((p) => p.user === 2).flatMap((p) => p.ids)).not.toContain('a1');
  });
});
