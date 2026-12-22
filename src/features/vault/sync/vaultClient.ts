/**
 * Local vault storage and account sync on the shared vault contract.
 *
 * One state per identity (guest, or one per account) is kept in local storage:
 * the lots as this device sees them, an ordered outbox of mutations not yet
 * acknowledged, conflicts the server returned, and legacy entries that could
 * not be read. The older per-game arrays (`tcg_vault_cards_<game>`) are kept
 * as a read-only projection of the open lots so existing screens keep working.
 *
 * Rules this file holds to:
 * - a change is always a named operation on a named lot; no array ever means
 *   "replace everything";
 * - a lot leaves local state only through an explicit, game-scoped delete, a
 *   server tombstone, or into the conflict list, where the collector decides;
 * - anything that cannot be decoded is kept verbatim.
 */
import {
  applyVaultOperation,
  decodeLegacyVaultEntry,
  isOpenLot,
  lotToLegacyVaultEntry,
  operationLotId,
  parseVaultMutationBatch,
  VAULT_LIMITS,
} from '@tcgtracker/shared';
import type {
  VaultConflict,
  VaultGame,
  VaultLot,
  VaultLotInput,
  VaultLotListResponse,
  VaultLotOperation,
  VaultLotPatch,
  VaultLotSaleInput,
  VaultLotLinkInput,
  VaultMutation,
  VaultMutationBatchRequest,
  VaultMutationBatchResponse,
  VaultMutationKind,
  VaultOperation,
} from '@tcgtracker/shared';

const GAMES: readonly VaultGame[] = ['pokemon', 'onepiece'];
const STATE_PREFIX = 'tcg_vault_lots_v1:';
const ACTIVE_KEY = 'tcg_vault_lots_v1_active';
const SNAPSHOT_KEY = 'tcg_vault_lots_v1_snapshots';
const LEGACY_KEY = 'tcg_vault_cards';
/** Set by the old client once it had matched its arrays with an account. */
const LEGACY_SYNCED_KEY = 'tcg_vault_synced';
const PROJECTION_KEYS: Record<VaultGame, string> = {
  pokemon: 'tcg_vault_cards_pokemon',
  onepiece: 'tcg_vault_cards_onepiece',
};
const GUEST = 'guest';
const UNDO_CAP = 10;
const SNAPSHOT_CAP = 4;
const BATCH_SIZE = 50;
/** Lots per import mutation; well inside the contract's limit per mutation. */
const IMPORT_CHUNK = Math.min(500, VAULT_LIMITS.opsPerMutation);

export interface VaultStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The two calls the sync engine makes. `portfolioApiService` implements both. */
export interface VaultSyncApi {
  sendMutations(request: VaultMutationBatchRequest): Promise<VaultMutationBatchResponse>;
  fetchLots(query: {
    since?: number;
    includeDeleted?: boolean;
    cursor?: string;
    limit?: number;
  }): Promise<VaultLotListResponse>;
}

/**
 * A change the server would not apply, a guest lot that clashes with the
 * account, or a lot from the old local arrays that the account does not hold.
 */
export interface VaultSyncConflict {
  id: string;
  at: string;
  source: 'sync' | 'guest_import' | 'rejected' | 'device_only';
  label: string | null;
  /** The mutation as it was sent, so nothing the collector entered is lost. */
  mutation: VaultMutation | null;
  conflicts: VaultConflict[];
  /** This device's copies of the lots involved, before the server's copy was adopted. */
  localLots: VaultLot[];
  message: string;
}

export interface VaultRecoveryEntry {
  game: VaultGame;
  reason: string;
  raw: unknown;
  at: string;
}

interface UndoEntry {
  mutationId: string;
  label: string | null;
  at: string;
  before: Record<string, VaultLot | null>;
  after: Record<string, string>;
}

export interface VaultLocalState {
  schema: 1;
  identity: string;
  deviceId: string;
  nextSeq: number;
  epoch: string | null;
  /** Last account version pulled from the server. Only a pull moves it. */
  version: number;
  fullPulled: boolean;
  lots: Record<string, VaultLot>;
  outbox: VaultMutation[];
  /** Lots carried over from the old local arrays whose presence on the server is not known yet. */
  unconfirmed: string[];
  conflicts: VaultSyncConflict[];
  recovery: VaultRecoveryEntry[];
  undo: UndoEntry[];
  projection: Partial<Record<VaultGame, string>>;
  guestImportDismissedFor: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface VaultSnapshot {
  reason: 'pre_migration' | 'pre_merge';
  at: string;
  identity: string;
  data: unknown;
}

export type VaultSyncPhase = 'guest' | 'synced' | 'pending' | 'error' | 'attention';

export interface VaultSyncStatus {
  phase: VaultSyncPhase;
  identity: string;
  pending: number;
  conflicts: number;
  recovery: number;
  lastSyncAt: string | null;
  lastError: string | null;
  guestImportWaiting: boolean;
}

export interface GuestImportCounts {
  new: number;
  matching: number;
  conflicting: number;
}

export interface GuestImportPreview {
  /** True when guest lots are waiting for the collector's decision. */
  waiting: boolean;
  /** False until the account's lots have been pulled once; the counts are not final before. */
  ready: boolean;
  total: number;
  games: Record<VaultGame, GuestImportCounts>;
}

export interface VaultTransactionResult {
  mutationId: string;
  lots: VaultLot[];
}

export class VaultLocalError extends Error {
  constructor(
    public code: string,
    message: string,
    public opIndex: number | null = null
  ) {
    super(message);
    this.name = 'VaultLocalError';
  }
}

export interface VaultClientOptions {
  storage: VaultStorage;
  api: VaultSyncApi;
  /** `null` for a guest, otherwise the signed-in account id. */
  getAccountId: () => string | number | null;
  now?: () => Date;
  newId?: (prefix: string) => string;
  onChange?: () => void;
}

function defaultId(prefix: string): string {
  const c = globalThis.crypto as Crypto | undefined;
  const tail =
    c && typeof c.randomUUID === 'function'
      ? c.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
  return `${prefix}-${tail}`;
}

/**
 * True when the server answered that the request itself is malformed and
 * every problem it lists is inside a mutation (axios-shaped error). Anything
 * else (offline, busy, a bad envelope) is not a verdict on the change.
 */
function refusedAsInvalid(error: unknown): boolean {
  const response = (
    error as { response?: { status?: unknown; data?: { code?: unknown; issues?: unknown } } } | null
  )?.response;
  if (!response || response.status !== 400 || response.data?.code !== 'invalid_request') {
    return false;
  }
  const issues = response.data.issues;
  return (
    Array.isArray(issues) &&
    issues.length > 0 &&
    issues.every((i) => typeof i?.path === 'string' && /^mutations\.\d+\./.test(i.path))
  );
}

function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}

