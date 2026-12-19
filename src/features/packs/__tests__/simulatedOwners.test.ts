import { describe, expect, it } from 'vitest';
import { fromResolvedPull, SimulatedCollection } from '../simulatedCollection';
import type { SimulatedPullInput } from '../simulatedCollection';
import { drawOf, memoryStorage, resolvedPull } from './fixtures';

const pull = (drawId: string): SimulatedPullInput => fromResolvedPull(resolvedPull(drawOf(drawId)));

interface Sent {
  owner: string | null;
  path: string;
  method?: string;
  body: { pulls?: Array<{ drawId: string }> } | null;
}

/**
 * One shared browser: the same storage, with whoever is signed in changing
 * between steps. Each account's server copy is kept apart.
 */
function sharedBrowser() {
  const storage = memoryStorage();
  const server = new Map<string, Array<SimulatedPullInput & { id: number }>>();
  const sent: Sent[] = [];
  let signedIn: string | null = null;
  let ids = 0;
  const collection = new SimulatedCollection({
    storage: () => storage,
    owner: () => signedIn,
    account: () => {
      const owner = signedIn;
      if (!owner) return null;
      return async (path, init) => {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        sent.push({ owner, path, method: init.method, body });
        const rows = server.get(owner) ?? [];
        if (init.method === 'POST') {
          for (const input of body.pulls as SimulatedPullInput[])
            rows.push({ ...input, id: ++ids });
          server.set(owner, rows);
        }
        return { ok: true, json: async () => ({ pulls: rows }) } as Response;
      };
    },
  });
  return {
    collection,
    server,
    sent,
    signIn: (owner: string | null) => {
      signedIn = owner;
    },
  };
}

const drawIds = (pulls: Array<{ drawId: string }>) => pulls.map((entry) => entry.drawId).sort();

describe('the simulated collection on a shared browser', () => {
  it('never shows one account’s pulls to another, or sends them to its server', async () => {
    const browser = sharedBrowser();
    browser.signIn('user:1');
    browser.collection.add([pull('draw-a1'), pull('draw-a2')]);
    await browser.collection.refreshFromAccount('pokemon');

    browser.signIn('user:2');
    await browser.collection.refreshFromAccount('pokemon');
    expect(browser.collection.list('pokemon')).toEqual([]);
    expect(browser.server.get('user:2') ?? []).toEqual([]);
    const toSecond = browser.sent.filter((entry) => entry.owner === 'user:2');
    expect(toSecond.every((entry) => entry.method !== 'POST')).toBe(true);

    browser.collection.add([pull('draw-b1')]);
    expect(drawIds(browser.collection.list('pokemon'))).toEqual(['draw-b1']);
    expect(drawIds(browser.server.get('user:2') ?? [])).toEqual(['draw-b1']);

    browser.signIn('user:1');
    expect(drawIds(browser.collection.list('pokemon'))).toEqual(['draw-a1', 'draw-a2']);
    expect(drawIds(browser.server.get('user:1') ?? [])).toEqual(['draw-a1', 'draw-a2']);
  });

  it('keeps a guest’s pulls in this browser and never sends them to whoever signs in', async () => {
    const browser = sharedBrowser();
    browser.collection.add([pull('draw-guest')]);
    expect(drawIds(browser.collection.list('pokemon'))).toEqual(['draw-guest']);

    browser.signIn('user:1');
    await browser.collection.refreshFromAccount('pokemon');
    expect(browser.collection.list('pokemon')).toEqual([]);
    expect(browser.sent.some((entry) => entry.method === 'POST')).toBe(false);

    browser.signIn(null);
    expect(drawIds(browser.collection.list('pokemon'))).toEqual(['draw-guest']);
  });

  it('lets each account clear and remove only its own pulls', async () => {
    const browser = sharedBrowser();
    browser.collection.add([pull('draw-guest')]);
    browser.signIn('user:1');
    browser.collection.add([pull('draw-a1')]);

    browser.collection.clear('pokemon');
    expect(browser.collection.list('pokemon')).toEqual([]);
    const guestKey = `draw-guest:test-set-042`;
    browser.collection.remove(guestKey);

    browser.signIn(null);
    expect(drawIds(browser.collection.list('pokemon'))).toEqual(['draw-guest']);
    expect(browser.collection.has(guestKey)).toBe(true);
  });

  it('brings an account’s server copy into a fresh browser under that account only', async () => {
    const first = sharedBrowser();
    first.signIn('user:1');
    first.collection.add([pull('draw-a1')]);
    await first.collection.refreshFromAccount('pokemon');

    // Same server rows, a browser that has never seen them.
    const second = sharedBrowser();
    second.server.set('user:1', first.server.get('user:1') ?? []);
    second.signIn('user:1');
    await second.collection.refreshFromAccount('pokemon');
    expect(drawIds(second.collection.list('pokemon'))).toEqual(['draw-a1']);
    expect(second.collection.list('pokemon')[0].serverId).toBeGreaterThan(0);

    second.signIn('user:2');
    expect(second.collection.list('pokemon')).toEqual([]);
  });
});
