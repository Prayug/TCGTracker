/**
 * An in-memory server that follows the vault contract closely enough to test
 * the client: per-account versions, per-device sequence numbers, idempotent
 * replay by mutation id, conflicts on lots another device changed, tombstones
 * and whole-mutation undo. Lot changes go through the shared reducer, the
 * same one the real server uses.
 */
import { applyVaultOperation, operationLotId } from '@tcgtracker/shared';
import type {
  VaultConflict,
  VaultLot,
  VaultLotListResponse,
  VaultMutation,
  VaultMutationBatchRequest,
  VaultMutationBatchResponse,
  VaultMutationResult,
} from '@tcgtracker/shared';
import type { VaultSyncApi } from '../vaultClient';

interface Account {
  version: number;
  lots: Map<string, VaultLot>;
  changedBy: Map<string, string>;
  deviceSeq: Map<string, number>;
  outcomes: Map<string, VaultMutationResult>;
  before: Map<string, Map<string, VaultLot | null>>;
  undone: Set<string>;
}

export class FakeVaultServer {
  private accounts = new Map<string, Account>();
  epoch = 'epoch-1';
  /** Mutation ids in the order they changed the account. */
  appliedLog: string[] = [];

  private account(user: string): Account {
    let a = this.accounts.get(user);
    if (!a) {
      a = {
        version: 0,
        lots: new Map(),
        changedBy: new Map(),
        deviceSeq: new Map(),
        outcomes: new Map(),
        before: new Map(),
        undone: new Set(),
      };
      this.accounts.set(user, a);
    }
    return a;
  }

  lots(user: string): VaultLot[] {
    return [...this.account(user).lots.values()].map((l) => structuredClone(l));
  }

  lot(user: string, lotId: string): VaultLot | undefined {
    return this.lots(user).find((l) => l.lotId === lotId);
  }

  version(user: string): number {
    return this.account(user).version;
  }

  private applyOne(a: Account, m: VaultMutation): VaultMutationResult {
    const stored = a.outcomes.get(m.mutationId);
    if (stored) return { ...stored, replayed: true } as VaultMutationResult;
    const expectedSeq = (a.deviceSeq.get(m.deviceId) ?? 0) + 1;
    if (m.seq !== expectedSeq) {
      return {
        mutationId: m.mutationId,
        status: 'rejected',
        code: m.seq > expectedSeq ? 'out_of_order' : 'sequence_reused',
        message: `Expected seq ${expectedSeq}.`,
        retryable: m.seq > expectedSeq,
        expectedSeq,
        serverVersion: a.version,
      };
    }
    if (m.baseVersion > a.version) {
      return {
        mutationId: m.mutationId,
        status: 'rejected',
        code: 'base_version_ahead',
        message: 'The account was restored.',
        retryable: false,
        serverVersion: a.version,
      };
    }
    a.deviceSeq.set(m.deviceId, m.seq);
    const version = a.version + 1;
    const now = new Date(Date.UTC(2026, 0, 1, 0, 0, version)).toISOString();
    const work = new Map(a.lots);
    const before = new Map<string, VaultLot | null>();
    const conflicts: VaultConflict[] = [];

    m.ops.forEach((op, opIndex) => {
      if (op.type === 'mutation.undo') {
        const images = a.before.get(op.mutationId);
        if (!images || a.undone.has(op.mutationId)) {
          conflicts.push({
            code: images ? 'undo_already_undone' : 'undo_target_not_found',
            opIndex,
            lotId: null,
            message: 'Nothing to undo.',
            serverLot: null,
          });
          return;
        }
        for (const [lotId, image] of images) {
          before.set(lotId, work.get(lotId) ?? null);
          if (image === null) {
            const current = work.get(lotId);
            if (current) work.set(lotId, { ...current, deletedAt: now, version, updatedAt: now });
          } else work.set(lotId, { ...image, version, updatedAt: now });
        }
        a.undone.add(op.mutationId);
        return;
      }
      const lotId = operationLotId(op) as string;
      const current = work.get(lotId) ?? null;
      const committed = a.lots.get(lotId);
      if (
        committed &&
        op.type !== 'lot.create' &&
        committed.version > m.baseVersion &&
        a.changedBy.get(lotId) !== m.deviceId
      ) {
        conflicts.push({
          code: committed.deletedAt ? 'lot_deleted' : 'lot_changed',
          opIndex,
          lotId,
          message: 'Another device changed this lot.',
          serverLot: structuredClone(committed),
        });
        return;
      }
      if (op.type === 'lot.delete' && current && current.game !== op.game) {
        conflicts.push({
          code: 'scope_mismatch',
          opIndex,
          lotId,
          message: 'Wrong game.',
          serverLot: structuredClone(current),
        });
        return;
      }
      const outcome = applyVaultOperation(current, op, { version, now });
      if (!outcome.ok) {
        conflicts.push({
          code: outcome.code,
          opIndex,
          lotId,
          message: outcome.message,
          serverLot: current ? structuredClone(current) : null,
        });
        return;
      }
      if (!before.has(lotId)) before.set(lotId, current);
      work.set(lotId, outcome.lot);
    });

    let result: VaultMutationResult;
    if (conflicts.length > 0) {
      result = { mutationId: m.mutationId, status: 'conflict', replayed: false, conflicts };
    } else {
      a.lots = work;
      a.version = version;
      for (const lotId of before.keys()) a.changedBy.set(lotId, m.deviceId);
      a.before.set(m.mutationId, before);
      this.appliedLog.push(m.mutationId);
      result = {
        mutationId: m.mutationId,
        status: 'applied',
        replayed: false,
        version,
        lots: [...before.keys()].map((id) => structuredClone(work.get(id) as VaultLot)),
      };
    }
    a.outcomes.set(m.mutationId, result);
    return result;
  }

  send(user: string, request: VaultMutationBatchRequest): VaultMutationBatchResponse {
    const a = this.account(user);
    const results: VaultMutationResult[] = [];
    for (const m of structuredClone(request.mutations)) {
      const result = this.applyOne(a, m);
      results.push(result);
      if (result.status === 'rejected') break;
    }
    return {
      contractVersion: 1,
      epoch: this.epoch,
      version: a.version,
      dryRun: false,
      results: structuredClone(results),
    };
  }

  list(user: string, query: { since?: number }): VaultLotListResponse {
    const a = this.account(user);
    const since = query.since ?? null;
    return {
      contractVersion: 1,
      epoch: this.epoch,
      version: a.version,
      game: null,
      since,
      resyncRequired: since !== null && since > a.version,
      lots: this.lots(user)
        .filter((l) => since === null || l.version > since)
        .sort((x, y) => x.version - y.version),
      nextCursor: null,
    };
  }

  /**
   * The connection one device has to the server. `online = false` fails every
   * call; `loseNextAck` lets the next write reach the server and then drops
   * the answer.
   */
  connect(
    user: () => string
  ): VaultSyncApi & { online: boolean; loseNextAck: boolean; sends: number } {
    const send = (request: VaultMutationBatchRequest) => this.send(user(), request);
    const list = (query: { since?: number }) => this.list(user(), query);
    const link = {
      online: true,
      loseNextAck: false,
      sends: 0,
      async sendMutations(request: VaultMutationBatchRequest) {
        if (!link.online) throw new Error('Network Error');
        link.sends += 1;
        const response = send(request);
        if (link.loseNextAck) {
          link.loseNextAck = false;
          throw new Error('Network Error');
        }
        return response;
      },
      async fetchLots(query: { since?: number }) {
        if (!link.online) throw new Error('Network Error');
        return list(query);
      },
    };
    return link;
  }
}

export function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}