/** What the collector would call "the same lot": everything but server bookkeeping. */
export function lotContentKey(lot: VaultLot): string {
  return JSON.stringify([
    lot.game,
    lot.cardId,
    lot.variant,
    lot.condition,
    lot.quantity,
    lot.cost,
    lot.acquisition,
    lot.acquiredAt,
    lot.notes,
    lot.grade,
    lot.deletedAt !== null,
    lot.extra,
    lot.links.filter((l) => l.removedAt === null).map((l) => [l.linkId, l.kind, l.ref]),
    lot.sales.map((s) => [
      s.saleId,
      s.quantity,
      s.unitPriceCents,
      s.feesCents,
      s.voidedAt !== null,
    ]),
  ]);
}

export function lotToInput(lot: VaultLot, lotId = lot.lotId): VaultLotInput {
  return {
    lotId,
    game: lot.game,
    cardId: lot.cardId,
    cardName: lot.cardName,
    variant: lot.variant,
    condition: lot.condition,
    quantity: lot.quantity,
    cost: lot.cost,
    acquisition: lot.acquisition,
    acquiredAt: lot.acquiredAt,
    notes: lot.notes,
    grade: lot.grade,
    card: lot.card,
    extra: lot.extra,
    links: lot.links
      .filter((l) => l.removedAt === null)
      .map((l) => ({ linkId: l.linkId, kind: l.kind, ref: l.ref, data: l.data })),
  };
}

/**
 * The operations that rebuild a lot the server does not hold, sales included.
 * `lot.create` starts a lot with the copies it was bought with, so sold copies
 * are added back and then sold again.
 */
function recreateOps(lot: VaultLot, lotId = lot.lotId): VaultLotOperation[] {
  const sales = lot.sales.filter((s) => s.voidedAt === null);
  const bought = lot.quantity + sales.reduce((sum, s) => sum + s.quantity, 0);
  return [
    { type: 'lot.create', lot: { ...lotToInput(lot, lotId), quantity: bought } },
    ...sales.map(
      (s): VaultLotOperation => ({
        type: 'lot.sell',
        lotId,
        sale: {
          saleId: s.saleId,
          quantity: s.quantity,
          unitPriceCents: s.unitPriceCents,
          feesCents: s.feesCents,
          soldAt: s.soldAt,
          notes: s.notes,
        },
      })
    ),
  ];
}

