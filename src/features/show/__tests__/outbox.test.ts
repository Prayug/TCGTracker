import { describe, expect, it } from 'vitest';
import type { show } from '@tcgtracker/shared';
import { ShowOutbox, type OutboxOp, type OutboxStorage } from '../outbox';
import { ShowApiError } from '../showApi';

function memoryStorage(): OutboxStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

const offline = () => new ShowApiError('No connection', null, 'network', null);

const acceptBody: show.ShowAcceptRequest = {
  confirm: true,
  idempotencyKey: 'accept-0001-abcdef',
  choices: { c: { kind: 'manual', totalCents: 1_000 } },
  acquiredAt: '2026-12-18T17:00:00.000Z',
};

/**
 * A fake server that records one purchase per idempotency key and refuses a
 * reused key with a different body, as the real one does.
 */
function fakeServer() {
  const purchases = new Map<string, string>();
  const bodies: string[] = [];
  let dropResponses = 0;
  let unreachable = 0;
  const send = async (op: OutboxOp) => {
    if (unreachable > 0) {
      unreachable -= 1;
      throw offline();
    }
    if (op.kind !== 'accept') return { ok: op.kind };
    const body = JSON.stringify(op.body);
    bodies.push(body);
    const seen = purchases.get(op.body.idempotencyKey);
    if (seen && seen !== body) {
      throw new ShowApiError('Key reused', 409, 'idempotency_key_reused', null);
    }
    purchases.set(op.body.idempotencyKey, body);
    // The purchase is recorded, then the connection drops before the answer arrives.
    if (dropResponses > 0) {
      dropResponses -= 1;
      throw offline();
    }
    return { transactionId: 'tx-1', replayed: Boolean(seen) };
  };
  return {
    send,
    purchases,
    bodies,
    dropNext: (n: number) => void (dropResponses = n),
    unreachableFor: (n: number) => void (unreachable = n),
  };
}

describe('ShowOutbox', () => {
  it('records one purchase across lost answers, reloads and two reconnects', async () => {
    const storage = memoryStorage();
    const server = fakeServer();
    const first = new ShowOutbox({ storage, send: server.send });
    first.enqueue({ kind: 'accept', sessionId: 's', offerId: 'o', body: acceptBody });

    // Offline: nothing reaches the server and the entry stays queued.
    server.unreachableFor(1);
    expect((await first.flush()).blocked?.retryable).toBe(true);
    expect(first.entries()).toHaveLength(1);

    // Reload, reconnect: the purchase lands but its answer is lost.
    const second = new ShowOutbox({ storage, send: server.send });
    server.dropNext(1);
    expect((await second.flush()).blocked).not.toBeNull();
    expect(second.entries()).toHaveLength(1);

    // Reload, reconnect again: the same body is resent and replayed.
    const third = new ShowOutbox({ storage, send: server.send });
    const result = await third.flush();
    expect(result.blocked).toBeNull();
    expect(result.sent[0].result).toEqual({ transactionId: 'tx-1', replayed: true });
    expect(third.entries()).toHaveLength(0);

    expect(server.purchases.size).toBe(1);
    expect(new Set(server.bodies)).toEqual(new Set([JSON.stringify(acceptBody)]));
  });

  it('keeps the order and sets a refused entry aside so the rest go through', async () => {
    const storage = memoryStorage();
    const sent: string[] = [];
    const outbox = new ShowOutbox({
      storage,
      send: async (op) => {
        sent.push(op.kind);
        if (op.kind === 'decline')
          throw new ShowApiError('Decided', 409, 'offer_already_decided', null);
        return null;
      },
    });
    outbox.enqueue({
      kind: 'put-session',
      sessionId: 's',
      body: { name: 'Show', budgetCents: 30_000 },
    });
    outbox.enqueue({ kind: 'decline', sessionId: 's', offerId: 'o', reason: null });
    outbox.enqueue({ kind: 'delete-item', sessionId: 's', itemId: 'a' });
    const result = await outbox.flush();
    expect(sent).toEqual(['put-session', 'decline', 'delete-item']);
    expect(result.failed.map((failure) => failure.code)).toEqual(['offer_already_decided']);
    expect(outbox.failures()).toHaveLength(1);
    expect(outbox.entries()).toHaveLength(0);
  });

  it('replaces an untried write to the same record at the tail only', () => {
    const outbox = new ShowOutbox({ storage: memoryStorage(), send: async () => null });
    const item = (askCents: number | null): OutboxOp => ({
      kind: 'put-item',
      sessionId: 's',
      itemId: 'a',
      body: {
        game: 'pokemon',
        cardId: 'swsh7-215',
        cardName: 'Umbreon VMAX',
        condition: 'NM',
        quantity: 1,
        askCents,
        reference: { unitCents: null, receipt: null, unknownReason: 'No price is known.' },
      },
    });
    outbox.enqueue(item(100));
    outbox.enqueue(item(200));
    expect(outbox.entries()).toHaveLength(1);
    expect((outbox.entries()[0].op as Extract<OutboxOp, { kind: 'put-item' }>).body.askCents).toBe(
      200
    );
    outbox.enqueue({
      kind: 'put-offer',
      sessionId: 's',
      offerId: 'o',
      body: { itemIds: ['a'], cashCents: 9_000 },
    });
    outbox.enqueue(item(300));
    // The offer depends on the first write, so the later one is appended.
    expect(outbox.entries().map((entry) => entry.op.kind)).toEqual([
      'put-item',
      'put-offer',
      'put-item',
    ]);
  });

  it('keeps working in memory when storage refuses writes', async () => {
    const outbox = new ShowOutbox({
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      },
      send: async () => null,
    });
    outbox.enqueue({ kind: 'undo', transactionId: 'tx-1' });
    expect(outbox.persistent).toBe(false);
    expect((await outbox.flush()).sent).toHaveLength(1);
  });
});
