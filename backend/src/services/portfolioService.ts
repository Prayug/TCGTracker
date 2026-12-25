import { createHash, randomUUID } from 'crypto';
import { Database } from 'sqlite3';
import {
  VAULT_CONTRACT_VERSION,
  VAULT_SERVER_DEVICE_PREFIX,
  activeSales,
  applyVaultOperation,
  centsToDollars,
  decodeLegacyVaultEntry,
  dollarsToCents,
  isVaultGame,
  lotToLegacyVaultEntry,
  mergeLegacyEntry,
  operationLotId,
  pricing,
  summarizeVaultLots,
} from '@tcgtracker/shared';
import type {
  CostBasis,
  VaultConflict,
  VaultConflictCode,
  VaultExport,
  VaultGame,
  VaultGameCounts,
  VaultGameSource,
  VaultLot,
  VaultLotLink,
  VaultLotListResponse,
  VaultLotOperation,
  VaultLotOrigin,
  VaultLotPatch,
  VaultLotSale,
  VaultMutation,
  VaultMutationBatchRequest,
  VaultMutationBatchResponse,
  VaultMutationKind,
  VaultMutationResult,
  VaultQuote,
  VaultRecoveryItem,
  VaultRecoveryResponse,
  VaultStateResponse,
  VaultStats,
  VaultStatsResponse,
} from '@tcgtracker/shared';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';
import { getCardQuote, settleQueries } from '../pricing/quoteService';
import type { CardQuoteQuery, SettledQuery } from '../pricing/quoteService';
import { getLatestCanonicalPriceByCardId } from './canonicalPriceService';

/* ------------------------------------------------------------------------ */
/* Legacy response shapes (old clients read these)                           */
/* ------------------------------------------------------------------------ */

/** One open lot in the shape `GET /api/portfolio` has always returned. */
export interface PortfolioItem {
  id: number;
  user_id: number;
  card_id: string;
  card_name: string;
  quantity: number;
  /** Per-copy price in dollars. `null` when the cost is unknown. */
  purchase_price: number | null;
  purchase_date: string | null;
  condition: string;
  notes: string | null;
  /** The legacy vault entry, as JSON. */
  card_data: string;
  /** The stable lot id. */
  client_vault_id: string;
  created_at: string;
  updated_at: string;
}

/** A lot or one sale out of a lot, in the shape `GET /api/portfolio/lots` returns. */
export interface PortfolioLot {
  /** Row id of an open lot. Sold rows carry the negated sale row id; it is a list key only. */
  id: number;
  lot_id: string;
  user_id: number;
  collection_id: number;
  card_id: string;
  card_name: string;
  quantity: number;
  /** Per-copy cost in dollars. `null` when it is not known. */
  cost_basis: number | null;
  acquired_at: string | null;
  sold_at: string | null;
  sale_price: number | null;
  /** `null` when the cost is not known: the result is unknown, not zero. */
  realized_pnl: number | null;
  condition: string | null;
  notes: string | null;
}

export interface PortfolioHoldingPnL {
  card_id: string;
  card_name: string;
  quantity: number;
  costBasis: number | null;
  marketPrice: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
  unrealizedPnlPct: number | null;
  priceSource: string;
}

/**
 * Dollar figures for older clients. Every figure that cannot be stated is
 * `null`; `vault` carries the full integer-cent breakdown.
 */
export interface PortfolioStats {
  totalCards: number;
  totalValue: number | null;
  totalInvestment: number;
  profitLoss: number | null;
  profitLossPercentage: number | null;
  realizedPnl: number | null;
  unrealizedPnl: number | null;
  holdings: PortfolioHoldingPnL[];
  topGainers: Array<{ card_name: string; gain: number; gainPercentage: number | null }>;
  topLosers: Array<{ card_name: string; loss: number; lossPercentage: number | null }>;
  allocationBySet: Array<{ setName: string; value: number; pct: number }>;
  vault: VaultStats;
}

export interface LegacySyncReport {
  collection: PortfolioItem[];
  /** Entries stored or already up to date. */
  synced: number;
  created: number;
  updated: number;
  unchanged: number;
  /** Always 0: a snapshot never deletes. Present so old clients can see it. */
  deleted: 0;
  skipped: Array<{ id: string; reason: string }>;
  /** Entries that could not be read and were kept verbatim for recovery. */
  recovery: number;
  warnings: Array<{ code: string; message: string }>;
}

export interface LegacyItemUpdate {
  quantity?: number;
  purchasePrice?: number;
  condition?: string;
  notes?: string;
  cardData?: string;
}

export interface PortfolioServiceOptions {
  /** Server clock. Injected so tests and replays are deterministic. */
  now?: () => Date;
  /** Source of server-minted ids (epochs, internal mutation ids). */
  newId?: () => string;
  /** Price to mark a lot at, or `null` when there is no quote. */
  resolveQuote?: (lot: VaultLot) => Promise<VaultQuote | null>;
}

export interface VaultLotQuery {
  game?: VaultGame;
  /** Return lots changed after this account version, tombstones included. */
  since?: number;
  includeDeleted?: boolean;
  limit?: number;
  cursor?: string;
}

/** Thrown for a request the service cannot act on; the route answers 400. */
export class VaultRequestError extends Error {}

/**
 * Thrown when the account changed underneath a write. Nothing was written;
 * sending the same request again is safe and is the right response.
 */
export class VaultBusyError extends Error {
  constructor() {
    super('The vault changed while this request was being saved. Send it again.');
  }
}

/* ------------------------------------------------------------------------ */
/* Rows                                                                      */
/* ------------------------------------------------------------------------ */

interface LotRow {
  id: number;
  user_id: number;
  lot_id: string;
  game: VaultGame;
  card_id: string;
  card_name: string;
  variant: string | null;
  condition: string;
  quantity: number;
  cost_state: CostBasis['state'];
  cost_unit_cents: number | null;
  acquisition: VaultLot['acquisition'];
  acquired_at: string | null;
  notes: string | null;
  grade_json: string | null;
  card_json: string | null;
  extra_json: string | null;
  origin: VaultLotOrigin;
  game_source: VaultGameSource;
  version: number;
  created_version: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

interface SaleRow {
  id: number;
  lot_id: string;
  sale_id: string;
  quantity: number;
  unit_price_cents: number;
  fees_cents: number;
  sold_at: string;
  notes: string | null;
  realized_cents: number | null;
  voided_at: string | null;
  version: number;
}

interface LinkRow {
  lot_id: string;
  link_id: string;
  kind: VaultLotLink['kind'];
  ref: string;
  data_json: string | null;
  removed_at: string | null;
  version: number;
}

interface StoredLot {
  rowId: number;
  lot: VaultLot;
  saleRowIds: Map<string, number>;
}

interface MutationRecord {
  mutationId: string;
  deviceId: string;
  seq: number | null;
  baseVersion: number;
  kind: VaultMutationKind | null;
  label: string | null;
  clientTime: string | null;
  status: 'applied' | 'conflict';
  version: number | null;
  requestHash: string;
  resultJson: string;
  undoJson: string | null;
  undoes: string | null;
  undoneBy: string | null;
}

interface MutationRow {
  mutation_id: string;
  device_id: string;
  seq: number | null;
  base_version: number;
  kind: VaultMutationKind | null;
  label: string | null;
  client_time: string | null;
  status: 'applied' | 'conflict';
  version: number | null;
  request_hash: string;
  result_json: string;
  undo_json: string | null;
  undoes: string | null;
  undone_by: string | null;
}

interface StoredConflict {
  code: VaultConflictCode;
  opIndex: number;
  lotId: string | null;
  message: string;
}

interface UndoImage {
  lots: Array<{ lotId: string; before: VaultLot | null }>;
}

interface LegacyCollectionRow {
  id: number;
  card_id: string;
  card_name: string;
  quantity: number | null;
  purchase_price: number | null;
  purchase_date: string | null;
  condition: string | null;
  notes: string | null;
  card_data: string | null;
  client_vault_id: string | null;
  created_at: string | null;
  updated_at: string | null;
  import_status: string | null;
  imported_quantity: number | null;
}

interface LegacyLotRow {
  id: number;
  collection_id: number | null;
  card_id: string;
  card_name: string;
  quantity: number;
  cost_basis: number | null;
  acquired_at: string | null;
  sold_at: string | null;
  sale_price: number | null;
  realized_pnl: number | null;
  condition: string | null;
  notes: string | null;
}

interface LegacyImportMark {
  source: 'user_collections' | 'portfolio_lots';
  sourceId: number;
  lotId: string | null;
  status: 'imported' | 'merged' | 'recovery';
  sourceQuantity: number | null;
}

interface RecoveryDraft {
  source: 'legacy_sync' | 'legacy_migration';
  reason: string;
  raw: unknown;
}

interface InternalOp {
  op: VaultLotOperation;
  origin: VaultLotOrigin;
  gameSource?: VaultGameSource;
}

/**
 * Everything one locked section has read or decided but not yet written.
 * Decisions are made against this in memory, so the database transaction is
 * only ever opened to write a result that is already known to be valid and a
 * dry run never needs a rollback.
 */
class VaultSession {
  /** Lots as the database holds them. */
  readonly persisted = new Map<string, VaultLot | null>();
  /** Lots as they will be once pending work is written. */
  readonly current = new Map<string, VaultLot | null>();
  readonly deviceSeqs = new Map<string, number>();
  readonly dirtyDevices = new Set<string>();
  readonly mutations = new Map<string, MutationRecord | null>();
  readonly newMutations: MutationRecord[] = [];
  readonly undoneByUpdates = new Map<string, string | null>();
  readonly pendingChanges: Array<{ lotId: string; version: number; deviceId: string }> = [];
  readonly importMarks: LegacyImportMark[] = [];
  readonly recovery: RecoveryDraft[] = [];
  accountDirty: boolean;
  /** Account version the database held when this session last read or wrote it. */
  storedVersion: number;