/** Pack per-lot groups of operations into mutations without splitting a lot. */
function packGroups(groups: VaultLotOperation[][], size: number): VaultLotOperation[][] {
  const packed: VaultLotOperation[][] = [];
  for (const group of groups) {
    const last = packed[packed.length - 1];
    if (last && last.length + group.length <= size) last.push(...group);
    else packed.push([...group]);
  }
  return packed;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * The edit that turns `current` into what a legacy-shaped entry shows. Only
 * the fields such an entry carries are compared, so sales, links, grade and
 * acquisition are never touched by it.
 */
export function patchFromLegacyEntry(current: VaultLot, incoming: VaultLotInput): VaultLotPatch {
  const patch: VaultLotPatch = {};
  if (incoming.cardId !== current.cardId) patch.cardId = incoming.cardId;
  if (incoming.cardName !== current.cardName) patch.cardName = incoming.cardName;
  if ((incoming.variant ?? null) !== current.variant && incoming.variant != null) {
    patch.variant = incoming.variant;
  }
  if (incoming.condition !== current.condition) patch.condition = incoming.condition;
  if (incoming.quantity !== current.quantity) patch.quantity = incoming.quantity;
  if (!sameJson(incoming.cost, current.cost)) patch.cost = incoming.cost;
  if ((incoming.notes ?? null) !== current.notes) patch.notes = incoming.notes ?? null;
  const acquiredAt = incoming.acquiredAt ?? null;
  if (
    acquiredAt !== null &&
    acquiredAt !== current.acquiredAt &&
    !(current.acquiredAt === null && acquiredAt === current.createdAt)
  ) {
    patch.acquiredAt = acquiredAt;
  }
  const currentCard = current.card ?? { id: current.cardId, name: current.cardName };
  if (incoming.card != null && !sameJson(incoming.card, currentCard)) patch.card = incoming.card;
  if (!sameJson(incoming.extra, current.extra)) patch.extra = incoming.extra ?? null;
  return patch;
}

function emptyCounts(): Record<VaultGame, GuestImportCounts> {
  return {
    pokemon: { new: 0, matching: 0, conflicting: 0 },
    onepiece: { new: 0, matching: 0, conflicting: 0 },
  };
}

export class VaultClient {
  private storage: VaultStorage;
  private api: VaultSyncApi;
  private getAccountId: () => string | number | null;
  private now: () => Date;
  private newId: (prefix: string) => string;
  private onChange: () => void;
  private lastProjected: Partial<Record<VaultGame, string>> = {};
  private inFlight: Promise<VaultSyncStatus> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: VaultClientOptions) {
    this.storage = options.storage;
    this.api = options.api;
    this.getAccountId = options.getAccountId;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? defaultId;
    this.onChange = options.onChange ?? (() => undefined);
  }

  /* ------------------------------------------------------------------ */
  /* State                                                                */
  /* ------------------------------------------------------------------ */

  identity(): string {
    const id = this.getAccountId();
    return id === null || id === undefined || id === '' ? GUEST : `u${id}`;
  }

  private freshState(identity: string): VaultLocalState {
    return {
      schema: 1,
      identity,
      deviceId: this.newId('d'),
      nextSeq: 1,
      epoch: null,
      version: 0,
      fullPulled: false,
      lots: {},
      outbox: [],
      unconfirmed: [],
      conflicts: [],
      recovery: [],
      undo: [],
      projection: {},
      guestImportDismissedFor: null,
      lastSyncAt: null,
      lastError: null,
    };
  }

  private read(identity: string): VaultLocalState {
    let raw: string | null = null;
    try {
      raw = this.storage.getItem(STATE_PREFIX + identity);
    } catch {
      raw = null;
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as VaultLocalState;
        if (parsed && parsed.schema === 1 && parsed.lots && Array.isArray(parsed.outbox)) {
          return { ...this.freshState(identity), ...parsed, identity };
        }
      } catch {
        /* fall through to keeping the unreadable text */
      }
      // Never overwrite a state that cannot be read: set it aside first.
      this.pushSnapshot({ reason: 'pre_migration', at: this.nowIso(), identity, data: raw });
    }
    return this.freshState(identity);
  }

  private write(state: VaultLocalState, project: boolean): void {
    if (project) {
      for (const game of GAMES) {
        const text = this.projectionText(state, game);
        state.projection[game] = hashText(text);
        this.storage.setItem(PROJECTION_KEYS[game], text);
        this.lastProjected[game] = text;
      }
      this.storage.setItem(ACTIVE_KEY, state.identity);
    }
    this.storage.setItem(STATE_PREFIX + state.identity, JSON.stringify(state));
    if (project) this.onChange();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private projectionText(state: VaultLocalState, game: VaultGame): string {
    const entries: unknown[] = Object.values(state.lots)
      .filter((lot) => lot.game === game && isOpenLot(lot))
      .map((lot) => lotToLegacyVaultEntry(lot));
    for (const item of state.recovery) if (item.game === game) entries.push(item.raw);
    return JSON.stringify(entries);
  }

  private pushSnapshot(snapshot: VaultSnapshot): void {
    try {
      const list = this.snapshots();
      list.push(snapshot);
      this.storage.setItem(SNAPSHOT_KEY, JSON.stringify(list.slice(-SNAPSHOT_CAP)));
    } catch {
      /* storage full: the data being snapshotted is still where it was */
    }
  }

  /** Recoverable copies taken before a migration or a guest merge, oldest first. */
  snapshots(): VaultSnapshot[] {
    try {
      const raw = this.storage.getItem(SNAPSHOT_KEY);
      const list = raw ? (JSON.parse(raw) as VaultSnapshot[]) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  /**
   * Make the per-game arrays match the active identity, and take in anything
   * another writer put into them. Returns the state for the active identity.
   */
  private open(): VaultLocalState {
    const identity = this.identity();
    let state = this.read(identity);
    const active = this.storage.getItem(ACTIVE_KEY);

    if (active !== null && active !== identity) {
      // The arrays show another identity's lots. They are a projection, so
      // nothing is taken from them; they are rewritten for this identity.
      this.write(state, true);
      return state;
    }

    // Reading an empty vault writes nothing.
    let dirty = false;
    let snapshotted = false;
    const adopt = (game: VaultGame, text: string | null, legacyDefault: boolean) => {
      if (text === null || text === '') {
        // Removed by another writer. The lots are still in the state; put the array back.
        if (!legacyDefault && state.projection[game] !== undefined) dirty = true;
        return;
      }
      if (!legacyDefault && this.lastProjected[game] === text) return;
      if (!legacyDefault && state.projection[game] === hashText(text)) {
        this.lastProjected[game] = text;
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        this.pushSnapshot({ reason: 'pre_migration', at: this.nowIso(), identity, data: text });
        dirty = true;
        return;
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? ((parsed as { items?: unknown; cards?: unknown }).items ??
            (parsed as { cards?: unknown }).cards)
          : null;
      if (!Array.isArray(list)) {
        this.pushSnapshot({ reason: 'pre_migration', at: this.nowIso(), identity, data: text });
        dirty = true;
        return;
      }
      if (!snapshotted && active === null && list.length > 0) {
        const data: Record<string, string | null> = {
          [LEGACY_KEY]: this.storage.getItem(LEGACY_KEY),
        };
        for (const g of GAMES) data[PROJECTION_KEYS[g]] = this.storage.getItem(PROJECTION_KEYS[g]);
        this.pushSnapshot({ reason: 'pre_migration', at: this.nowIso(), identity, data });
        snapshotted = true;
      }
      state = this.adoptEntries(state, list, game, active === null || !state.fullPulled);
      dirty = true;
    };

    for (const game of GAMES) adopt(game, this.storage.getItem(PROJECTION_KEYS[game]), false);
    const legacy = this.storage.getItem(LEGACY_KEY);
    if (legacy !== null) {
      adopt('pokemon', legacy, true);
      this.storage.removeItem(LEGACY_KEY);
      dirty = true;
    }
    if (dirty) this.write(state, true);
    return state;
  }

  /**
   * Take legacy-shaped entries into the state: a new id is a new lot, a known
   * id is an edit of the fields the entry carries, an id that is absent is
   * left alone, and an entry that cannot be decoded is kept verbatim.
   */
  private adoptEntries(
    state: VaultLocalState,
    list: unknown[],
    arrayGame: VaultGame,
    migration: boolean
  ): VaultLocalState {
    const ops: VaultLotOperation[] = [];
    const created: string[] = [];
    const seen = new Set<string>();
    for (const raw of list) {
      const withGame =
        raw &&
        typeof raw === 'object' &&
        !Array.isArray(raw) &&
        (raw as { game?: unknown }).game == null
          ? { ...(raw as object), game: arrayGame }
          : raw;
      const decoded = decodeLegacyVaultEntry(withGame);
      if (!decoded.ok || seen.has(decoded.lot.lotId)) {
        const reason = decoded.ok ? 'Another entry already uses this id.' : decoded.reason;
        if (!state.recovery.some((r) => r.game === arrayGame && sameJson(r.raw, raw))) {
          state.recovery.push({ game: arrayGame, reason, raw, at: this.nowIso() });
        }
        continue;
      }
      seen.add(decoded.lot.lotId);
      const current = state.lots[decoded.lot.lotId];
      if (!current) {
        ops.push({ type: 'lot.create', lot: decoded.lot });
        created.push(decoded.lot.lotId);
      } else if (current.deletedAt === null && current.game === decoded.lot.game) {
        const patch = patchFromLegacyEntry(current, decoded.lot);
        if (Object.keys(patch).length > 0) {
          ops.push({ type: 'lot.update', lotId: current.lotId, patch });
        }
      }
    }
    if (ops.length === 0) return state;

    if (migration && state.identity !== GUEST) {
      // Old clients filled these arrays from the account, so the server most
      // likely holds them already. Keep them locally and decide after a pull.
      for (const op of ops) {
        const applied = this.applyLocal(state, [op]);
        if (applied.ok) state.lots = applied.lots;
      }
      state.unconfirmed = [
        ...new Set([...state.unconfirmed, ...created.filter((id) => state.lots[id])]),
      ];
      return state;
    }
    // One lot that cannot be applied must not hold the others back.
    for (const op of ops) {
      const applied = this.applyLocal(state, [op]);
      if (!applied.ok) continue;
      state.lots = applied.lots;
      if (state.identity !== GUEST) this.enqueue(state, [op], 'import', 'Changes from this device');
    }
    return state;
  }

  /* ------------------------------------------------------------------ */
  /* Local apply                                                          */
  /* ------------------------------------------------------------------ */

  private applyLocal(
    state: VaultLocalState,
    ops: readonly VaultLotOperation[]
  ):
    | { ok: true; lots: Record<string, VaultLot>; touched: string[] }
    | { ok: false; code: string; message: string; opIndex: number } {
    const lots = { ...state.lots };
    const touched: string[] = [];
    const ctx = { version: state.version, now: this.nowIso() };
    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i];
      const lotId = operationLotId(op);
      if (lotId === null)
        return { ok: false, code: 'invalid', message: 'No lot named.', opIndex: i };
      const current = lots[lotId] ?? null;
      if (op.type === 'lot.delete' && current && current.game !== op.game) {
        return {
          ok: false,
          code: 'scope_mismatch',
          message: 'The lot belongs to the other game.',
          opIndex: i,
        };
      }
      const outcome = applyVaultOperation(current, op, ctx);
      if (!outcome.ok)
        return { ok: false, code: outcome.code, message: outcome.message, opIndex: i };
      lots[lotId] = outcome.lot;
      if (!touched.includes(lotId)) touched.push(lotId);
    }
    return { ok: true, lots, touched };
  }

  private enqueue(
    state: VaultLocalState,
    ops: VaultOperation[],
    kind: VaultMutationKind,
    label: string | null,
    mutationId = this.newId('m')
  ): VaultMutation {
    const mutation: VaultMutation = {
      mutationId,
      deviceId: state.deviceId,
      seq: state.nextSeq,
      baseVersion: state.version,
      kind,
      label,
      clientTime: this.nowIso(),
      ops,
    };
    state.nextSeq += 1;
    state.outbox.push(mutation);
    return mutation;
  }

  /**
   * Apply several lot changes as ONE unit: all of them apply here and on the
   * server, or none does. Returns the id to pass to `undo`.
   */
  applyTransaction(input: {
    ops: VaultLotOperation[];
    kind?: VaultMutationKind;
    label?: string | null;
  }): VaultTransactionResult {
    if (input.ops.length === 0) throw new VaultLocalError('invalid', 'Nothing to apply.');
    const state = this.open();
    const mutationId = this.newId('m');
    // Check the change with the validator the server uses, and apply exactly
    // what it returns: a change the server would refuse must never be queued,
    // because it would hold back every change behind it.
    const checked = parseVaultMutationBatch({
      mutations: [
        {
          mutationId,
          deviceId: state.deviceId,
          seq: state.nextSeq,
          baseVersion: state.version,
          kind: input.kind ?? 'edit',
          label: input.label ?? null,
          ops: input.ops,
        },
      ],
    });
    if (!checked.ok) {
      const issue = checked.issues[0];
      const opIndex = /\.ops\.(\d+)/.exec(issue?.path ?? '');
      throw new VaultLocalError(
        'invalid',
        issue
          ? `${issue.path.replace(/^mutations\.0\.?/, '')} ${issue.message}`.trim()
          : 'Invalid change.',
        opIndex ? Number(opIndex[1]) : null
      );
    }
    const ops = checked.value.mutations[0].ops as VaultLotOperation[];
    const applied = this.applyLocal(state, ops);
    if (!applied.ok) throw new VaultLocalError(applied.code, applied.message, applied.opIndex);
    const before: Record<string, VaultLot | null> = {};
    const after: Record<string, string> = {};
    for (const lotId of applied.touched) {
      before[lotId] = state.lots[lotId] ?? null;
      after[lotId] = lotContentKey(applied.lots[lotId]);
    }
    state.lots = applied.lots;
    state.undo = [
      ...state.undo,
      { mutationId, label: input.label ?? null, at: this.nowIso(), before, after },
    ].slice(-UNDO_CAP);
    if (state.identity !== GUEST) {
      this.enqueue(state, ops, input.kind ?? 'edit', input.label ?? null, mutationId);
    }
    this.write(state, true);
    this.scheduleSync();
    return { mutationId, lots: applied.touched.map((id) => applied.lots[id]) };
  }

  /** Whether `undo(mutationId)` can still put every lot back as it was. */
  canUndo(mutationId: string): boolean {
    const state = this.read(this.identity());
    const entry = state.undo.find((u) => u.mutationId === mutationId);
    if (!entry) return false;
    return Object.entries(entry.after).every(([lotId, key]) => {
      const lot = state.lots[lotId];
      return lot !== undefined && lotContentKey(lot) === key;
    });
  }

  /** Reverse a whole transaction. Refuses when a lot it touched has changed since. */
  undo(mutationId: string): void {
    const state = this.open();
    const entry = state.undo.find((u) => u.mutationId === mutationId);
    if (!entry)
      throw new VaultLocalError('undo_target_not_found', 'That change can no longer be undone.');
    for (const [lotId, key] of Object.entries(entry.after)) {
      const lot = state.lots[lotId];
      if (!lot || lotContentKey(lot) !== key) {
        throw new VaultLocalError('undo_blocked', 'A lot in that change has been edited since.');
      }
    }
    const lots = { ...state.lots };
    for (const [lotId, lot] of Object.entries(entry.before)) {
      if (lot === null) delete lots[lotId];
      else lots[lotId] = lot;
    }
    state.lots = lots;
    state.undo = state.undo.filter((u) => u.mutationId !== mutationId);
    if (state.identity !== GUEST) {
      this.enqueue(state, [{ type: 'mutation.undo', mutationId }], 'undo', entry.label);
    }
    this.write(state, true);
    this.scheduleSync();
  }

  /* ------------------------------------------------------------------ */
  /* Reads                                                                */
  /* ------------------------------------------------------------------ */

  /** Bring the per-game arrays up to date. Cheap when nothing changed. */
  ensureProjection(): void {
    const identity = this.identity();
    if (this.storage.getItem(ACTIVE_KEY) === identity) {
      let same = true;
      for (const game of GAMES) {
        const text = this.storage.getItem(PROJECTION_KEYS[game]);
        if (text !== (this.lastProjected[game] ?? null)) same = false;
      }
      if (same && this.storage.getItem(LEGACY_KEY) === null) return;
    }
    this.open();
  }

  /** Every lot of the active identity, sold and deleted ones included. */
  getAllLots(): VaultLot[] {
    return Object.values(this.open().lots);
  }

  /** Lots still holding copies. Pass a game to scope it. */
  getLots(game?: VaultGame): VaultLot[] {
    return this.getAllLots().filter((lot) => isOpenLot(lot) && (!game || lot.game === game));
  }

  getLot(lotId: string): VaultLot | null {
    return this.open().lots[lotId] ?? null;
  }

  getConflicts(): VaultSyncConflict[] {
    return this.read(this.identity()).conflicts;
  }

  getRecovery(): VaultRecoveryEntry[] {
    return this.read(this.identity()).recovery;
  }

  getOutbox(): VaultMutation[] {
    return this.read(this.identity()).outbox;
  }

  getStatus(): VaultSyncStatus {
    const state = this.read(this.identity());
    const guest = state.identity === GUEST;
    const waiting = !guest && this.guestImportPreview().waiting;
    const phase: VaultSyncPhase = guest
      ? 'guest'
      : state.conflicts.length > 0 || waiting
        ? 'attention'
        : state.lastError
          ? 'error'
          : state.outbox.length > 0 || state.unconfirmed.length > 0
            ? 'pending'
            : 'synced';
    return {
      phase,
      identity: state.identity,
      pending: state.outbox.length,
      conflicts: state.conflicts.length,
      recovery: state.recovery.length,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError,
      guestImportWaiting: waiting,
    };
  }

  /** Everything this device holds for the active identity and the guest, as JSON text. */
  exportAll(): string {
    const identity = this.identity();
    const state = this.read(identity);
    const guest = identity === GUEST ? null : this.read(GUEST);
    return JSON.stringify(
      {
        format: 'tcgtracker-vault-export',
        contract: 1,
        exportedAt: this.nowIso(),
        identity,
        version: state.version,
        lots: Object.values(state.lots),
        pending: state.outbox,
        conflicts: state.conflicts,
        unreadable: state.recovery,
        guest: guest ? { lots: Object.values(guest.lots), unreadable: guest.recovery } : null,
        snapshots: this.snapshots(),
      },
      null,
      2
    );
  }

  /* ------------------------------------------------------------------ */
  /* Convenience operations                                               */
  /* ------------------------------------------------------------------ */

  newLotId(): string {
    return this.newId('vault');
  }

  addLot(lot: Omit<VaultLotInput, 'lotId'> & { lotId?: string }, label?: string): VaultLot {
    const input: VaultLotInput = { ...lot, lotId: lot.lotId ?? this.newLotId() };
    return this.applyTransaction({
      ops: [{ type: 'lot.create', lot: input }],
      kind: 'add',
      label: label ?? null,
    }).lots[0];
  }

  updateLot(lotId: string, patch: VaultLotPatch): VaultLot {
    return this.applyTransaction({ ops: [{ type: 'lot.update', lotId, patch }], kind: 'edit' })
      .lots[0];
  }

  /** Delete one lot. The game is taken from the lot, so a delete never crosses games. */
  removeLot(lotId: string): VaultTransactionResult {
    const lot = this.getLot(lotId);
    if (!lot) throw new VaultLocalError('lot_not_found', 'That lot is not in this vault.');
    return this.applyTransaction({
      ops: [{ type: 'lot.delete', lotId, game: lot.game }],
      kind: 'delete',
    });
  }

  sellLot(
    lotId: string,
    sale: Omit<VaultLotSaleInput, 'saleId' | 'soldAt'> & { saleId?: string; soldAt?: string }
  ): VaultTransactionResult {
    return this.applyTransaction({
      ops: [
        {
          type: 'lot.sell',
          lotId,
          sale: {
            ...sale,
            saleId: sale.saleId ?? this.newId('sale'),
            soldAt: sale.soldAt ?? this.nowIso(),
          },
        },
      ],
      kind: 'sale',
    });
  }

  putLink(lotId: string, link: Omit<VaultLotLinkInput, 'linkId'> & { linkId?: string }): VaultLot {
    return this.applyTransaction({
      ops: [
        { type: 'link.put', lotId, link: { ...link, linkId: link.linkId ?? this.newId('link') } },
      ],
    }).lots[0];
  }

  removeLink(lotId: string, linkId: string): VaultLot {
    return this.applyTransaction({ ops: [{ type: 'link.remove', lotId, linkId }] }).lots[0];
  }

  /**
   * Apply legacy-shaped entries (the `VaultCard` objects existing screens
   * hold). New ids are added and known ids edited, as one transaction.
   * Entries that are absent are NOT removed: removal is `removeLot`.
   */
  upsertLegacyEntries(
    entries: unknown[],
    kind: VaultMutationKind = 'edit',
    label: string | null = null
  ): VaultTransactionResult | null {
    const state = this.open();
    const ops: VaultLotOperation[] = [];
    for (const raw of entries) {
      const decoded = decodeLegacyVaultEntry(raw);
      if (!decoded.ok) throw new VaultLocalError('invalid', decoded.reason);
      const current = state.lots[decoded.lot.lotId];
      if (!current) {
        ops.push({ type: 'lot.create', lot: decoded.lot });
      } else {
        // Bringing back a holding that was deleted is an explicit restore, then an edit.
        if (current.deletedAt !== null) ops.push({ type: 'lot.restore', lotId: current.lotId });
        const patch = patchFromLegacyEntry(current, decoded.lot);
        if (Object.keys(patch).length > 0)
          ops.push({ type: 'lot.update', lotId: current.lotId, patch });
      }
    }
    return ops.length > 0 ? this.applyTransaction({ ops, kind, label }) : null;
  }

  /* ------------------------------------------------------------------ */
  /* Sync                                                                 */
  /* ------------------------------------------------------------------ */

  private scheduleSync(): void {
    if (this.identity() === GUEST) return;
    queueMicrotask(() => {
      void this.sync().catch(() => undefined);
    });
  }

  private scheduleRetry(): void {
    if (this.retryTimer || typeof setTimeout !== 'function') return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.sync().catch(() => undefined);
    }, 15000);
    (this.retryTimer as { unref?: () => void }).unref?.();
  }

  /** Stop the retry timer (tests, sign-out). */
  dispose(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /** Send what is pending, then pull what changed. Safe to call at any time. */
  sync(): Promise<VaultSyncStatus> {
    if (this.identity() === GUEST) return Promise.resolve(this.getStatus());
    if (this.inFlight) return this.inFlight;
    const identity = this.identity();
    const run = this.runSync(identity)
      .catch((error: unknown) => {
        const state = this.read(identity);
        state.lastError = error instanceof Error ? error.message : 'Sync failed';
        this.write(state, false);
        this.onChange();
        return true;
      })
      .then((blocked) => {
        this.inFlight = null;
        if (this.identity() === identity && this.read(identity).outbox.length > 0) {
          // Held back (offline, server busy, waiting on another tab): try again later.
          // Queued while this run was finishing: go again now.
          if (blocked) this.scheduleRetry();
          else this.scheduleSync();
        }
        return this.getStatus();
      });
    this.inFlight = run;
    return run;
  }

  private touchedBy(outbox: VaultMutation[]): Set<string> {
    const ids = new Set<string>();
    for (const m of outbox) {
      for (const op of m.ops) {
        const id = operationLotId(op);
        if (id) ids.add(id);
      }
    }
    return ids;
  }

  private resetDevice(state: VaultLocalState): void {
    state.deviceId = this.newId('d');
    state.outbox = state.outbox.map((m, i) => ({ ...m, deviceId: state.deviceId, seq: i + 1 }));
    state.nextSeq = state.outbox.length + 1;
    state.version = 0;
    state.epoch = null;
    state.fullPulled = false;
  }

  /**
   * Take a change the server refused outright out of the outbox. It is kept
   * in the conflict list as entered, the lots it touched go back to what they
   * were where that is known, and later changes of this device are renumbered
   * so they are not left waiting for it.
   */
  private parkRefused(state: VaultLocalState, index: number, message: string): void {
    const [mutation] = state.outbox.splice(index, 1);
    const pending = this.touchedBy(state.outbox);
    const undoEntry = state.undo.find((u) => u.mutationId === mutation.mutationId);
    const localLots: VaultLot[] = [];
    for (const lotId of this.touchedBy([mutation])) {
      const local = state.lots[lotId];
      if (local) localLots.push(local);
      if (pending.has(lotId)) continue;
      if (mutation.ops.some((op) => op.type === 'lot.create' && op.lot.lotId === lotId)) {
        delete state.lots[lotId];
      } else if (undoEntry && undoEntry.before[lotId]) {
        state.lots[lotId] = undoEntry.before[lotId] as VaultLot;
      } else {
        state.version = 0; // ask the server for everything again
      }
    }
    state.undo = state.undo.filter((u) => u.mutationId !== mutation.mutationId);
    state.outbox = state.outbox.map((m) => (m.seq > mutation.seq ? { ...m, seq: m.seq - 1 } : m));
    state.nextSeq = Math.max(1, state.nextSeq - 1);
    state.conflicts.push({
      id: mutation.mutationId,
      at: this.nowIso(),
      source: 'rejected',
      label: mutation.label ?? null,
      mutation,
      conflicts: [],
      localLots,
      message,
    });
  }

  /**
   * Replace a refused import by two halves, so one lot the server will not
   * take does not hold back the others. Returns false when it holds one lot.
   */
  private splitImport(state: VaultLocalState, index: number): boolean {
    const mutation = state.outbox[index];
    if (mutation.kind !== 'import') return false;
    const lotIds = [...this.touchedBy([mutation])];
    if (lotIds.length < 2) return false;
    const first = new Set(lotIds.slice(0, Math.ceil(lotIds.length / 2)));
    const inFirst = (op: VaultOperation) => first.has(operationLotId(op) ?? '');
    const halves = [mutation.ops.filter(inFirst), mutation.ops.filter((op) => !inFirst(op))];
    state.outbox = state.outbox.flatMap((m) => {
      if (m === mutation) {
        return halves.map((ops, i) => ({
          ...m,
          mutationId: this.newId('m'),
          seq: m.seq + i,
          ops,
        }));
      }
      return [m.seq > mutation.seq ? { ...m, seq: m.seq + 1 } : m];
    });
    state.nextSeq += 1;
    // Its undo would name a change the server never applied.
    state.undo = state.undo.filter((u) => u.mutationId !== mutation.mutationId);
    return true;
  }

  private async runSync(identity: string): Promise<boolean> {
    if (this.identity() !== identity) return false;
    this.open();
    let resets = 0;
    let blocked = false;
    let isolate = false;
    for (let round = 0; round < 40; round += 1) {
      const before = this.read(identity);
      const batch = before.outbox.slice(0, isolate ? 1 : BATCH_SIZE);
      if (batch.length === 0) break;
      let response: VaultMutationBatchResponse;
      try {
        response = await this.api.sendMutations({ epoch: before.epoch, mutations: batch });
      } catch (error) {
        if (!refusedAsInvalid(error)) throw error;
        // The server refused the request itself. Find the one change it will
        // not take, set it aside as a conflict, and let the rest through.
        if (batch.length > 1) {
          isolate = true;
          continue;
        }
        const parked = this.read(identity);
        const index = parked.outbox.findIndex((m) => m.mutationId === batch[0].mutationId);
        if (index >= 0 && this.splitImport(parked, index)) {
          this.write(parked, false);
          continue; // still one change at a time
        }
        if (index >= 0) {
          this.parkRefused(parked, index, 'The server could not accept this change.');
          this.write(parked, true);
        }
        isolate = false;
        continue;
      }
      isolate = false;
      const state = this.read(identity);
      let stop = false;
      let reset = false;
      for (const result of response.results) {
        const index = state.outbox.findIndex((m) => m.mutationId === result.mutationId);
        if (index < 0) continue; // another tab already took this answer
        const mutation = state.outbox[index];
        if (result.status === 'rejected') {
          if (result.code === 'mutation_id_reused') {
            state.outbox.splice(index, 1);
            state.conflicts.push({
              id: mutation.mutationId,
              at: this.nowIso(),
              source: 'rejected',
              label: mutation.label ?? null,
              mutation,
              conflicts: [],
              localLots: [],
              message: result.message,
            });
            continue;
          }
          const expected = result.expectedSeq;
          const waitingForEarlier =
            result.code === 'out_of_order' &&
            (expected === undefined || state.outbox.some((m) => m.seq === expected));
          if (waitingForEarlier) {
            // An earlier change of this device is still on its way (another tab is sending it).
            stop = true;
          } else if (resets < 1) {
            reset = true;
          } else {
            state.lastError = result.message;
            stop = true;
          }
          break;
        }
        state.outbox.splice(index, 1);
        const pending = this.touchedBy(state.outbox);
        if (result.status === 'applied') {
          for (const lot of result.lots) if (!pending.has(lot.lotId)) state.lots[lot.lotId] = lot;
          continue;
        }
        if (
          mutation.ops.every((op) => op.type === 'lot.delete') &&
          result.conflicts.length === mutation.ops.length &&
          result.conflicts.every((c) => c.code === 'lot_not_found' || c.code === 'lot_deleted')
        ) {
          // Everything it deletes is already gone from the account: nothing to decide.
          for (const c of result.conflicts) {
            if (c.lotId && c.serverLot && !pending.has(c.lotId)) state.lots[c.lotId] = c.serverLot;
          }
          state.undo = state.undo.filter((u) => u.mutationId !== mutation.mutationId);
          continue;
        }
        // Conflict: the server changed nothing. Keep what was entered, show the server's copy.
        const localLots: VaultLot[] = [];
        const undoEntry = state.undo.find((u) => u.mutationId === mutation.mutationId);
        const serverCopies = new Map<string, VaultLot | null>();
        for (const c of result.conflicts) if (c.lotId) serverCopies.set(c.lotId, c.serverLot);
        for (const lotId of this.touchedBy([mutation])) {
          const local = state.lots[lotId];
          if (local) localLots.push(local);
          if (pending.has(lotId)) continue;
          const server = serverCopies.get(lotId);
          if (server) state.lots[lotId] = server;
          else if (mutation.ops.some((op) => op.type === 'lot.create' && op.lot.lotId === lotId)) {
            delete state.lots[lotId];
          } else if (undoEntry && lotId in undoEntry.before && undoEntry.before[lotId]) {
            state.lots[lotId] = undoEntry.before[lotId] as VaultLot;
          } else {
            state.version = 0; // ask the server for everything again
          }
        }
        state.undo = state.undo.filter((u) => u.mutationId !== mutation.mutationId);
        state.conflicts.push({
          id: mutation.mutationId,
          at: this.nowIso(),
          source: 'sync',
          label: mutation.label ?? null,
          mutation,
          conflicts: result.conflicts,
          localLots,
          message: result.conflicts[0]?.message ?? 'The server holds a newer copy.',
        });
      }
      if (reset) {
        resets += 1;
        this.resetDevice(state);
        this.write(state, true);
        await this.pull(identity);
        const again = this.read(identity);
        again.outbox = again.outbox.map((m) => ({
          ...m,
          baseVersion: Math.min(m.baseVersion, again.version),
        }));
        this.write(again, false);
        continue;
      }
      this.write(state, true);
      if (stop) {
        blocked = true;
        break;
      }
    }
    await this.pull(identity);
    return blocked;
  }

  private async pull(identity: string): Promise<void> {
    const start = this.read(identity);
    let full = !start.fullPulled || start.version === 0;
    let since = full ? undefined : start.version;
    let lots: VaultLot[] = [];
    let last: VaultLotListResponse | null = null;
    for (let restart = 0; restart < 2; restart += 1) {
      lots = [];
      let cursor: string | undefined;
      let redo = false;
      for (let page = 0; page < 1000; page += 1) {
        const response = await this.api.fetchLots({
          ...(since === undefined ? {} : { since }),
          includeDeleted: true,
          limit: 500,
          ...(cursor ? { cursor } : {}),
        });
        if (!full && (response.resyncRequired || (start.epoch && response.epoch !== start.epoch))) {
          full = true;
          since = undefined;
          redo = true;
          break;
        }
        lots.push(...response.lots);
        last = response;
        if (!response.nextCursor) break;
        cursor = response.nextCursor;
      }
      if (!redo) break;
    }
    if (!last || this.identity() !== identity) return;

    const state = this.read(identity);
    const pending = this.touchedBy(state.outbox);
    const onServer = new Set<string>();
    for (const lot of lots) {
      onServer.add(lot.lotId);
      if (!pending.has(lot.lotId)) state.lots[lot.lotId] = lot;
    }
    state.unconfirmed = state.unconfirmed.filter((id) => !onServer.has(id));
    if (full) {
      const missing = Object.values(state.lots).filter(
        (lot) => !onServer.has(lot.lotId) && !pending.has(lot.lotId) && lot.deletedAt === null
      );
      // A lot from the old arrays may have been deleted on another device: the
      // old client kept no record of deletions. Where the account shows it has
      // been in use, neither send such a lot nor drop it; the collector decides.
      const accountUsed = onServer.size > 0 || this.storage.getItem(LEGACY_SYNCED_KEY) !== null;
      const unconfirmed = new Set(accountUsed ? state.unconfirmed : []);
      for (const lot of missing) {
        if (!unconfirmed.has(lot.lotId)) continue;
        delete state.lots[lot.lotId];
        const twin = lots.find(
          (l) =>
            isOpenLot(l) &&
            l.game === lot.game &&
            l.cardId === lot.cardId &&
            l.condition === lot.condition
        );
        state.conflicts.push({
          id: this.newId('device'),
          at: this.nowIso(),
          source: 'device_only',
          label: null,
          mutation: null,
          conflicts: [],
          localLots: [lot],
          message:
            'On this device but not on your account. It was deleted on another device, or never saved.' +
            (twin
              ? ` Your account holds ${twin.quantity} × this card in the same condition, which may already count it.`
              : ''),
        });
      }
      // Any other lot the server lacks was on the account before (the server
      // was restored) or belongs to an unused account. Send it; never drop it.
      const resend = missing.filter((lot) => !unconfirmed.has(lot.lotId));
      for (const ops of packGroups(
        resend.map((lot) => recreateOps(lot)),
        IMPORT_CHUNK
      )) {
        this.enqueue(state, ops, 'import', 'Lots held on this device');
      }
      state.unconfirmed = [];
      state.fullPulled = true;
    }
    state.version = last.version;
    state.epoch = last.epoch;
    state.lastSyncAt = this.nowIso();
    state.lastError = null;
    this.write(state, true);
    this.settleGuestImport(identity);
  }

  /* ------------------------------------------------------------------ */
  /* Guest import                                                         */
  /* ------------------------------------------------------------------ */

  /** Counts per game of what merging the guest vault into the account would do. */
  guestImportPreview(): GuestImportPreview {
    const identity = this.identity();
    const games = emptyCounts();
    if (identity === GUEST) return { waiting: false, ready: false, total: 0, games };
    const guest = this.read(GUEST);
    const account = this.read(identity);
    let total = 0;
    for (const lot of Object.values(guest.lots)) {
      if (!isOpenLot(lot)) continue;
      total += 1;
      const mine = account.lots[lot.lotId];
      if (!mine) games[lot.game].new += 1;
      else if (lotContentKey(mine) === lotContentKey(lot)) games[lot.game].matching += 1;
      else games[lot.game].conflicting += 1;
    }
    return {
      waiting: total > 0 && guest.guestImportDismissedFor !== identity,
      ready: account.fullPulled,
      total,
      games,
    };
  }

  /** After the first pull: a brand-new account takes the guest vault; otherwise the collector decides. */
  private settleGuestImport(identity: string): void {
    const preview = this.guestImportPreview();
    if (!preview.waiting || !preview.ready) return;
    const account = this.read(identity);
    const accountEmpty = Object.keys(account.lots).length === 0 && account.outbox.length === 0;
    const conflicting = preview.games.pokemon.conflicting + preview.games.onepiece.conflicting;
    const fresh = preview.games.pokemon.new + preview.games.onepiece.new;
    if (accountEmpty || (conflicting === 0 && fresh === 0)) this.confirmGuestImport();
  }

  /**
   * Merge the guest vault into the account: new lots are added as one import,
   * matching lots are left as the account has them, and clashing lots are
   * kept in the conflict list. A snapshot of both sides is taken first.
   */
  confirmGuestImport(): { added: number; matching: number; conflicting: number } {
    const identity = this.identity();
    if (identity === GUEST)
      throw new VaultLocalError('invalid', 'Sign in to merge the guest vault.');
    const guest = this.read(GUEST);
    const account = this.open();
    this.pushSnapshot({
      reason: 'pre_merge',
      at: this.nowIso(),
      identity,
      data: {
        guest: Object.values(guest.lots),
        account: Object.values(account.lots),
        unreadable: guest.recovery,
      },
    });
    const creates: VaultLotOperation[] = [];
    let matching = 0;
    let conflicting = 0;
    for (const lot of Object.values(guest.lots)) {
      if (!isOpenLot(lot)) continue;
      const mine = account.lots[lot.lotId];
      if (!mine) creates.push({ type: 'lot.create', lot: lotToInput(lot) });
      else if (lotContentKey(mine) === lotContentKey(lot)) matching += 1;
      else {
        conflicting += 1;
        account.conflicts.push({
          id: this.newId('guest'),
          at: this.nowIso(),
          source: 'guest_import',
          label: 'Guest vault',
          mutation: null,
          conflicts: [],
          localLots: [lot],
          message: mine.deletedAt
            ? 'This lot was deleted on the account but is still in the guest vault.'
            : 'The guest vault and the account hold different details for this lot.',
        });
      }
    }
    for (const item of guest.recovery) {
      if (!account.recovery.some((r) => sameJson(r.raw, item.raw))) account.recovery.push(item);
    }
    if (creates.length > 0) {
      const applied = this.applyLocal(account, creates);
      if (!applied.ok) throw new VaultLocalError(applied.code, applied.message, applied.opIndex);
      account.lots = applied.lots;
      for (let i = 0; i < creates.length; i += IMPORT_CHUNK) {
        this.enqueue(account, creates.slice(i, i + IMPORT_CHUNK), 'import', 'Guest vault import');
      }
    }
    this.write(account, true);
    const emptied = this.freshState(GUEST);
    emptied.deviceId = guest.deviceId;
    this.write(emptied, false);
    this.scheduleSync();
    return { added: creates.length, matching, conflicting };
  }

  /** Leave the guest vault as it is, unmerged. It stays on this device for when signed out. */
  dismissGuestImport(): void {
    const identity = this.identity();
    const guest = this.read(GUEST);
    guest.guestImportDismissedFor = identity;
    this.write(guest, false);
    this.onChange();
  }

  /**
   * Settle a conflict. `keep_server` accepts the account's copy. `keep_mine`
   * sends this device's change again on top of the server's current copy; a
   * clashing guest lot is added under a new id so both are kept.
   */
  resolveConflict(conflictId: string, choice: 'keep_server' | 'keep_mine'): void {
    const state = this.open();
    const conflict = state.conflicts.find((c) => c.id === conflictId);
    if (!conflict) return;
    if (conflict.source === 'device_only') {
      this.settleDeviceOnly(state, [conflict], choice);
      return;
    }
    if (choice === 'keep_mine') {
      const ops: VaultLotOperation[] = [];
      if (conflict.mutation) {
        for (const op of conflict.mutation.ops) {
          if (op.type === 'mutation.undo') continue;
          if (op.type === 'lot.create' && state.lots[op.lot.lotId]) {
            ops.push({ type: 'lot.create', lot: { ...op.lot, lotId: this.newLotId() } });
          } else ops.push(op);
        }
      } else {
        for (const lot of conflict.localLots) {
          ops.push({ type: 'lot.create', lot: lotToInput(lot, this.newLotId()) });
        }
      }
      if (ops.length > 0) {
        const applied = this.applyLocal(state, ops);
        if (!applied.ok) throw new VaultLocalError(applied.code, applied.message, applied.opIndex);
        state.lots = applied.lots;
        this.enqueue(state, ops, conflict.mutation?.kind ?? 'import', conflict.label);
      }
    }
    state.conflicts = state.conflicts.filter((c) => c.id !== conflictId);
    this.write(state, true);
    this.scheduleSync();
  }

  /** Settle every lot that is only on this device in one go. */
  resolveDeviceOnly(choice: 'keep_server' | 'keep_mine'): void {
    const state = this.open();
    this.settleDeviceOnly(
      state,
      state.conflicts.filter((c) => c.source === 'device_only'),
      choice
    );
  }

  /** `keep_mine` puts the lots back on the account, sales included; `keep_server` leaves them out. */
  private settleDeviceOnly(
    state: VaultLocalState,
    settled: VaultSyncConflict[],
    choice: 'keep_server' | 'keep_mine'
  ): void {
    if (settled.length === 0) return;
    if (choice === 'keep_mine') {
      const groups = settled
        .flatMap((c) => c.localLots)
        .map((lot) => recreateOps(lot, state.lots[lot.lotId] ? this.newLotId() : lot.lotId));
      for (const ops of packGroups(groups, IMPORT_CHUNK)) {
        const applied = this.applyLocal(state, ops);
        if (!applied.ok) throw new VaultLocalError(applied.code, applied.message, applied.opIndex);
        state.lots = applied.lots;
        this.enqueue(state, ops, 'import', 'Lots held on this device');
      }
    }
    const ids = new Set(settled.map((c) => c.id));
    state.conflicts = state.conflicts.filter((c) => !ids.has(c.id));
    this.write(state, true);
    this.scheduleSync();
  }
}
