import type { show } from '@tcgtracker/shared';
import { ShowApiError } from './showApi';

/**
 * Writes made at a table wait here until the venue Wi-Fi lets them through.
 *
 * Every write is safe to send twice: sessions, stack items and offers use
 * device-minted ids, and a purchase carries one idempotency key minted when
 * the collector confirmed it. The accept body is stored whole and resent byte
 * for byte, because the server refuses a reused key with a different body.
 * Entries are sent strictly in order; a lost connection stops the queue and a
 * refusal sets that entry aside so the rest can go through.
 */

export type OutboxOp =
  | { kind: 'put-session'; sessionId: string; body: show.ShowSessionInput }
  | { kind: 'put-item'; sessionId: string; itemId: string; body: show.ShowStackItemInput }
  | { kind: 'delete-item'; sessionId: string; itemId: string }
  | { kind: 'put-offer'; sessionId: string; offerId: string; body: show.ShowOfferInput }
  | { kind: 'decline'; sessionId: string; offerId: string; reason: string | null }
  | { kind: 'accept'; sessionId: string; offerId: string; body: show.ShowAcceptRequest }
  | { kind: 'undo'; transactionId: string };

export interface OutboxEntry {
  id: string;
  op: OutboxOp;
  attempts: number;
  lastError: string | null;
  queuedAt: string;
}

export interface OutboxFailure {
  entry: OutboxEntry;
  message: string;
  code: string;
  status: number | null;
}

export interface OutboxStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type OutboxSender = (op: OutboxOp) => Promise<unknown>;

export interface FlushResult {
  sent: Array<{ entry: OutboxEntry; result: unknown }>;
  failed: OutboxFailure[];
  /** Set when a lost connection, a busy server or an ended sign-in stopped the queue. */
  blocked: ShowApiError | null;
}

export const OUTBOX_KEY = 'tcg.show.outbox.v1';

/** Entries that describe the same record. A newer one replaces an unsent older one at the tail. */
function recordKey(op: OutboxOp): string | null {
  switch (op.kind) {
    case 'put-session':
      return `session:${op.sessionId}`;
    case 'put-item':
    case 'delete-item':
      return `item:${op.sessionId}/${op.itemId}`;
    case 'put-offer':
      return `offer:${op.sessionId}/${op.offerId}`;
    default:
      return null;
  }
}

interface Persisted {
  version: 1;
  entries: OutboxEntry[];
  failures: OutboxFailure[];
  seq: number;
}

export class ShowOutbox {
  private state: Persisted;
  private flushing: Promise<FlushResult> | null = null;
  /** False when storage refused a write (private mode, quota): the queue then lives in memory. */
  persistent = true;

  constructor(
    private readonly options: {
      storage: OutboxStorage;
      send: OutboxSender;
      key?: string;
      now?: () => Date;
    }
  ) {
    this.state = this.load();
  }

  private get key(): string {
    return this.options.key ?? OUTBOX_KEY;
  }

  private load(): Persisted {
    try {
      const raw = this.options.storage.getItem(this.key);
      const parsed = raw ? (JSON.parse(raw) as Persisted) : null;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) return parsed;
    } catch {
      // An unreadable queue is treated as empty rather than blocking the page.
    }
    return { version: 1, entries: [], failures: [], seq: 0 };
  }

  private save(): void {
    try {
      this.options.storage.setItem(this.key, JSON.stringify(this.state));
      this.persistent = true;
    } catch {
      this.persistent = false;
    }
  }

  entries(): OutboxEntry[] {
    return this.state.entries.map((entry) => ({ ...entry }));
  }

  failures(): OutboxFailure[] {
    return this.state.failures.slice();
  }

  pendingAccept(offerId: string): OutboxEntry | null {
    return (
      this.state.entries.find(
        (entry) => entry.op.kind === 'accept' && entry.op.offerId === offerId
      ) ?? null
    );
  }

  enqueue(op: OutboxOp): OutboxEntry {
    const now = (this.options.now ?? (() => new Date()))();
    this.state.seq += 1;
    const entry: OutboxEntry = {
      id: `op-${this.state.seq}`,
      op,
      attempts: 0,
      lastError: null,
      queuedAt: now.toISOString(),
    };
    const key = recordKey(op);
    const tail = this.state.entries[this.state.entries.length - 1];
    // Only the tail is replaced, and only while it has never been tried: an
    // earlier entry may be one a later write depends on, and a tried one may
    // already have reached the server.
    if (key && tail && !this.flushing && tail.attempts === 0 && recordKey(tail.op) === key) {
      this.state.entries[this.state.entries.length - 1] = entry;
    } else {
      this.state.entries.push(entry);
    }
    this.save();
    return entry;
  }

  dismissFailure(entryId: string): void {
    this.state.failures = this.state.failures.filter((failure) => failure.entry.id !== entryId);
    this.save();
  }

  /** Send everything queued, in order. Concurrent calls share one pass. */
  flush(): Promise<FlushResult> {
    if (!this.flushing) {
      this.flushing = this.run().finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async run(): Promise<FlushResult> {
    const out: FlushResult = { sent: [], failed: [], blocked: null };
    while (this.state.entries.length > 0) {
      const entry = this.state.entries[0];
      entry.attempts += 1;
      this.save();
      try {
        const result = await this.options.send(entry.op);
        this.state.entries.shift();
        this.save();
        out.sent.push({ entry, result });
      } catch (error) {
        // A signed-out session is not a refusal: a purchase set aside here would
        // never be recorded, so it waits for the collector to sign in again.
        if (error instanceof ShowApiError && (error.retryable || error.needsSignIn)) {
          entry.lastError = error.message;
          this.save();
          out.blocked = error;
          return out;
        }
        const failure: OutboxFailure = {
          entry,
          message: error instanceof Error ? error.message : 'The server refused this change.',
          code: error instanceof ShowApiError ? error.code : 'internal_error',
          status: error instanceof ShowApiError ? error.status : null,
        };
        this.state.entries.shift();
        this.state.failures.push(failure);
        this.save();
        out.failed.push(failure);
      }
    }
    return out;
  }
}