  constructor(
    readonly userId: number,
    public epoch: string,
    public version: number,
    isNew: boolean
  ) {
    this.accountDirty = isNew;
    this.storedVersion = version;
  }

  dirtyLots(): VaultLot[] {
    const dirty: VaultLot[] = [];
    for (const [lotId, lot] of this.current) {
      if (lot && this.persisted.get(lotId) !== lot) dirty.push(lot);
    }
    return dirty;
  }

  hasPendingWrites(): boolean {
    return (
      this.accountDirty ||
      this.dirtyDevices.size > 0 ||
      this.newMutations.length > 0 ||
      this.undoneByUpdates.size > 0 ||
      this.pendingChanges.length > 0 ||
      this.importMarks.length > 0 ||
      this.recovery.length > 0 ||
      this.dirtyLots().length > 0
    );
  }
}

/* ------------------------------------------------------------------------ */
/* Helpers                                                                   */
/* ------------------------------------------------------------------------ */

const LEGACY_SYNC_DEVICE = `${VAULT_SERVER_DEVICE_PREFIX}legacy-sync`;
const LEGACY_API_DEVICE = `${VAULT_SERVER_DEVICE_PREFIX}legacy-api`;
const LEGACY_IMPORT_DEVICE = `${VAULT_SERVER_DEVICE_PREFIX}legacy-import`;

const DEFAULT_PAGE = 500;
const MAX_PAGE = 1000;
const IN_CHUNK = 400;
/** A legacy snapshot larger than this is not a vault; refuse it rather than grind through it. */
export const LEGACY_SNAPSHOT_MAX_ENTRIES = 20_000;

/** One writer at a time per database handle: a transaction cannot be shared on one connection. */
const writeQueues = new WeakMap<Database, Promise<unknown>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObject(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** JSON with object keys sorted, so equal content always hashes the same. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function costFromRow(row: LotRow): CostBasis {
  if (row.cost_state === 'unknown' || row.cost_unit_cents == null) return { state: 'unknown' };
  return { state: row.cost_state, unitCents: row.cost_unit_cents };
}

function costUnitCents(cost: CostBasis): number | null {
  return cost.state === 'unknown' ? null : cost.unitCents;
}

function centsOrNull(cents: number | null): number | null {
  return cents == null ? null : centsToDollars(cents);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The raw condition a lot's condition text names. Anything unrecognised is an ungraded Near Mint copy. */
function rawConditionOf(condition: string): pricing.RawCondition {
  const key = condition.toLowerCase().replace(/[^a-z]/g, '');
  if (key === 'lightlyplayed' || key === 'lp') return 'lightly_played';
  if (key === 'moderatelyplayed' || key === 'mp') return 'moderately_played';
  if (key === 'heavilyplayed' || key === 'hp') return 'heavily_played';
  if (key === 'damaged' || key === 'dmg') return 'damaged';
  return 'near_mint';
}

/**
 * The price to mark one lot at: this print, this finish, and this slab or raw
 * condition. A figure for something else is not used: a slab is never marked
 * at the raw price, and a played copy is never marked at the Near Mint price.
 * `null` means there is no quote.
 */
export async function resolveVaultQuote(lot: VaultLot, now: Date): Promise<VaultQuote | null> {
  const condition = rawConditionOf(lot.condition);
  const exactCopy = lot.grade !== null || condition !== 'near_mint' || lot.game !== 'pokemon';

  if (exactCopy) {
    try {
      // A One Piece lot may carry an image id (OP05-119) instead of the
      // catalog id; settle it to the one printing it names. An id shared by
      // several printings cannot be priced as any one of them.
      const query: CardQuoteQuery = {
        game: lot.game,
        cardId: lot.cardId,
        finish: lot.variant,
        purpose: 'market_mark',
        condition,
        grader: lot.grade?.company ?? null,
        grade: lot.grade?.grade ?? null,
      };
      let settled: SettledQuery = { kind: 'query', query };
      if (lot.game === 'onepiece') {
        try {
          [settled] = await settleQueries([query]);
        } catch {
          /* the id lookup failed: price the id as given */
        }
      }
      if (settled.kind === 'ambiguous') return null;
      const result = await getCardQuote(settled.query, { now: () => now });
      const amount = result?.quote.amount;
      const cents =
        amount && amount.currency === 'USD' ? dollarsToCents(pricing.moneyToNumber(amount)) : null;
      if (result && cents != null && cents > 0) {
        return {
          unitCents: cents,
          source: result.quote.basis?.feed ?? 'market',
          asOf: result.quote.freshness?.observedDay ?? null,
        };
      }
    } catch {
      /* the card is not in the price store */
    }
    if (lot.grade !== null || condition !== 'near_mint') return null;
  } else {
    try {
      const canonical = await getLatestCanonicalPriceByCardId(lot.cardId, {
        variantKey: lot.variant,
        now,
      });
      const cents = canonical && canonical.price > 0 ? dollarsToCents(canonical.price) : null;
      if (canonical && cents != null && cents > 0) {
        return {
          unitCents: cents,
          source: canonical.source || 'canonical',
          asOf: canonical.date ?? null,
        };
      }
    } catch {
      /* no price series for this card */
    }
  }

  // The price the device saw when the card was saved: undated, and labelled as such.
  const snapshot = dollarsToCents(lot.card?.marketPrice);
  if (snapshot != null && snapshot > 0) {
    return { unitCents: snapshot, source: 'snapshot', asOf: null };
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Service                                                                   */
/* ------------------------------------------------------------------------ */

/**
 * Account-scoped vault storage.
 *
 * The lot store (`vault_*` tables) is the only thing this service writes.
 * Every statement is scoped by `user_id`, and lot ids are unique per account,
 * so one account's id can never address another account's lot.
 *
 * Writes arrive as mutations: client batches through `applyVaultMutations`,
 * and the older endpoints (snapshot sync, add, edit, remove, close) through
 * the same pipeline as server-authored mutations. Nothing deletes a lot row.
 */
export class PortfolioService {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly resolveQuote: (lot: VaultLot) => Promise<VaultQuote | null>;
  private legacyTables: Promise<boolean> | null = null;

  constructor(
    private db: Database,
    options: PortfolioServiceOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
    this.resolveQuote = options.resolveQuote ?? ((lot) => resolveVaultQuote(lot, this.now()));
  }

  /* ---------------------------- public: vault ---------------------------- */

  async getVaultState(userId: number): Promise<VaultStateResponse> {
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const rows = await allDbRows<VaultGameCounts & { game: VaultGame }>(
        this.db,
        `SELECT game,
                SUM(CASE WHEN deleted_at IS NULL AND quantity > 0 THEN 1 ELSE 0 END) AS openLots,
                SUM(CASE WHEN deleted_at IS NULL THEN quantity ELSE 0 END) AS copies,
                SUM(CASE WHEN deleted_at IS NULL AND quantity = 0 THEN 1 ELSE 0 END) AS soldLots,
                SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deletedLots
         FROM vault_lots WHERE user_id = ? GROUP BY game`,
        [userId]
      );
      const empty = (): VaultGameCounts => ({
        openLots: 0,
        copies: 0,
        soldLots: 0,
        deletedLots: 0,
      });
      const games: Record<VaultGame, VaultGameCounts> = { pokemon: empty(), onepiece: empty() };
      for (const row of rows) {
        games[row.game] = {
          openLots: row.openLots,
          copies: row.copies,
          soldLots: row.soldLots,
          deletedLots: row.deletedLots,
        };
      }
      const recovery = await getDbRow<{ n: number }>(
        this.db,
        'SELECT COUNT(*) AS n FROM vault_recovery WHERE user_id = ?',
        [userId]
      );
      return {
        contractVersion: VAULT_CONTRACT_VERSION,
        epoch: session.epoch,
        version: session.version,
        games,
        recoveryCount: recovery?.n ?? 0,
      };
    });
  }

  async listVaultLots(userId: number, query: VaultLotQuery = {}): Promise<VaultLotListResponse> {
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? DEFAULT_PAGE), 1), MAX_PAGE);
    let after: { version: number; rowId: number } | undefined;
    // Account version at which the load this cursor belongs to read its first page.
    let loadVersion: number | undefined;
    if (query.cursor !== undefined) {
      const match = /^(\d{1,15}):(\d{1,15}):(\d{1,15})$/.exec(query.cursor);
      if (!match) throw new VaultRequestError('cursor is not one this server issued');
      after = { version: Number(match[1]), rowId: Number(match[2]) };
      loadVersion = Number(match[3]);
    }

    return this.locked(async () => {
      const session = await this.openSession(userId);
      // A device ahead of the server is looking at history the server no longer has.
      const resyncRequired = query.since !== undefined && query.since > session.version;
      const since = resyncRequired ? undefined : query.since;
      const includeDeleted = since !== undefined || query.includeDeleted === true;
      const stored = await this.readLots(userId, {
        game: query.game,
        sinceVersion: since,
        includeDeleted,
        // A lot deleted after an earlier page listed it as live must still reach
        // the device: it adopts the last page's version and would never ask again.
        deletedAfterVersion: includeDeleted ? undefined : loadVersion,
        after,
        limit: limit + 1,
      });
      const page = stored.slice(0, limit);
      const last = page[page.length - 1];
      const startVersion = loadVersion ?? session.version;
      return {
        contractVersion: VAULT_CONTRACT_VERSION,
        epoch: session.epoch,
        version: session.version,
        game: query.game ?? null,
        since: since ?? null,
        resyncRequired,
        lots: page.map((entry) => entry.lot),
        nextCursor:
          stored.length > limit && last
            ? `${last.lot.version}:${last.rowId}:${startVersion}`
            : null,
      };
    });
  }

