import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { show, type pricing } from '@tcgtracker/shared';
import { fetchCardQuote, isAmbiguousQuote } from '../card-research/quote';
import { OUTBOX_KEY, ShowOutbox, type OutboxOp, type OutboxStorage } from './outbox';
import { ShowApiError, mintId, showApi } from './showApi';
import type { ShowSearchHit } from './searchAdapter';
import { budgetWithWaiting, queuedPurchaseIds, stillOnTable, waitingPurchases } from './tableModel';

/**
 * The table as this device knows it. Writes go to the outbox first and the
 * mirror changes at once, so the page keeps working with no signal; once the
 * queue is empty the server's state replaces the mirror.
 */

export type Budget = {
  budgetCents: number;
  spentCents: number;
  leftCents: number;
  overCents: number;
};

export interface TableItem extends show.ShowStackItem {
  source: show.ShowItemSource;
  card: Record<string, unknown> | null;
}

export interface TableMirror {
  version: 1;
  sessionId: string | null;
  session: show.ShowSessionInput | null;
  stack: TableItem[];
  offers: show.ShowOffer[];
  transactions: show.ShowTransaction[];
  budget: Budget | null;
  /** Full receipts for prints priced on this device, by item. */
  receipts: Record<string, pricing.QuoteReceipt>;
  syncedAt: string | null;
}

const MIRROR_KEY = 'tcg.show.table.v1';

/**
 * Each account keeps its own table and outbox on a shared device: a purchase
 * queued by one collector must never be sent with another collector's sign-in.
 */
export function showStorageKeys(userId: number): { mirror: string; outbox: string } {
  return { mirror: `${MIRROR_KEY}:u${userId}`, outbox: `${OUTBOX_KEY}:u${userId}` };
}

const EMPTY: TableMirror = {
  version: 1,
  sessionId: null,
  session: null,
  stack: [],
  offers: [],
  transactions: [],
  budget: null,
  receipts: {},
  syncedAt: null,
};

function browserStorage(): OutboxStorage {
  return {
    getItem: (key) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => localStorage.setItem(key, value),
  };
}

function readMirror(storage: OutboxStorage, key: string): TableMirror {
  try {
    const raw = storage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as TableMirror) : null;
    if (parsed?.version === 1) return { ...EMPTY, ...parsed };
  } catch {
    // Unreadable: start clean.
  }
  return EMPTY;
}

export function sendShowOp(op: OutboxOp): Promise<unknown> {
  switch (op.kind) {
    case 'put-session':
      return showApi.putSession(op.sessionId, op.body);
    case 'put-item':
      return showApi.putItem(op.sessionId, op.itemId, op.body);
    case 'delete-item':
      return showApi.deleteItem(op.sessionId, op.itemId);
    case 'put-offer':
      return showApi.putOffer(op.sessionId, op.offerId, op.body);
    case 'decline':
      return showApi.decline(op.sessionId, op.offerId, op.reason);
    case 'accept':
      return showApi.accept(op.sessionId, op.offerId, op.body);
    case 'undo':
      return showApi.undo(op.transactionId);
  }
}

function itemInput(item: TableItem): show.ShowStackItemInput {
  return {
    game: item.game,
    cardId: item.cardId,
    cardName: item.cardName,
    variant: item.variant,
    condition: item.condition,
    quantity: item.quantity,
    askCents: item.askCents,
    reference: item.reference,
    unknownTreatment: item.reference.unitCents == null ? item.unknownTreatment : null,
    source: item.source,
    card: item.card,
  };
}

export type SyncState = 'synced' | 'pending' | 'offline' | 'sign-in' | 'attention';

