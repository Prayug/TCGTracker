import { describe, expect, it } from 'vitest';
import type { show } from '@tcgtracker/shared';
import { ShowOutbox, type OutboxOp, type OutboxStorage } from '../outbox';
import { ShowApiError } from '../showApi';
import {
  budgetWithWaiting,
  queuedPurchaseIds,
  stillOnTable,
  waitingPurchases,
} from '../tableModel';
import { showStorageKeys } from '../useShowTable';

function memoryStorage(): OutboxStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

const line = (itemId: string) => ({ itemId, quantity: 1 }) as show.ShowStackRecord;

function offer(
  offerId: string,
  itemIds: string[],
  status: show.ShowOfferStatus,
  cashCents = 9_000
): show.ShowOffer {
  return {
    offerId,
    sessionId: 's',
    status,
    lines: itemIds.map(line),
    tradeLines: [],
    cashCents,
    tradeCreditCents: 0,
    totalCents: cashCents,
    tradePercentPpm: null,
    note: null,
    declineReason: null,
    transactionId: status === 'accepted' ? 'tx' : null,
    createdAt: '2026-12-18T17:00:00.000Z',
    updatedAt: '2026-12-18T17:00:00.000Z',
    decidedAt: null,
  };
}

const stack = ['a', 'b', 'c', 'd'].map((itemId) => ({ itemId }));
const accept = (offerId: string): OutboxOp => ({
  kind: 'accept',
  sessionId: 's',
  offerId,
  body: { confirm: true, idempotencyKey: `buy-${offerId}-0001` },
});

describe('the table after a purchase', () => {
  it('takes bought cards off the table, so the next pile cannot count or buy them again', () => {
    const offers = [offer('o1', ['a', 'b', 'c'], 'accepted'), offer('o0', ['d'], 'declined')];
    expect(stillOnTable(stack, offers, new Set()).map((item) => item.itemId)).toEqual(['d']);
  });

  it('puts the cards back when the purchase is undone', () => {
    const offers = [offer('o1', ['a', 'b', 'c'], 'undone')];
    expect(stillOnTable(stack, offers, new Set())).toHaveLength(4);
  });

  it('treats a purchase waiting for a signal as bought, and counts its cash against the budget', () => {
    const offers = [offer('o1', ['a', 'b', 'c'], 'draft')];
    const queued = queuedPurchaseIds([
      { id: 'op-1', op: accept('o1'), attempts: 1, lastError: 'No connection', queuedAt: 'x' },
    ]);
    expect(stillOnTable(stack, offers, queued).map((item) => item.itemId)).toEqual(['d']);
    const waiting = waitingPurchases(offers, queued);
    expect(waiting).toEqual([{ offerId: 'o1', copies: 3, cashCents: 9_000, tradeCreditCents: 0 }]);
    // The brief's numbers: a $300 budget and a $90 bundle waiting to be recorded.
    const budget = budgetWithWaiting(
      { budgetCents: 30_000, spentCents: 0, leftCents: 30_000, overCents: 0 },
      waiting[0].cashCents
    );
    expect(budget).toMatchObject({ leftCents: 21_000, spentCents: 9_000, overCents: 0 });
    // Once the server confirms it, it is no longer "waiting" and is not counted twice.
    expect(waitingPurchases([offer('o1', ['a', 'b', 'c'], 'accepted')], queued)).toEqual([]);
  });
});

describe('the outbox when the sign-in ends', () => {
  it('keeps a queued purchase through a 401 and sends the identical body after signing in again', async () => {
    const storage = memoryStorage();
    const bodies: string[] = [];
    let signedIn = false;
    const send = async (op: OutboxOp) => {
      if (op.kind === 'accept') bodies.push(JSON.stringify(op.body));
      if (!signedIn) throw new ShowApiError('Sign in again', 401, 'internal_error', null);
      return { ok: true };
    };
    const outbox = new ShowOutbox({ storage, send });
    outbox.enqueue(accept('o1'));
    const first = await outbox.flush();
    expect(first.blocked?.needsSignIn).toBe(true);
    expect(first.failed).toEqual([]);
    expect(outbox.entries()).toHaveLength(1);
    signedIn = true;
    const second = await new ShowOutbox({ storage, send }).flush();
    expect(second.sent).toHaveLength(1);
    expect(new Set(bodies).size).toBe(1);
  });

  it('waits out a rate limit or a timeout instead of setting the purchase aside', async () => {
    for (const status of [408, 429]) {
      const outbox = new ShowOutbox({
        storage: memoryStorage(),
        send: async () => {
          throw new ShowApiError('Slow down', status, 'internal_error', null);
        },
      });
      outbox.enqueue(accept('o1'));
      const result = await outbox.flush();
      expect(result.blocked?.status).toBe(status);
      expect(outbox.failures()).toEqual([]);
      expect(outbox.entries()).toHaveLength(1);
    }
  });

  it('keeps each account on a shared device to its own outbox and table', () => {
    const storage = memoryStorage();
    const alice = showStorageKeys(1);
    const bob = showStorageKeys(2);
    expect(alice.outbox).not.toBe(bob.outbox);
    expect(alice.mirror).not.toBe(bob.mirror);
    new ShowOutbox({ storage, send: async () => null, key: alice.outbox }).enqueue(accept('o1'));
    // Bob signing in on the same phone sees, and would send, nothing of Alice's.
    expect(new ShowOutbox({ storage, send: async () => null, key: bob.outbox }).entries()).toEqual(
      []
    );
    expect(
      new ShowOutbox({ storage, send: async () => null, key: alice.outbox }).entries()
    ).toHaveLength(1);
  });
});