  /**
   * Apply mutations in request order. Each one is atomic and has exactly one
   * recorded outcome; delivering it again returns that outcome.
   */
  async applyVaultMutations(
    userId: number,
    request: VaultMutationBatchRequest
  ): Promise<VaultMutationBatchResponse> {
    const dryRun = request.dryRun === true;
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const results: VaultMutationResult[] = [];
      for (const mutation of request.mutations) {
        results.push(await this.applyClientMutation(session, mutation, request.epoch ?? null));
        if (!dryRun) await this.flush(session);
      }
      return {
        contractVersion: VAULT_CONTRACT_VERSION,
        epoch: session.epoch,
        version: session.version,
        dryRun,
        results,
      };
    });
  }

  /**
   * Apply one group this server wrote itself, at the version the vault holds when its
   * turn comes. A device sends the version it last saw, so that a change made since is
   * reported instead of overwritten. The server has no older view to protect: reading
   * the version in an earlier turn would only turn an unrelated write in between into
   * a conflict that is then recorded under the group's id for good. The operations'
   * own rules (enough copies left, an unused sale id) still apply.
   */
  async applyServerGroup(
    userId: number,
    mutation: Omit<VaultMutation, 'baseVersion'>
  ): Promise<VaultMutationResult> {
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const result = await this.applyClientMutation(
        session,
        { ...mutation, baseVersion: session.version },
        null
      );
      await this.flush(session);
      return result;
    });
  }

  async getVaultStats(userId: number, game?: VaultGame): Promise<VaultStatsResponse> {
    const { version, lots } = await this.locked(async () => {
      const session = await this.openSession(userId);
      const stored = await this.readLots(userId, { game, includeDeleted: false });
      return { version: session.version, lots: stored.map((entry) => entry.lot) };
    });
    return {
      contractVersion: VAULT_CONTRACT_VERSION,
      version,
      game: game ?? null,
      stats: await this.summarize(lots),
    };
  }

  /** Live lots of one game and the account version they were read at (portfolio history input). */
  async readVaultLotsForHistory(
    userId: number,
    game: VaultGame
  ): Promise<{ version: number; lots: VaultLot[] }> {
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const stored = await this.readLots(userId, { game, includeDeleted: false });
      return { version: session.version, lots: stored.map((entry) => entry.lot) };
    });
  }

  async getVaultRecovery(userId: number): Promise<VaultRecoveryResponse> {
    return this.locked(async () => {
      await this.openSession(userId);
      return { contractVersion: VAULT_CONTRACT_VERSION, items: await this.readRecovery(userId) };
    });
  }

  /** Everything the account holds, tombstones and unreadable legacy records included. */
  async exportVault(userId: number): Promise<VaultExport> {
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const stored = await this.readLots(userId, { includeDeleted: true });
      return {
        contractVersion: VAULT_CONTRACT_VERSION,
        exportedAt: this.now().toISOString(),
        epoch: session.epoch,
        version: session.version,
        lots: stored.map((entry) => entry.lot),
        recovery: await this.readRecovery(userId),
      };
    });
  }

  /**
   * Give accounts a new epoch. Run after restoring the database from a
   * backup: devices that saw later versions then reload instead of sending
   * changes based on history the server no longer has.
   */
  async rotateVaultEpoch(userId?: number): Promise<number> {
    return this.locked(async () => {
      const accounts = await allDbRows<{ user_id: number }>(
        this.db,
        userId === undefined
          ? 'SELECT user_id FROM vault_accounts'
          : 'SELECT user_id FROM vault_accounts WHERE user_id = ?',
        userId === undefined ? [] : [userId]
      );
      for (const account of accounts) {
        await runDb(
          this.db,
          'UPDATE vault_accounts SET epoch = ?, updated_at = ? WHERE user_id = ?',
          [this.newId(), this.now().toISOString(), account.user_id]
        );
      }
      return accounts.length;
    });
  }

  /* ----------------------- public: legacy endpoints ---------------------- */

  async getCollection(userId: number): Promise<PortfolioItem[]> {
    return this.locked(async () => {
      await this.openSession(userId);
      return this.legacyCollection(userId);
    });
  }

  async getItemById(itemId: number, userId: number): Promise<PortfolioItem | undefined> {
    return this.locked(async () => {
      await this.openSession(userId);
      const [stored] = await this.readLots(userId, { rowId: itemId, includeDeleted: false });
      return stored && stored.lot.quantity > 0 ? this.toLegacyItem(userId, stored) : undefined;
    });
  }

  async getLots(userId: number, openOnly = false): Promise<PortfolioLot[]> {
    return this.locked(async () => {
      await this.openSession(userId);
      const stored = await this.readLots(userId, { includeDeleted: false });
      const rows: PortfolioLot[] = [];
      for (const entry of stored) {
        if (entry.lot.quantity > 0) rows.push(this.toLegacyOpenLot(userId, entry));
        if (openOnly) continue;
        for (const sale of activeSales(entry.lot)) {
          rows.push(this.toLegacySoldLot(userId, entry, sale));
        }
      }
      return rows;
    });
  }

  /**
   * Legacy "close lot": sell every copy the lot still holds at one price.
   * Returns `undefined` when the account has no such open lot, so a second
   * tap on the same button records nothing.
   */
  async closeLot(
    userId: number,
    lotRowId: number,
    salePrice: number,
    soldAt?: string
  ): Promise<PortfolioLot | undefined> {
    const unitPriceCents = dollarsToCents(salePrice);
    if (unitPriceCents == null) throw new VaultRequestError('salePrice must be zero or more');
    if (
      soldAt !== undefined &&
      (typeof soldAt !== 'string' || !Number.isFinite(Date.parse(soldAt)))
    ) {
      throw new VaultRequestError('soldAt must be a date');
    }
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const [stored] = await this.readLots(userId, { rowId: lotRowId, includeDeleted: false });
      if (!stored || stored.lot.quantity <= 0) return undefined;
      const saleId = `sale-${this.newId()}`;
      await this.applyInternal(session, 'sale', LEGACY_API_DEVICE, [
        {
          origin: 'legacy_api',
          op: {
            type: 'lot.sell',
            lotId: stored.lot.lotId,
            sale: {
              saleId,
              quantity: stored.lot.quantity,
              unitPriceCents,
              feesCents: 0,
              soldAt: soldAt ?? this.now().toISOString().slice(0, 10),
            },
          },
        },
      ]);
      await this.flush(session);
      const [after] = await this.readLots(userId, { rowId: lotRowId, includeDeleted: false });
      const sale = after?.lot.sales.find((entry) => entry.saleId === saleId);
      return after && sale ? this.toLegacySoldLot(userId, after, sale) : undefined;
    });
  }

  /**
   * Legacy snapshot sync. A snapshot is read as "these holdings exist, with
   * these fields": entries are created or updated by id and nothing else is
   * touched. A holding missing from the snapshot is not deleted, an empty
   * snapshot clears nothing, and an entry that cannot be read is kept
   * verbatim in recovery instead of being dropped.
   */
  async syncVault(userId: number, cards: unknown[]): Promise<LegacySyncReport> {
    if (cards.length > LEGACY_SNAPSHOT_MAX_ENTRIES) {
      throw new VaultRequestError(
        `A snapshot can carry at most ${LEGACY_SNAPSHOT_MAX_ENTRIES} holdings.`
      );
    }
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const report: Omit<LegacySyncReport, 'collection'> = {
        synced: 0,
        created: 0,
        updated: 0,
        unchanged: 0,
        deleted: 0,
        skipped: [],
        recovery: 0,
        warnings: [],
      };
      if (cards.length === 0) {
        report.warnings.push({
          code: 'empty_snapshot_ignored',
          message: 'An empty snapshot does not clear the vault. Update the app to delete holdings.',
        });
      }

      const decoded = new Map<
        string,
        Extract<ReturnType<typeof decodeLegacyVaultEntry>, { ok: true }>
      >();
      for (const raw of cards) {
        const result = decodeLegacyVaultEntry(raw);
        if (!result.ok) {
          session.recovery.push({ source: 'legacy_sync', reason: result.reason, raw });
          report.recovery += 1;
          continue;
        }
        const earlier = decoded.get(result.lot.lotId);
        if (earlier) {
          if (stableStringify(earlier.lot) !== stableStringify(result.lot)) {
            session.recovery.push({
              source: 'legacy_sync',
              reason: 'The snapshot uses this id for two different holdings; the first was kept.',
              raw,
            });
            report.recovery += 1;
          }
          continue;
        }
        decoded.set(result.lot.lotId, result);
      }

      await this.preload(session, [...decoded.keys()]);
      const ops: InternalOp[] = [];
      for (const entry of decoded.values()) {
        const current = session.current.get(entry.lot.lotId) ?? null;
        if (!current) {
          ops.push({
            origin: 'legacy_client',
            gameSource: entry.gameSource,
            op: { type: 'lot.create', lot: entry.lot },
          });
          report.created += 1;
          continue;
        }
        const merge = mergeLegacyEntry(current, entry.lot, entry.costFields);
        if (merge.action === 'skip') {
          report.skipped.push({
            id: entry.lot.lotId,
            reason:
              merge.reason === 'deleted'
                ? 'This holding was deleted. The snapshot did not bring it back.'
                : 'This holding belongs to the other game. The snapshot did not move it.',
          });
          continue;
        }
        for (const notice of merge.notices) {
          if (notice === 'quantity_kept_lot_has_sales') {
            report.warnings.push({
              code: notice,
              message: `Copies of ${current.cardName} were sold from this holding, so the quantity in the snapshot was not applied.`,
            });
          }
        }
        if (merge.action === 'update') {
          ops.push({
            origin: 'legacy_client',
            op: { type: 'lot.update', lotId: current.lotId, patch: merge.patch },
          });
          report.updated += 1;
        } else {
          report.unchanged += 1;
        }
      }

      const outcome = await this.applyInternal(session, 'legacy_sync', LEGACY_SYNC_DEVICE, ops);
      for (const failure of outcome.failed) {
        const op = ops[failure.index].op;
        if (op.type === 'lot.create') report.created -= 1;
        else report.updated -= 1;
        report.skipped.push({ id: operationLotId(op) ?? '', reason: failure.message });
      }
      report.synced = report.created + report.updated + report.unchanged;
      await this.flush(session);
      return { collection: await this.legacyCollection(userId), ...report };
    });
  }

  /**
   * Legacy single add. Records a new lot (or updates the lot with the same
   * client id); it no longer folds into another purchase of the same card.
   */
  async addToCollection(
    userId: number,
    cardId: string,
    cardName: string,
    quantity = 1,
    purchasePrice?: number,
    purchaseDate?: string,
    condition?: string,
    notes?: string,
    cardData?: string,
    clientVaultId?: string
  ): Promise<PortfolioItem> {
    const parsed = parseObject(cardData);
    const base = parsed && isRecord(parsed.card) ? parsed : {};
    const card = isRecord(base.card) ? base.card : (parsed ?? {});
    const entry: Record<string, unknown> = {
      ...base,
      id: clientVaultId ?? (typeof base.id === 'string' ? base.id : `lot-${this.newId()}`),
      card: { ...card, id: cardId, name: cardName },
      quantity,
    };
    if (purchasePrice !== undefined) entry.purchasePrice = purchasePrice;
    if (purchaseDate !== undefined) entry.purchaseDate = purchaseDate;
    if (condition !== undefined) entry.condition = condition;
    if (notes !== undefined) entry.notes = notes;

    const decoded = decodeLegacyVaultEntry(entry);
    if (!decoded.ok) throw new VaultRequestError(decoded.reason);
    const report = await this.syncVault(userId, [entry]);
    const item = report.collection.find((row) => row.client_vault_id === decoded.lot.lotId);
    if (!item) {
      throw new VaultRequestError(report.skipped[0]?.reason ?? 'The holding could not be saved.');
    }
    return item;
  }

  /** Legacy single edit by row id. Returns false when the account has no such holding. */
  async updateItem(itemId: number, userId: number, updates: LegacyItemUpdate): Promise<boolean> {
    const patch: VaultLotPatch = {};
    if (updates.quantity !== undefined) {
      if (!Number.isSafeInteger(updates.quantity) || updates.quantity < 1) {
        throw new VaultRequestError('quantity must be a whole number of 1 or more');
      }
      patch.quantity = updates.quantity;
    }
    if (updates.purchasePrice !== undefined) {
      const cents = dollarsToCents(updates.purchasePrice);
      if (cents == null) throw new VaultRequestError('purchasePrice must be zero or more');
      patch.cost = { state: 'known', unitCents: cents };
    }
    if (updates.condition !== undefined) {
      if (updates.condition.trim() === '')
        throw new VaultRequestError('condition must not be blank');
      patch.condition = updates.condition;
    }
    if (updates.notes !== undefined) patch.notes = updates.notes === '' ? null : updates.notes;
    if (updates.cardData !== undefined) {
      const parsed = parseObject(updates.cardData);
      if (!parsed) throw new VaultRequestError('cardData must be a JSON object');
      patch.card = isRecord(parsed.card) ? parsed.card : parsed;
    }

    return this.locked(async () => {
      const session = await this.openSession(userId);
      const [stored] = await this.readLots(userId, { rowId: itemId, includeDeleted: false });
      if (!stored) return false;
      if (Object.keys(patch).length === 0) return true;
      const outcome = await this.applyInternal(session, 'edit', LEGACY_API_DEVICE, [
        { origin: 'legacy_api', op: { type: 'lot.update', lotId: stored.lot.lotId, patch } },
      ]);
      if (outcome.failed.length > 0) throw new VaultRequestError(outcome.failed[0].message);
      await this.flush(session);
      return true;
    });
  }

  /** Legacy single delete by row id: an explicit deletion of one lot, kept as a tombstone. */
  async removeFromCollection(itemId: number, userId: number): Promise<boolean> {
    return this.locked(async () => {
      const session = await this.openSession(userId);
      const [stored] = await this.readLots(userId, { rowId: itemId, includeDeleted: false });
      if (!stored) return false;
      await this.applyInternal(session, 'delete', LEGACY_API_DEVICE, [
        {
          origin: 'legacy_api',
          op: { type: 'lot.delete', lotId: stored.lot.lotId, game: stored.lot.game },
        },
      ]);
      await this.flush(session);
      return true;
    });
  }

  async getPortfolioStats(userId: number): Promise<PortfolioStats> {
    const { stats } = await this.getVaultStats(userId);
    const lots = await this.locked(async () => {
      const stored = await this.readLots(userId, { includeDeleted: false });
      return new Map(stored.map((entry) => [entry.lot.lotId, entry.lot]));
    });

    const holdings: PortfolioHoldingPnL[] = stats.holdings.map((holding) => ({
      card_id: holding.cardId,
      card_name: holding.cardName,
      quantity: holding.quantity,
      costBasis: holding.cost.state === 'known' ? centsToDollars(holding.cost.unitCents) : null,
      marketPrice: holding.quote ? centsToDollars(holding.quote.unitCents) : null,
      marketValue: centsOrNull(holding.marketValueCents),
      unrealizedPnl: centsOrNull(holding.unrealizedCents),
      unrealizedPnlPct: holding.unrealizedBps == null ? null : holding.unrealizedBps / 100,
      priceSource: holding.quote?.source ?? 'none',
    }));

    const setValues = new Map<string, number>();
    for (const holding of stats.holdings) {
      if (holding.marketValueCents == null) continue;
      const card = lots.get(holding.lotId)?.card;
      const set = isRecord(card?.set) ? card.set.name : card?.setName;
      const setName = typeof set === 'string' && set !== '' ? set : 'Unknown';
      setValues.set(setName, (setValues.get(setName) ?? 0) + holding.marketValueCents);
    }
    const quotedTotal = stats.marketValueCents ?? 0;

    const stated = holdings.filter(
      (holding): holding is PortfolioHoldingPnL & { unrealizedPnl: number } =>
        holding.unrealizedPnl != null
    );
    const byGain = [...stated].sort((a, b) => b.unrealizedPnl - a.unrealizedPnl);

    return {
      totalCards: stats.copies,
      totalValue: centsOrNull(stats.marketValueCents),
      totalInvestment: centsToDollars(stats.knownBasisCents),
      profitLoss: centsOrNull(stats.unrealizedCents),
      profitLossPercentage: stats.unrealizedBps == null ? null : stats.unrealizedBps / 100,
      realizedPnl: centsOrNull(stats.realizedCents),
      unrealizedPnl: centsOrNull(stats.unrealizedCents),
      holdings,
      topGainers: byGain
        .filter((holding) => holding.unrealizedPnl > 0)
        .slice(0, 5)
        .map((holding) => ({
          card_name: holding.card_name,
          gain: holding.unrealizedPnl,
          gainPercentage: holding.unrealizedPnlPct,
        })),
      topLosers: byGain
        .filter((holding) => holding.unrealizedPnl < 0)
        .slice(-5)
        .reverse()
        .map((holding) => ({
          card_name: holding.card_name,
          loss: Math.abs(holding.unrealizedPnl),
          lossPercentage:
            holding.unrealizedPnlPct == null ? null : Math.abs(holding.unrealizedPnlPct),
        })),
      allocationBySet: [...setValues.entries()]
        .map(([setName, cents]) => ({
          setName,
          value: centsToDollars(cents),
          pct: quotedTotal > 0 ? (cents / quotedTotal) * 100 : 0,
        }))
        .sort((a, b) => b.value - a.value),
      vault: stats,
    };
  }

  /* ------------------------------ mutations ------------------------------ */

  private async applyClientMutation(
    session: VaultSession,
    mutation: VaultMutation,
    epoch: string | null
  ): Promise<VaultMutationResult> {
    const { mutationId } = mutation;
    const requestHash = sha256(stableStringify(mutation.ops));

    const existing = await this.findMutation(session, mutationId);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        return {
          mutationId,
          status: 'rejected',
          code: 'mutation_id_reused',
          message: 'This mutation id was already used for a different change.',
          retryable: false,
        };
      }
      return this.replay(session, existing);
    }

    if (epoch !== null && epoch !== session.epoch) {
      return {
        mutationId,
        status: 'rejected',
        code: 'epoch_mismatch',
        message: 'The vault was restored since this device last synced. Reload it, then retry.',
        retryable: false,
        serverVersion: session.version,
      };
    }
    if (mutation.baseVersion > session.version) {
      return {
        mutationId,
        status: 'rejected',
        code: 'base_version_ahead',
        message: 'This device has seen a newer vault than the server holds. Reload it, then retry.',
        retryable: false,
        serverVersion: session.version,
      };
    }

    const expectedSeq = (await this.deviceSeq(session, mutation.deviceId)) + 1;
    if (mutation.seq > expectedSeq) {
      return {
        mutationId,
        status: 'rejected',
        code: 'out_of_order',
        message: `Change ${expectedSeq} from this device has not arrived yet. Send it first.`,
        retryable: true,
        expectedSeq,
      };
    }
    if (mutation.seq < expectedSeq) {
      return {
        mutationId,
        status: 'rejected',
        code: 'sequence_reused',
        message: `Sequence ${mutation.seq} was already used by this device. The next one is ${expectedSeq}.`,
        retryable: false,
        expectedSeq,
      };
    }

    const version = session.version + 1;
    const now = this.now().toISOString();
    const work = new Map<string, VaultLot | null>();
    const before = new Map<string, VaultLot | null>();
    const blocked = new Set<string>();
    const conflicts: StoredConflict[] = [];
    let undoTarget: MutationRecord | null = null;

    const conflict = (
      opIndex: number,
      lotId: string | null,
      code: VaultConflictCode,
      message: string
    ) => conflicts.push({ code, opIndex, lotId, message });

    for (let opIndex = 0; opIndex < mutation.ops.length; opIndex += 1) {
      const op = mutation.ops[opIndex];

      if (op.type === 'mutation.undo') {
        const target = await this.findMutation(session, op.mutationId);
        if (!target || target.status !== 'applied' || target.version == null || !target.undoJson) {
          conflict(
            opIndex,
            null,
            'undo_target_not_found',
            'There is no applied change with this id to undo.'
          );
          continue;
        }
        const undoneBy = session.undoneByUpdates.has(target.mutationId)
          ? session.undoneByUpdates.get(target.mutationId)
          : target.undoneBy;
        if (undoneBy) {
          conflict(opIndex, null, 'undo_already_undone', 'This change was already undone.');
          continue;
        }
        const image = JSON.parse(target.undoJson) as UndoImage;
        for (const { lotId, before: earlier } of image.lots) {
          const current = await this.getLot(session, lotId);
          if (!current || current.version !== target.version) {
            conflict(
              opIndex,
              lotId,
              'undo_blocked',
              'This holding has changed since, so the earlier change cannot be undone as a whole.'
            );
            continue;
          }
          before.set(lotId, current);
          work.set(
            lotId,
            earlier === null
              ? { ...current, deletedAt: now, version, updatedAt: now }
              : { ...earlier, version, updatedAt: now }
          );
        }
        undoTarget = target;
        continue;
      }

      const lotId = operationLotId(op) as string;
      if (blocked.has(lotId)) continue;
      const firstTouch = !work.has(lotId);
      const current = firstTouch ? await this.getLot(session, lotId) : (work.get(lotId) ?? null);

      if (firstTouch) {
        before.set(lotId, current);
        if (current && (await this.changedByAnother(session, lotId, mutation))) {
          blocked.add(lotId);
          conflict(
            opIndex,
            lotId,
            current.deletedAt !== null ? 'lot_deleted' : 'lot_changed',
            current.deletedAt !== null
              ? 'Another device deleted this holding after this device last synced.'
              : 'Another device changed this holding after this device last synced.'
          );
          continue;
        }
      }

      if (op.type === 'lot.sell') {
        const owner = await this.saleOwner(session, work, op.sale.saleId);
        if (owner !== null && owner !== lotId) {
          conflict(
            opIndex,
            lotId,
            'sale_exists',
            'This sale is already recorded on another holding.'
          );
          continue;
        }
      }
      if (op.type === 'link.put') {
        const owner = await this.linkOwner(session, work, op.link.linkId);
        if (owner !== null && owner !== lotId) {
          conflict(opIndex, lotId, 'link_exists', 'This link already belongs to another holding.');
          continue;
        }
      }

      const outcome = applyVaultOperation(current, op, { version, now });
      if (outcome.ok) work.set(lotId, outcome.lot);
      else conflict(opIndex, lotId, outcome.code, outcome.message);
    }

    const record: MutationRecord = {
      mutationId,
      deviceId: mutation.deviceId,
      seq: mutation.seq,
      baseVersion: mutation.baseVersion,
      kind: mutation.kind ?? (undoTarget ? 'undo' : null),
      label: mutation.label ?? null,
      clientTime: mutation.clientTime ?? null,
      status: 'applied',
      version,
      requestHash,
      resultJson: '',
      undoJson: null,
      undoes: undoTarget?.mutationId ?? null,
      undoneBy: null,
    };
    session.deviceSeqs.set(mutation.deviceId, mutation.seq);
    session.dirtyDevices.add(mutation.deviceId);

    if (conflicts.length > 0) {
      record.status = 'conflict';
      record.version = null;
      record.undoes = null;
      record.resultJson = JSON.stringify({ conflicts });
      this.recordMutation(session, record);
      return this.conflictResult(session, mutationId, conflicts, false);
    }

    if (undoTarget) {
      session.undoneByUpdates.set(undoTarget.mutationId, mutationId);
      // Undoing an undo is a redo: the change it reversed can be undone again.
      if (undoTarget.undoes) session.undoneByUpdates.set(undoTarget.undoes, null);
    }
    const lots = this.commitWork(session, record, work, before);
    return { mutationId, status: 'applied', replayed: false, version, lots };
  }

  /**
   * Apply server-authored operations (legacy endpoints, legacy import). Each
   * operation stands alone: one that cannot apply is reported and the rest go
   * ahead, because a legacy snapshot was never one transaction.
   */
  private async applyInternal(
    session: VaultSession,
    kind: VaultMutationKind,
    deviceId: string,
    ops: InternalOp[]
  ): Promise<{ lots: VaultLot[]; failed: Array<{ index: number; message: string }> }> {
    const version = session.version + 1;
    const now = this.now().toISOString();
    const work = new Map<string, VaultLot | null>();
    const before = new Map<string, VaultLot | null>();
    const failed: Array<{ index: number; message: string }> = [];

    for (let index = 0; index < ops.length; index += 1) {
      const { op, origin, gameSource } = ops[index];
      const lotId = operationLotId(op) as string;
      const current = work.has(lotId)
        ? (work.get(lotId) ?? null)
        : await this.getLot(session, lotId);
      const outcome = applyVaultOperation(current, op, { version, now, origin, gameSource });
      if (!outcome.ok) {
        failed.push({ index, message: outcome.message });
        continue;
      }
      if (!before.has(lotId)) before.set(lotId, current);
      work.set(lotId, outcome.lot);
    }
    if (work.size === 0) return { lots: [], failed };

    const lots = this.commitWork(
      session,
      {
        mutationId: `${VAULT_SERVER_DEVICE_PREFIX}${this.newId()}`,
        deviceId,
        seq: null,
        baseVersion: session.version,
        kind,
        label: null,
        clientTime: null,
        status: 'applied',
        version,
        requestHash: '',
        resultJson: '',
        undoJson: null,
        undoes: null,
        undoneBy: null,
      },
      work,
      before
    );
    return { lots, failed };
  }

  /** Move a decided mutation into the session's pending writes. */
  private commitWork(
    session: VaultSession,
    record: MutationRecord,
    work: Map<string, VaultLot | null>,
    before: Map<string, VaultLot | null>
  ): VaultLot[] {
    const version = record.version as number;
    const lots: VaultLot[] = [];
    const image: UndoImage = { lots: [] };
    for (const [lotId, lot] of work) {
      if (!lot) continue;
      session.current.set(lotId, lot);
      session.pendingChanges.push({ lotId, version, deviceId: record.deviceId });
      image.lots.push({ lotId, before: before.get(lotId) ?? null });
      lots.push(lot);
    }
    record.resultJson = JSON.stringify({ lotIds: lots.map((lot) => lot.lotId) });
    record.undoJson = JSON.stringify(image);
    session.version = version;
    session.accountDirty = true;
    this.recordMutation(session, record);
    return lots;
  }

  private recordMutation(session: VaultSession, record: MutationRecord): void {
    session.mutations.set(record.mutationId, record);
    session.newMutations.push(record);
  }

  private async replay(
    session: VaultSession,
    record: MutationRecord
  ): Promise<VaultMutationResult> {
    if (record.status === 'conflict') {
      const stored = JSON.parse(record.resultJson) as { conflicts: StoredConflict[] };
      return this.conflictResult(session, record.mutationId, stored.conflicts, true);
    }
    const { lotIds } = JSON.parse(record.resultJson) as { lotIds: string[] };
    await this.preload(session, lotIds);
    const lots: VaultLot[] = [];
    for (const lotId of lotIds) {
      const lot = session.current.get(lotId);
      if (lot) lots.push(lot);
    }
    return {
      mutationId: record.mutationId,
      status: 'applied',
      replayed: true,
      version: record.version as number,
      lots,
    };
  }

  private async conflictResult(
    session: VaultSession,
    mutationId: string,
    stored: StoredConflict[],
    replayed: boolean
  ): Promise<VaultMutationResult> {
    const conflicts: VaultConflict[] = [];
    for (const entry of stored) {
      conflicts.push({
        ...entry,
        serverLot: entry.lotId === null ? null : await this.getLot(session, entry.lotId),
      });
    }
    return { mutationId, status: 'conflict', replayed, conflicts };
  }

  /** True when a different device changed the lot after the version this mutation was based on. */
  private async changedByAnother(
    session: VaultSession,
    lotId: string,
    mutation: VaultMutation
  ): Promise<boolean> {
    const pending = session.pendingChanges.some(
      (change) =>
        change.lotId === lotId &&
        change.version > mutation.baseVersion &&
        change.deviceId !== mutation.deviceId
    );
    if (pending) return true;
    const row = await getDbRow<{ version: number }>(
      this.db,
      `SELECT version FROM vault_lot_changes
       WHERE user_id = ? AND lot_id = ? AND version > ? AND device_id <> ? LIMIT 1`,
      [session.userId, lotId, mutation.baseVersion, mutation.deviceId]
    );
    return row !== undefined;
  }

  private async saleOwner(
    session: VaultSession,
    work: Map<string, VaultLot | null>,
    saleId: string
  ): Promise<string | null> {
    for (const lots of [work, session.current]) {
      for (const lot of lots.values()) {
        if (lot?.sales.some((sale) => sale.saleId === saleId)) return lot.lotId;
      }
    }
    const row = await getDbRow<{ lot_id: string }>(
      this.db,
      'SELECT lot_id FROM vault_lot_sales WHERE user_id = ? AND sale_id = ?',
      [session.userId, saleId]
    );
    return row?.lot_id ?? null;
  }

  private async linkOwner(
    session: VaultSession,
    work: Map<string, VaultLot | null>,
    linkId: string
  ): Promise<string | null> {
    for (const lots of [work, session.current]) {
      for (const lot of lots.values()) {
        if (lot?.links.some((link) => link.linkId === linkId)) return lot.lotId;
      }
    }
    const row = await getDbRow<{ lot_id: string }>(
      this.db,
      'SELECT lot_id FROM vault_lot_links WHERE user_id = ? AND link_id = ?',
      [session.userId, linkId]
    );
    return row?.lot_id ?? null;
  }

  private async findMutation(
    session: VaultSession,
    mutationId: string
  ): Promise<MutationRecord | null> {
    if (session.mutations.has(mutationId)) return session.mutations.get(mutationId) ?? null;
    const row = await getDbRow<MutationRow>(
      this.db,
      `SELECT mutation_id, device_id, seq, base_version, kind, label, client_time, status,
              version, request_hash, result_json, undo_json, undoes, undone_by
       FROM vault_mutations WHERE user_id = ? AND mutation_id = ?`,
      [session.userId, mutationId]
    );
    const record: MutationRecord | null = row
      ? {
          mutationId: row.mutation_id,
          deviceId: row.device_id,
          seq: row.seq,
          baseVersion: row.base_version,
          kind: row.kind,
          label: row.label,
          clientTime: row.client_time,
          status: row.status,
          version: row.version,
          requestHash: row.request_hash,
          resultJson: row.result_json,
          undoJson: row.undo_json,
          undoes: row.undoes,
          undoneBy: row.undone_by,
        }
      : null;
    session.mutations.set(mutationId, record);
    return record;
  }

  private async deviceSeq(session: VaultSession, deviceId: string): Promise<number> {
    const cached = session.deviceSeqs.get(deviceId);
    if (cached !== undefined) return cached;
    const row = await getDbRow<{ last_seq: number }>(
      this.db,
      'SELECT last_seq FROM vault_devices WHERE user_id = ? AND device_id = ?',
      [session.userId, deviceId]
    );
    const seq = row?.last_seq ?? 0;
    session.deviceSeqs.set(deviceId, seq);
    return seq;
  }

  /* ------------------------------- sessions ------------------------------ */

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const previous = writeQueues.get(this.db) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    writeQueues.set(
      this.db,
      run.catch(() => undefined)
    );
    return run;
  }

  /** Load (or start) the account and bring in any legacy rows not yet read into lots. */
  private async openSession(userId: number): Promise<VaultSession> {
    const account = await getDbRow<{ epoch: string; version: number }>(
      this.db,
      'SELECT epoch, version FROM vault_accounts WHERE user_id = ?',
      [userId]
    );
    const session = account
      ? new VaultSession(userId, account.epoch, account.version, false)
      : new VaultSession(userId, this.newId(), 0, true);
    await this.importLegacy(session);
    await this.flush(session);
    return session;
  }

  private async getLot(session: VaultSession, lotId: string): Promise<VaultLot | null> {
    if (!session.current.has(lotId)) await this.preload(session, [lotId]);
    return session.current.get(lotId) ?? null;
  }

  private async preload(session: VaultSession, lotIds: string[]): Promise<void> {
    const missing = lotIds.filter((lotId) => !session.current.has(lotId));
    if (missing.length === 0) return;
    const stored = await this.readLots(session.userId, { lotIds: missing, includeDeleted: true });
    for (const lotId of missing) {
      session.persisted.set(lotId, null);
      session.current.set(lotId, null);
    }
    for (const { lot } of stored) {
      session.persisted.set(lot.lotId, lot);
      session.current.set(lot.lotId, lot);
    }
  }

  /**
   * Write everything the session decided, in one transaction. The work was
   * validated in memory first, so a rollback here means a real fault, not a
   * rejected request.
   */
  private async flush(session: VaultSession): Promise<void> {
    if (!session.hasPendingWrites()) return;
    const { userId } = session;
    const now = this.now().toISOString();
    const dirty = session.dirtyLots();

    await this.begin();
    // Another process may share this database file. If it moved the account on
    // since this session read it, nothing here is valid any more; stop before
    // writing anything so there is nothing to undo, and let the caller retry.
    const stored = await getDbRow<{ version: number }>(
      this.db,
      'SELECT version FROM vault_accounts WHERE user_id = ?',
      [userId]
    ).catch(() => undefined);
    if ((stored?.version ?? 0) !== session.storedVersion) {
      await runDb(this.db, 'COMMIT');
      throw new VaultBusyError();
    }
    try {
      await runDb(
        this.db,
        `INSERT INTO vault_accounts (user_id, epoch, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
        [userId, session.epoch, session.version, now, now]
      );
      for (const lot of dirty) {
        await this.writeLot(userId, lot, session.persisted.get(lot.lotId) ?? null);
      }
      for (const change of session.pendingChanges) {
        await runDb(
          this.db,
          `INSERT OR IGNORE INTO vault_lot_changes (user_id, lot_id, version, device_id)
           VALUES (?, ?, ?, ?)`,
          [userId, change.lotId, change.version, change.deviceId]
        );
      }
      for (const record of session.newMutations) {
        await runDb(
          this.db,
          `INSERT INTO vault_mutations
             (user_id, mutation_id, device_id, seq, base_version, kind, label, client_time, status,
              version, request_hash, result_json, undo_json, undoes, undone_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            record.mutationId,
            record.deviceId,
            record.seq,
            record.baseVersion,
            record.kind,
            record.label,
            record.clientTime,
            record.status,
            record.version,
            record.requestHash,
            record.resultJson,
            record.undoJson,
            record.undoes,
            record.undoneBy,
            now,
          ]
        );
      }
      for (const [mutationId, undoneBy] of session.undoneByUpdates) {
        await runDb(
          this.db,
          'UPDATE vault_mutations SET undone_by = ? WHERE user_id = ? AND mutation_id = ?',
          [undoneBy, userId, mutationId]
        );
      }
      for (const deviceId of session.dirtyDevices) {
        await runDb(
          this.db,
          `INSERT INTO vault_devices (user_id, device_id, last_seq, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, device_id) DO UPDATE SET
             last_seq = excluded.last_seq, updated_at = excluded.updated_at`,
          [userId, deviceId, session.deviceSeqs.get(deviceId) ?? 0, now]
        );
      }
      for (const mark of session.importMarks) {
        await runDb(
          this.db,
          `INSERT INTO vault_legacy_imports
             (user_id, source, source_id, lot_id, status, source_quantity, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, source, source_id) DO UPDATE SET
             source_quantity = excluded.source_quantity, imported_at = excluded.imported_at`,
          [userId, mark.source, mark.sourceId, mark.lotId, mark.status, mark.sourceQuantity, now]
        );
      }
      for (const item of session.recovery) {
        const rawJson = stableStringify(item.raw);
        await runDb(
          this.db,
          `INSERT OR IGNORE INTO vault_recovery
             (user_id, source, reason, raw_json, content_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [userId, item.source, item.reason, rawJson, sha256(rawJson), now]
        );
      }
      await runDb(this.db, 'COMMIT');
    } catch (error) {
      await runDb(this.db, 'ROLLBACK').catch(() => undefined);
      throw error;
    }

    for (const lot of dirty) session.persisted.set(lot.lotId, lot);
    for (const record of session.newMutations) {
      const undoneBy = session.undoneByUpdates.get(record.mutationId);
      if (undoneBy !== undefined) record.undoneBy = undoneBy;
    }
    for (const [mutationId, undoneBy] of session.undoneByUpdates) {
      const cached = session.mutations.get(mutationId);
      if (cached) cached.undoneBy = undoneBy;
    }
    session.accountDirty = false;
    session.storedVersion = session.version;
    session.pendingChanges.length = 0;
    session.newMutations.length = 0;
    session.undoneByUpdates.clear();
    session.dirtyDevices.clear();
    session.importMarks.length = 0;
    session.recovery.length = 0;
  }

  /**
   * Open a write transaction. Other services share this connection and may
   * hold a transaction of their own for a moment; wait for it rather than
   * fail the collector's save.
   */
  private async begin(): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await runDb(this.db, 'BEGIN IMMEDIATE');
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= 100 || !message.includes('within a transaction')) throw error;
        await sleep(25);
      }
    }
  }

  private async writeLot(userId: number, lot: VaultLot, persisted: VaultLot | null): Promise<void> {
    await runDb(
      this.db,
      `INSERT INTO vault_lots
         (user_id, lot_id, game, card_id, card_name, variant, condition, quantity, cost_state,
          cost_unit_cents, acquisition, acquired_at, notes, grade_json, card_json, extra_json,
          origin, game_source, version, created_version, deleted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, lot_id) DO UPDATE SET
         game = excluded.game, card_id = excluded.card_id, card_name = excluded.card_name,
         variant = excluded.variant, condition = excluded.condition, quantity = excluded.quantity,
         cost_state = excluded.cost_state, cost_unit_cents = excluded.cost_unit_cents,
         acquisition = excluded.acquisition, acquired_at = excluded.acquired_at,
         notes = excluded.notes, grade_json = excluded.grade_json, card_json = excluded.card_json,
         extra_json = excluded.extra_json, version = excluded.version,
         deleted_at = excluded.deleted_at, updated_at = excluded.updated_at`,
      [
        userId,
        lot.lotId,
        lot.game,
        lot.cardId,
        lot.cardName,
        lot.variant,
        lot.condition,
        lot.quantity,
        lot.cost.state,
        costUnitCents(lot.cost),
        lot.acquisition,
        lot.acquiredAt,
        lot.notes,
        lot.grade ? JSON.stringify(lot.grade) : null,
        lot.card ? JSON.stringify(lot.card) : null,
        lot.extra ? JSON.stringify(lot.extra) : null,
        lot.origin,
        lot.gameSource,
        lot.version,
        lot.createdVersion,
        lot.deletedAt,
        lot.createdAt,
        lot.updatedAt,
      ]
    );

    if (JSON.stringify(lot.sales) !== JSON.stringify(persisted?.sales ?? [])) {
      for (const sale of lot.sales) {
        await runDb(
          this.db,
          `INSERT INTO vault_lot_sales
             (user_id, lot_id, sale_id, quantity, unit_price_cents, fees_cents, sold_at, notes,
              realized_cents, voided_at, version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, sale_id) DO UPDATE SET
             quantity = excluded.quantity, unit_price_cents = excluded.unit_price_cents,
             fees_cents = excluded.fees_cents, sold_at = excluded.sold_at, notes = excluded.notes,
             realized_cents = excluded.realized_cents, voided_at = excluded.voided_at,
             version = excluded.version`,
          [
            userId,
            lot.lotId,
            sale.saleId,
            sale.quantity,
            sale.unitPriceCents,
            sale.feesCents,
            sale.soldAt,
            sale.notes,
            sale.realizedCents,
            sale.voidedAt,
            sale.version,
            lot.updatedAt,
          ]
        );
      }
      // Only an undo takes a sale away again: the lot goes back to how it was before it.
      await this.deleteAbsent(
        'vault_lot_sales',
        'sale_id',
        userId,
        lot.lotId,
        lot.sales.map((s) => s.saleId)
      );
    }

    if (JSON.stringify(lot.links) !== JSON.stringify(persisted?.links ?? [])) {
      for (const link of lot.links) {
        await runDb(
          this.db,
          `INSERT INTO vault_lot_links
             (user_id, lot_id, link_id, kind, ref, data_json, removed_at, version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, link_id) DO UPDATE SET
             kind = excluded.kind, ref = excluded.ref, data_json = excluded.data_json,
             removed_at = excluded.removed_at, version = excluded.version`,
          [
            userId,
            lot.lotId,
            link.linkId,
            link.kind,
            link.ref,
            link.data ? JSON.stringify(link.data) : null,
            link.removedAt,
            link.version,
            lot.updatedAt,
          ]
        );
      }
      await this.deleteAbsent(
        'vault_lot_links',
        'link_id',
        userId,
        lot.lotId,
        lot.links.map((l) => l.linkId)
      );
    }
  }

  private async deleteAbsent(
    table: 'vault_lot_sales' | 'vault_lot_links',
    column: 'sale_id' | 'link_id',
    userId: number,
    lotId: string,
    keep: string[]
  ): Promise<void> {
    const rows = await allDbRows<{ key: string }>(
      this.db,
      `SELECT ${column} AS key FROM ${table} WHERE user_id = ? AND lot_id = ?`,
      [userId, lotId]
    );
    const kept = new Set(keep);
    for (const row of rows) {
      if (kept.has(row.key)) continue;
      await runDb(this.db, `DELETE FROM ${table} WHERE user_id = ? AND ${column} = ?`, [
        userId,
        row.key,
      ]);
    }
  }

  /* -------------------------------- reads -------------------------------- */

  private async readLots(
    userId: number,
    filter: {
      lotIds?: string[];
      rowId?: number;
      game?: VaultGame;
      sinceVersion?: number;
      includeDeleted: boolean;
      /** With `includeDeleted` false: still return lots deleted after this account version. */
      deletedAfterVersion?: number;
      after?: { version: number; rowId: number };
      limit?: number;
    }
  ): Promise<StoredLot[]> {
    const rows: LotRow[] = [];
    const idGroups = filter.lotIds ? chunk(filter.lotIds, IN_CHUNK) : [null];
    for (const ids of idGroups) {
      const where = ['user_id = ?'];
      const params: unknown[] = [userId];
      if (ids) {
        where.push(`lot_id IN (${ids.map(() => '?').join(',')})`);
        params.push(...ids);
      }
      if (filter.rowId !== undefined) {
        where.push('id = ?');
        params.push(filter.rowId);
      }
      if (filter.game) {
        where.push('game = ?');
        params.push(filter.game);
      }
      if (filter.sinceVersion !== undefined) {
        where.push('version > ?');
        params.push(filter.sinceVersion);
      }
      if (!filter.includeDeleted) {
        if (filter.deletedAfterVersion === undefined) {
          where.push('deleted_at IS NULL');
        } else {
          where.push('(deleted_at IS NULL OR version > ?)');
          params.push(filter.deletedAfterVersion);
        }
      }
      if (filter.after) {
        where.push('(version > ? OR (version = ? AND id > ?))');
        params.push(filter.after.version, filter.after.version, filter.after.rowId);
      }
      let sql = `SELECT * FROM vault_lots WHERE ${where.join(' AND ')} ORDER BY version ASC, id ASC`;
      if (filter.limit !== undefined) {
        sql += ' LIMIT ?';
        params.push(filter.limit);
      }
      rows.push(...(await allDbRows<LotRow>(this.db, sql, params)));
    }
    if (rows.length === 0) return [];

    const sales = new Map<string, SaleRow[]>();
    const links = new Map<string, LinkRow[]>();
    for (const ids of chunk(
      rows.map((row) => row.lot_id),
      IN_CHUNK
    )) {
      const marks = ids.map(() => '?').join(',');
      const saleRows = await allDbRows<SaleRow>(
        this.db,
        `SELECT * FROM vault_lot_sales WHERE user_id = ? AND lot_id IN (${marks}) ORDER BY id ASC`,
        [userId, ...ids]
      );
      for (const sale of saleRows) {
        const list = sales.get(sale.lot_id) ?? [];
        list.push(sale);
        sales.set(sale.lot_id, list);
      }
      const linkRows = await allDbRows<LinkRow>(
        this.db,
        `SELECT * FROM vault_lot_links WHERE user_id = ? AND lot_id IN (${marks}) ORDER BY id ASC`,
        [userId, ...ids]
      );
      for (const link of linkRows) {
        const list = links.get(link.lot_id) ?? [];
        list.push(link);
        links.set(link.lot_id, list);
      }
    }

    return rows.map((row) => {
      const saleRows = sales.get(row.lot_id) ?? [];
      return {
        rowId: row.id,
        saleRowIds: new Map(saleRows.map((sale) => [sale.sale_id, sale.id])),
        lot: {
          lotId: row.lot_id,
          game: row.game,
          cardId: row.card_id,
          cardName: row.card_name,
          variant: row.variant,
          condition: row.condition,
          quantity: row.quantity,
          cost: costFromRow(row),
          acquisition: row.acquisition,
          acquiredAt: row.acquired_at,
          notes: row.notes,
          grade: parseObject(row.grade_json) as VaultLot['grade'],
          card: parseObject(row.card_json),
          extra: parseObject(row.extra_json),
          links: (links.get(row.lot_id) ?? []).map(
            (link): VaultLotLink => ({
              linkId: link.link_id,
              kind: link.kind,
              ref: link.ref,
              data: parseObject(link.data_json),
              removedAt: link.removed_at,
              version: link.version,
            })
          ),
          sales: saleRows.map(
            (sale): VaultLotSale => ({
              saleId: sale.sale_id,
              quantity: sale.quantity,
              unitPriceCents: sale.unit_price_cents,
              feesCents: sale.fees_cents,
              soldAt: sale.sold_at,
              notes: sale.notes,
              realizedCents: sale.realized_cents,
              voidedAt: sale.voided_at,
              version: sale.version,
            })
          ),
          origin: row.origin,
          gameSource: row.game_source,
          version: row.version,
          createdVersion: row.created_version,
          deletedAt: row.deleted_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      };
    });
  }

  private async readRecovery(userId: number): Promise<VaultRecoveryItem[]> {
    const rows = await allDbRows<{
      id: number;
      source: VaultRecoveryItem['source'];
      reason: string;
      raw_json: string;
      created_at: string;
    }>(
      this.db,
      'SELECT id, source, reason, raw_json, created_at FROM vault_recovery WHERE user_id = ? ORDER BY id ASC',
      [userId]
    );
    return rows.map((row) => {
      let raw: unknown = row.raw_json;
      try {
        raw = JSON.parse(row.raw_json);
      } catch {
        /* keep the text */
      }
      return {
        recoveryId: row.id,
        source: row.source,
        reason: row.reason,
        raw,
        createdAt: row.created_at,
      };
    });
  }

  private async summarize(lots: VaultLot[]): Promise<VaultStats> {
    const quotes = new Map<string, VaultQuote | null>();
    for (const lot of lots) {
      if (lot.deletedAt !== null || lot.quantity <= 0) continue;
      const quote = await this.resolveQuote(lot);
      // A quote of zero or less is not a price.
      quotes.set(
        lot.lotId,
        quote && Number.isSafeInteger(quote.unitCents) && quote.unitCents > 0 ? quote : null
      );
    }
    return summarizeVaultLots(lots, (lot) => quotes.get(lot.lotId) ?? null);
  }

  /* ------------------------- legacy response rows ------------------------ */

  private async legacyCollection(userId: number): Promise<PortfolioItem[]> {
    const stored = await this.readLots(userId, { includeDeleted: false });
    return stored
      .filter((entry) => entry.lot.quantity > 0)
      .sort((a, b) => b.rowId - a.rowId)
      .map((entry) => this.toLegacyItem(userId, entry));
  }

  private toLegacyItem(userId: number, { rowId, lot }: StoredLot): PortfolioItem {
    return {
      id: rowId,
      user_id: userId,
      card_id: lot.cardId,
      card_name: lot.cardName,
      quantity: lot.quantity,
      purchase_price: centsOrNull(costUnitCents(lot.cost)),
      purchase_date: lot.acquiredAt,
      condition: lot.condition,
      notes: lot.notes,
      card_data: JSON.stringify(lotToLegacyVaultEntry(lot)),
      client_vault_id: lot.lotId,
      created_at: lot.createdAt,
      updated_at: lot.updatedAt,
    };
  }

  private toLegacyOpenLot(userId: number, { rowId, lot }: StoredLot): PortfolioLot {
    return {
      id: rowId,
      lot_id: lot.lotId,
      user_id: userId,
      collection_id: rowId,
      card_id: lot.cardId,
      card_name: lot.cardName,
      quantity: lot.quantity,
      cost_basis: lot.cost.state === 'known' ? centsToDollars(lot.cost.unitCents) : null,
      acquired_at: lot.acquiredAt,
      sold_at: null,
      sale_price: null,
      realized_pnl: null,
      condition: lot.condition,
      notes: lot.notes,
    };
  }

  private toLegacySoldLot(userId: number, stored: StoredLot, sale: VaultLotSale): PortfolioLot {
    return {
      ...this.toLegacyOpenLot(userId, stored),
      id: -(stored.saleRowIds.get(sale.saleId) ?? 0),
      quantity: sale.quantity,
      sold_at: sale.soldAt,
      sale_price: centsToDollars(sale.unitPriceCents),
      realized_pnl: centsOrNull(sale.realizedCents),
      notes: sale.notes ?? stored.lot.notes,
    };
  }

  /* ---------------------------- legacy import ---------------------------- */

  private legacyTablesExist(): Promise<boolean> {
    if (!this.legacyTables) {
      this.legacyTables = getDbRow<{ n: number }>(
        this.db,
        `SELECT COUNT(*) AS n FROM sqlite_master
         WHERE type = 'table' AND name IN ('user_collections', 'portfolio_lots')`
      ).then((row) => row?.n === 2);
    }
    return this.legacyTables;
  }

  /**
   * Read legacy rows that have not been turned into lots yet. Runs for an
   * account on first use after the migration, and again whenever another
   * writer adds to `user_collections` (the binder "add to vault" action still
   * does). The legacy rows themselves are never changed or removed.
   */
  private async importLegacy(session: VaultSession): Promise<void> {
    if (!(await this.legacyTablesExist())) return;
    const { userId } = session;

    const collections = await allDbRows<LegacyCollectionRow>(
      this.db,
      `SELECT uc.id, uc.card_id, uc.card_name, uc.quantity, uc.purchase_price, uc.purchase_date,
              uc.condition, uc.notes, uc.card_data, uc.client_vault_id, uc.created_at, uc.updated_at,
              li.status AS import_status, li.source_quantity AS imported_quantity
       FROM user_collections uc
       LEFT JOIN vault_legacy_imports li
         ON li.user_id = uc.user_id AND li.source = 'user_collections' AND li.source_id = uc.id
       WHERE uc.user_id = ?
         AND (li.source_id IS NULL OR (li.status = 'imported' AND uc.quantity > li.source_quantity))
       ORDER BY uc.id ASC`,
      [userId]
    );
    const legacyLots = await allDbRows<LegacyLotRow>(
      this.db,
      `SELECT pl.id, pl.collection_id, pl.card_id, pl.card_name, pl.quantity, pl.cost_basis,
              pl.acquired_at, pl.sold_at, pl.sale_price, pl.realized_pnl, pl.condition, pl.notes
       FROM portfolio_lots pl
       LEFT JOIN vault_legacy_imports li
         ON li.user_id = pl.user_id AND li.source = 'portfolio_lots' AND li.source_id = pl.id
       WHERE pl.user_id = ? AND li.source_id IS NULL
       ORDER BY pl.id ASC`,
      [userId]
    );
    if (collections.length === 0 && legacyLots.length === 0) return;

    const ops: InternalOp[] = [];
    const planned = new Set<string>();
    const recover = (table: string, row: unknown, reason: string) =>
      session.recovery.push({ source: 'legacy_migration', reason, raw: { table, row } });

    for (const row of collections) {
      const grown = row.import_status === 'imported';
      const alreadyRead = grown ? (row.imported_quantity ?? 0) : 0;
      const mark: LegacyImportMark = {
        source: 'user_collections',
        sourceId: row.id,
        lotId: null,
        status: 'imported',
        sourceQuantity: row.quantity,
      };
      session.importMarks.push(mark);

      const parsed = parseObject(row.card_data);
      if (row.card_data && !parsed && !grown) {
        recover(
          'user_collections',
          row,
          'The stored card snapshot could not be read. The holding was kept from its other fields.'
        );
      }
      const fallbackId = grown ? `legacy-c${row.id}+${alreadyRead}` : `legacy-c${row.id}`;
      const fromEntry = parsed !== null && isRecord(parsed.card) && !grown;
      const entry: Record<string, unknown> = fromEntry
        ? { ...parsed }
        : {
            card: { ...(parsed ?? {}), id: row.card_id, name: row.card_name },
            purchasePrice: row.purchase_price,
            purchaseDate: row.purchase_date,
            condition: row.condition,
            notes: row.notes,
          };
      if (fromEntry) {
        if (entry.purchasePrice == null) entry.purchasePrice = row.purchase_price;
        if (entry.purchaseDate == null) entry.purchaseDate = row.purchase_date;
        if (entry.condition == null) entry.condition = row.condition;
        if (entry.notes == null) entry.notes = row.notes;
      }
      entry.id = fromEntry ? (entry.id ?? row.client_vault_id ?? fallbackId) : fallbackId;
      // The row's quantity is what the server counted; the snapshot may be older.
      entry.quantity = (row.quantity ?? 0) - alreadyRead;
      if (entry.notes === null) delete entry.notes;

      let decoded = decodeLegacyVaultEntry(entry);
      if (decoded.ok && decoded.lot.lotId !== fallbackId) {
        const taken =
          planned.has(decoded.lot.lotId) ||
          (await this.getLot(session, decoded.lot.lotId)) !== null;
        if (taken) decoded = decodeLegacyVaultEntry({ ...entry, id: fallbackId });
      }
      if (!decoded.ok) {
        mark.status = 'recovery';
        recover('user_collections', row, decoded.reason);
        continue;
      }
      mark.lotId = decoded.lot.lotId;
      if (planned.has(decoded.lot.lotId) || (await this.getLot(session, decoded.lot.lotId))) {
        continue; // read into a lot before the ledger knew about it
      }
      planned.add(decoded.lot.lotId);
      ops.push({
        origin: 'legacy_migration',
        gameSource: decoded.gameSource,
        op: { type: 'lot.create', lot: decoded.lot },
      });
    }

    if (legacyLots.length > 0) {
      const owned = await allDbRows<{ id: number; card_data: string | null }>(
        this.db,
        'SELECT id, card_data FROM user_collections WHERE user_id = ?',
        [userId]
      );
      const collectionById = new Map(owned.map((row) => [row.id, parseObject(row.card_data)]));

      for (const row of legacyLots) {
        const mark: LegacyImportMark = {
          source: 'portfolio_lots',
          sourceId: row.id,
          lotId: null,
          status: 'imported',
          sourceQuantity: row.quantity,
        };
        session.importMarks.push(mark);

        const open = row.sold_at === null;
        if (open && row.collection_id !== null && collectionById.has(row.collection_id)) {
          // The open lot mirrors a collection row, which is read above.
          mark.status = 'merged';
          continue;
        }

        const linked = row.collection_id === null ? null : collectionById.get(row.collection_id);
        const linkedCard = linked && isRecord(linked.card) ? linked.card : null;
        const lotId = `legacy-l${row.id}`;
        const entry: Record<string, unknown> = {
          id: lotId,
          card: { ...(linkedCard ?? {}), id: row.card_id, name: row.card_name },
          purchasePrice: row.cost_basis,
          purchaseDate: row.acquired_at,
          quantity: row.quantity,
          condition: row.condition,
        };
        if (row.notes !== null) entry.notes = row.notes;
        if (linked && isVaultGame(linked.game)) entry.game = linked.game;
        if (!open && row.realized_pnl !== null) entry.legacyRealizedPnl = row.realized_pnl;

        const decoded = decodeLegacyVaultEntry(entry);
        const salePriceCents = open ? null : dollarsToCents(row.sale_price);
        const soldAtValid = open || Number.isFinite(Date.parse(String(row.sold_at)));
        if (!decoded.ok || (!open && (salePriceCents === null || !soldAtValid))) {
          mark.status = 'recovery';
          recover(
            'portfolio_lots',
            row,
            decoded.ok ? 'The sale has no usable price or date.' : decoded.reason
          );
          continue;
        }
        mark.lotId = lotId;
        if (planned.has(lotId) || (await this.getLot(session, lotId))) continue;
        planned.add(lotId);
        ops.push({
          origin: 'legacy_migration',
          gameSource: decoded.gameSource,
          op: { type: 'lot.create', lot: decoded.lot },
        });
        if (!open && salePriceCents !== null) {
          ops.push({
            origin: 'legacy_migration',
            op: {
              type: 'lot.sell',
              lotId,
              sale: {
                saleId: `legacy-s${row.id}`,
                quantity: decoded.lot.quantity,
                unitPriceCents: salePriceCents,
                feesCents: 0,
                soldAt: String(row.sold_at),
              },
            },
          });
        }
      }
    }

    const outcome = await this.applyInternal(session, 'legacy_import', LEGACY_IMPORT_DEVICE, ops);
    for (const failure of outcome.failed) {
      recover('legacy_import', ops[failure.index].op, failure.message);
    }
  }
}
