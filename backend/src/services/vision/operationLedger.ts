/**
 * Remembers what happened to each identify or grade operation.
 *
 * The browser gives every user action an operation id and reuses it when it
 * retries. The ledger lets the API answer "did that already run?" so a retry
 * returns the first result instead of running twice, and lets an interrupted
 * operation be resumed from the photos the server already holds, without the
 * browser uploading them again.
 */

export type OperationKind = 'identify' | 'grade';

export interface OperationResponse {
  status: number;
  body: Record<string, unknown>;
}

interface Base {
  kind: OperationKind;
  /** Hash of what was asked. The same id with a different request is refused. */
  fingerprint: string;
  /** The signed-in account that started it, or null for a guest. */
  owner: string | null;
  touchedAt: number;
}

export type OperationEntry<Payload> =
  /** In flight. A repeat waits for the same promise. */
  | (Base & { state: 'running'; promise: Promise<OperationResponse> })
  /** Finished with an answer that will not change (a result or a definite refusal). */
  | (Base & { state: 'settled'; response: OperationResponse })
  /**
   * The vision service did not give a definite answer (offline, timed out).
   * The request is kept so it can be sent again on demand.
   */
  | (Base & { state: 'interrupted'; response: OperationResponse; payload: Payload });

export interface OperationLedgerOptions {
  now: () => number;
  /** How long a finished or interrupted operation is remembered. */
  ttlMs: number;
  maxEntries: number;
  /** Interrupted operations hold photos in memory; keep only a few. */
  maxInterrupted: number;
}

export const LEDGER_DEFAULTS: Omit<OperationLedgerOptions, 'now'> = {
  ttlMs: 15 * 60 * 1000,
  maxEntries: 200,
  maxInterrupted: 6,
};

export class OperationLedger<Payload> {
  private readonly entries = new Map<string, OperationEntry<Payload>>();
  private readonly options: OperationLedgerOptions;

  constructor(options: Partial<OperationLedgerOptions> = {}) {
    this.options = { ...LEDGER_DEFAULTS, now: Date.now, ...options };
  }

  get(id: string): OperationEntry<Payload> | undefined {
    this.prune();
    return this.entries.get(id);
  }

  begin(
    id: string,
    kind: OperationKind,
    fingerprint: string,
    promise: Promise<OperationResponse>,
    owner: string | null = null
  ): void {
    this.entries.delete(id);
    this.entries.set(id, {
      state: 'running',
      kind,
      fingerprint,
      owner,
      promise,
      touchedAt: this.options.now(),
    });
  }

  settle(id: string, response: OperationResponse): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    this.entries.set(id, {
      state: 'settled',
      kind: entry.kind,
      fingerprint: entry.fingerprint,
      owner: entry.owner,
      response,
      touchedAt: this.options.now(),
    });
    this.prune();
  }

  interrupt(id: string, response: OperationResponse, payload: Payload): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    this.entries.set(id, {
      state: 'interrupted',
      kind: entry.kind,
      fingerprint: entry.fingerprint,
      owner: entry.owner,
      response,
      payload,
      touchedAt: this.options.now(),
    });
    this.prune();
  }

  forget(id: string): void {
    this.entries.delete(id);
  }

  size(): number {
    return this.entries.size;
  }

  private prune(): void {
    const now = this.options.now();
    for (const [id, entry] of this.entries) {
      if (entry.state !== 'running' && now - entry.touchedAt >= this.options.ttlMs) {
        this.entries.delete(id);
      }
    }
    // Map iteration is insertion order, so the first match is the oldest.
    const drop = (match: (entry: OperationEntry<Payload>) => boolean, excess: number): void => {
      for (const [id, entry] of this.entries) {
        if (excess <= 0) return;
        if (match(entry)) {
          this.entries.delete(id);
          excess -= 1;
        }
      }
    };
    let interrupted = 0;
    for (const entry of this.entries.values()) if (entry.state === 'interrupted') interrupted += 1;
    drop((entry) => entry.state === 'interrupted', interrupted - this.options.maxInterrupted);
    drop((entry) => entry.state !== 'running', this.entries.size - this.options.maxEntries);
  }
}