/** The table of one signed-in collector. Mount it again (a React key) when the account changes. */
export function useShowTable(userId: number) {
  const storage = useMemo(browserStorage, []);
  const keys = useMemo(() => showStorageKeys(userId), [userId]);
  const [mirror, setMirror] = useState<TableMirror>(() => readMirror(storage, keys.mirror));
  const mirrorRef = useRef(mirror);
  const [queued, setQueued] = useState(0);
  const [queuedOffers, setQueuedOffers] = useState<string[]>([]);
  const [failures, setFailures] = useState<string[]>([]);
  const [signedOut, setSignedOut] = useState(false);
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const outbox = useMemo(
    () => new ShowOutbox({ storage, send: sendShowOp, key: keys.outbox }),
    [storage, keys.outbox]
  );
  // Bumped by every local write and every refresh: a server answer that left
  // before either is older than what the device shows and must not replace it.
  const writes = useRef(0);
  const refreshes = useRef(0);

  const noteQueue = useCallback(() => {
    const entries = outbox.entries();
    setQueued(entries.length);
    setQueuedOffers([...queuedPurchaseIds(entries)].sort());
  }, [outbox]);

  const commit = useCallback(
    (next: TableMirror) => {
      mirrorRef.current = next;
      setMirror(next);
      try {
        storage.setItem(keys.mirror, JSON.stringify(next));
      } catch {
        // Private mode or a full disk: the table still works for this visit.
      }
    },
    [storage, keys.mirror]
  );

  const adopt = useCallback(
    (state: show.ShowSessionState) => {
      const current = mirrorRef.current;
      if (current.sessionId !== state.session.sessionId) return;
      commit({
        ...current,
        session: {
          name: state.session.name,
          game: state.session.game,
          budgetCents: state.session.budgetCents,
          settings: state.session.settings,
          prep: state.session.prep,
        },
        stack: state.stack.map((record) => ({ ...record })),
        offers: state.offers,
        transactions: state.transactions,
        budget: state.budget,
        syncedAt: new Date().toISOString(),
      });
    },
    [commit]
  );

  const refresh = useCallback(async () => {
    const id = mirrorRef.current.sessionId;
    if (!id || outbox.entries().length > 0) return;
    const asked = { writes: writes.current, refresh: (refreshes.current += 1) };
    try {
      const state = await showApi.getSession(id);
      setOnline(true);
      if (
        asked.writes !== writes.current ||
        asked.refresh !== refreshes.current ||
        outbox.entries().length > 0
      )
        return;
      adopt(state);
    } catch (error) {
      if (error instanceof ShowApiError && error.retryable) setOnline(false);
      if (error instanceof ShowApiError && error.needsSignIn) setSignedOut(true);
    }
  }, [adopt, outbox]);

  const flush = useCallback(async () => {
    const result = await outbox.flush();
    noteQueue();
    setFailures(outbox.failures().map((failure) => failure.message));
    setOnline(!result.blocked || result.blocked.status != null);
    setSignedOut(result.blocked?.needsSignIn ?? false);
    if (!result.blocked) await refresh();
    return result;
  }, [noteQueue, outbox, refresh]);

  /** Every local write goes through here, so a slower server answer cannot undo it. */
  const queue = useCallback(
    (op: OutboxOp) => {
      writes.current += 1;
      outbox.enqueue(op);
      noteQueue();
    },
    [noteQueue, outbox]
  );

  const enqueue = useCallback(
    (op: OutboxOp) => {
      queue(op);
      void flush();
    },
    [flush, queue]
  );

  useEffect(() => {
    noteQueue();
    void flush();
    const back = () => {
      setOnline(true);
      void flush();
    };
    const gone = () => setOnline(false);
    window.addEventListener('online', back);
    window.addEventListener('offline', gone);
    const timer = window.setInterval(() => {
      if (outbox.entries().length > 0) void flush();
    }, 8_000);
    return () => {
      window.removeEventListener('online', back);
      window.removeEventListener('offline', gone);
      window.clearInterval(timer);
    };
  }, [flush, noteQueue, outbox]);

  const sessionPut = useCallback(
    (session: show.ShowSessionInput) => {
      const id = mirrorRef.current.sessionId;
      if (!id) return;
      commit({ ...mirrorRef.current, session });
      enqueue({ kind: 'put-session', sessionId: id, body: session });
    },
    [commit, enqueue]
  );

  const startSession = useCallback(
    (input: show.ShowSessionInput) => {
      const sessionId = mintId('show');
      commit({ ...EMPTY, sessionId, session: input });
      enqueue({ kind: 'put-session', sessionId, body: input });
    },
    [commit, enqueue]
  );

  const updateSettings = useCallback(
    (patch: Partial<show.ShowSettings>) => {
      const session = mirrorRef.current.session;
      if (!session) return;
      sessionPut({ ...session, settings: { ...(session.settings ?? {}), ...patch } });
    },
    [sessionPut]
  );

  const putItem = useCallback(
    (item: TableItem) => {
      const current = mirrorRef.current;
      if (!current.sessionId) return;
      const exists = current.stack.some((entry) => entry.itemId === item.itemId);
      commit({
        ...current,
        stack: exists
          ? current.stack.map((entry) => (entry.itemId === item.itemId ? item : entry))
          : [...current.stack, item],
      });
      enqueue({
        kind: 'put-item',
        sessionId: current.sessionId,
        itemId: item.itemId,
        body: itemInput(item),
      });
    },
    [commit, enqueue]
  );

  /** Prices the print from /api/quotes; with no signal it goes on the stack as unknown. */
  const addHit = useCallback(
    async (hit: ShowSearchHit, source: show.ShowItemSource = 'search') => {
      const itemId = mintId('item');
      let reference: show.ShowReference = {
        unitCents: null,
        receipt: null,
        unknownReason: 'No connection: the price could not be loaded.',
      };
      let variant: string | null = null;
      let receipt: pricing.QuoteReceipt | null = null;
      try {
        const quote = await fetchCardQuote(hit.cardId, { game: hit.game });
        if (quote && !isAmbiguousQuote(quote)) {
          reference = show.referenceFromQuote(quote.quote);
          receipt = quote.receipt;
          const finish = quote.quote.identity.finish;
          variant =
            quote.finishes.find((entry) => entry.finish.toLowerCase() === finish)?.variantKey ??
            null;
        } else if (quote) {
          reference = {
            unitCents: null,
            receipt: null,
            unknownReason: 'Several printings share this number. Pick the exact print.',
          };
        } else {
          reference = { unitCents: null, receipt: null, unknownReason: 'No price is on file.' };
        }
      } catch {
        // Keep the unknown reference above: an unknown is never a zero.
      }
      const item: TableItem = {
        itemId,
        game: hit.game,
        cardId: hit.cardId,
        cardName: hit.name,
        variant,
        condition: 'NM',
        quantity: 1,
        askCents: null,
        reference,
        unknownTreatment: null,
        source,
        card: {
          name: hit.name,
          number: hit.number,
          setName: hit.setName,
          set: { id: hit.setId, name: hit.setName },
          images: hit.images,
          language: hit.language,
        },
      };
      if (receipt) {
        const current = mirrorRef.current;
        commit({ ...current, receipts: { ...current.receipts, [itemId]: receipt } });
      }
      putItem(item);
      return item;
    },
    [commit, putItem]
  );

  const removeItem = useCallback(
    (itemId: string) => {
      const current = mirrorRef.current;
      if (!current.sessionId) return;
      commit({ ...current, stack: current.stack.filter((item) => item.itemId !== itemId) });
      enqueue({ kind: 'delete-item', sessionId: current.sessionId, itemId });
    },
    [commit, enqueue]
  );

  /** Saves the offer for the cards still on the table (it buys nothing) once the server has it. */
  const saveOffer = useCallback(
    async (cashCents: number) => {
      const current = mirrorRef.current;
      if (!current.sessionId) throw new Error('Start a session first.');
      const onTable = stillOnTable(
        current.stack,
        current.offers,
        queuedPurchaseIds(outbox.entries())
      );
      if (onTable.length === 0) throw new Error('There are no cards on the table to offer for.');
      const offerId = mintId('offer');
      queue({
        kind: 'put-offer',
        sessionId: current.sessionId,
        offerId,
        body: { itemIds: onTable.map((item) => item.itemId), cashCents },
      });
      const result = await flush();
      if (result.blocked) throw result.blocked;
      const failed = result.failed.find(
        (failure) => failure.entry.op.kind === 'put-offer' && failure.entry.op.offerId === offerId
      );
      if (failed) throw new Error(failed.message);
      return offerId;
    },
    [flush, outbox, queue]
  );

  const preview = useCallback((offerId: string, input: show.ShowAcceptInput) => {
    const id = mirrorRef.current.sessionId;
    if (!id) throw new Error('Start a session first.');
    return showApi.preview(id, offerId, input);
  }, []);

  /** Queues the purchase with one idempotency key; retries resend the identical body. */
  const accept = useCallback(
    async (offerId: string, input: show.ShowAcceptInput) => {
      const id = mirrorRef.current.sessionId;
      if (!id) throw new Error('Start a session first.');
      if (!outbox.pendingAccept(offerId)) {
        queue({
          kind: 'accept',
          sessionId: id,
          offerId,
          body: {
            ...input,
            confirm: true,
            idempotencyKey: mintId('buy'),
            acquiredAt: new Date().toISOString(),
          },
        });
      }
      noteQueue();
      return flush();
    },
    [flush, noteQueue, outbox, queue]
  );

  const undo = useCallback(
    (transactionId: string) => {
      enqueue({ kind: 'undo', transactionId });
    },
    [enqueue]
  );

  const decline = useCallback(
    (offerId: string, reason: string | null) => {
      const id = mirrorRef.current.sessionId;
      if (!id) return;
      enqueue({ kind: 'decline', sessionId: id, offerId, reason });
    },
    [enqueue]
  );

  const share = useCallback(async (offerId: string) => {
    const id = mirrorRef.current.sessionId;
    if (!id) throw new Error('Start a session first.');
    return showApi.share(id, offerId);
  }, []);

  const summary = useCallback(async () => {
    const id = mirrorRef.current.sessionId;
    if (!id) throw new Error('Start a session first.');
    return showApi.summary(id);
  }, []);

  const endSession = useCallback(async () => {
    const id = mirrorRef.current.sessionId;
    if (id) {
      try {
        await showApi.closeSession(id);
      } catch {
        // Closing only marks the session; the day's records are already saved.
      }
    }
    commit(EMPTY);
  }, [commit]);

  const pendingAccept = useCallback((offerId: string) => outbox.pendingAccept(offerId), [outbox]);

  const syncState: SyncState =
    failures.length > 0
      ? 'attention'
      : !online
        ? 'offline'
        : signedOut
          ? 'sign-in'
          : queued > 0
            ? 'pending'
            : 'synced';

  // Cards bought, or bought and waiting for a signal, have left the table, and
  // a purchase waiting for a signal already counts against the budget.
  const queuedSet = useMemo(() => new Set(queuedOffers), [queuedOffers]);
  const onTable = useMemo(
    () => stillOnTable(mirror.stack, mirror.offers, queuedSet),
    [mirror.stack, mirror.offers, queuedSet]
  );
  const waiting = useMemo(
    () => waitingPurchases(mirror.offers, queuedSet),
    [mirror.offers, queuedSet]
  );
  const budget = useMemo(() => {
    const base =
      mirror.budget ?? (mirror.session ? show.budgetAfter(mirror.session.budgetCents, 0) : null);
    if (!base) return null;
    return budgetWithWaiting(
      base,
      waiting.reduce((sum, purchase) => sum + purchase.cashCents, 0)
    );
  }, [mirror.budget, mirror.session, waiting]);

  return {
    mirror,
    onTable,
    waiting,
    budget,
    queued,
    failures,
    syncState,
    startSession,
    updateSettings,
    addHit,
    putItem,
    removeItem,
    saveOffer,
    preview,
    accept,
    undo,
    decline,
    share,
    summary,
    endSession,
    refresh,
    flush,
    pendingAccept,
  };
}

export type ShowTable = ReturnType<typeof useShowTable>;
