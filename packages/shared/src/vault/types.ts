/**
 * Vault sync contract shared by the API and every client.
 *
 * A lot is one acquisition of identical copies. Its `lotId` is minted by the
 * device that records it and never changes, so the same catalog card can be
 * held as any number of lots (two purchases at different prices stay two
 * lots; they are combined for display only).
 *
 * Money is integer cents. An amount that is not known is `null` or an
 * explicit state, never 0.
 */

export const VAULT_CONTRACT_VERSION = 1;

export type VaultGame = 'pokemon' | 'onepiece';
export const VAULT_GAMES: readonly VaultGame[] = ['pokemon', 'onepiece'];

/**
 * What the collector paid per copy.
 * - `known`: an amount they entered or confirmed. 0 is a real answer (gift, pull).
 * - `unknown`: never recorded.
 * - `legacy_unverified`: an older record carries this amount but nothing says
 *   it was really paid (old imports filled the day's market price in). It is
 *   kept, shown as unverified and left out of profit until confirmed.
 */
export type CostBasis =
  | { state: 'known'; unitCents: number }
  | { state: 'unknown' }
  | { state: 'legacy_unverified'; unitCents: number };

export type CostState = CostBasis['state'];

/** How the copies were acquired. Explains a confirmed zero cost. */
export type VaultAcquisition = 'purchase' | 'gift' | 'pull' | 'trade' | 'other';
export const VAULT_ACQUISITIONS: readonly VaultAcquisition[] = [
  'purchase',
  'gift',
  'pull',
  'trade',
  'other',
];

/** A graded slab. Absent on raw copies. */
export interface VaultGrade {
  company: string;
  grade: string;
  certNumber?: string | null;
}

export type VaultLinkKind = 'image' | 'grading_report' | 'binder_pocket';
export const VAULT_LINK_KINDS: readonly VaultLinkKind[] = [
  'image',
  'grading_report',
  'binder_pocket',
];

/**
 * A reference from a lot to something stored elsewhere: a photo, a grading
 * report, a binder pocket. `ref` is owned by the area that stores the target
 * (for example `binder:12/slot:40`). Links change only through `link.put` and
 * `link.remove`; no lot edit or snapshot sync touches them.
 */
export interface VaultLotLink {
  linkId: string;
  kind: VaultLinkKind;
  ref: string;
  data: Record<string, unknown> | null;
  /** Set when the link was removed. Removed links are kept as tombstones. */
  removedAt: string | null;
  version: number;
}

export interface VaultLotLinkInput {
  linkId: string;
  kind: VaultLinkKind;
  ref: string;
  data?: Record<string, unknown> | null;
}

/** One sale out of a lot. A lot can be sold in several parts. */
export interface VaultLotSale {
  saleId: string;
  quantity: number;
  unitPriceCents: number;
  /** Fees and shipping the seller paid for this sale, in total. */
  feesCents: number;
  soldAt: string;
  notes: string | null;
  /**
   * Proceeds less fees less the lot's cost for the copies sold. `null` when
   * the lot's cost is not known: the result is unknown, not a profit.
   */
  realizedCents: number | null;
  /** Set when the sale was reversed; the copies are back in the lot. */
  voidedAt: string | null;
  version: number;
}

export interface VaultLotSaleInput {
  saleId: string;
  quantity: number;
  unitPriceCents: number;
  feesCents?: number;
  soldAt: string;
  notes?: string | null;
}

/** Where a lot's record first came from. */
export type VaultLotOrigin = 'client' | 'legacy_client' | 'legacy_migration' | 'legacy_api';

/** How the lot's game was decided. Only `explicit` came from the collector's device. */
export type VaultGameSource = 'explicit' | 'inferred' | 'legacy_default';

export interface VaultLot {
  lotId: string;
  game: VaultGame;
  cardId: string;
  cardName: string;
  /** Exact print variant, for example `reverseHolofoil`. `null` when the catalog card has one. */
  variant: string | null;
  condition: string;
  /** Copies still held. Sold copies are in `sales`. */
  quantity: number;
  cost: CostBasis;
  acquisition: VaultAcquisition | null;
  acquiredAt: string | null;
  notes: string | null;
  grade: VaultGrade | null;
  /** Catalog snapshot for display (name, set, images). Never used as identity. */
  card: Record<string, unknown> | null;
  /** Fields this contract does not model, carried through unchanged. */
  extra: Record<string, unknown> | null;
  links: VaultLotLink[];
  sales: VaultLotSale[];
  origin: VaultLotOrigin;
  gameSource: VaultGameSource;
  /** Account version at which this lot last changed. */
  version: number;
  createdVersion: number;
  /** Tombstone. A deleted lot keeps its id, sales and links and can be restored. */
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Fields a device supplies when it records a new lot. */
export interface VaultLotInput {
  lotId: string;
  game: VaultGame;
  cardId: string;
  cardName: string;
  variant?: string | null;
  condition: string;
  quantity: number;
  cost: CostBasis;
  acquisition?: VaultAcquisition | null;
  acquiredAt?: string | null;
  notes?: string | null;
  grade?: VaultGrade | null;
  card?: Record<string, unknown> | null;
  extra?: Record<string, unknown> | null;
  links?: VaultLotLinkInput[];
}

/** Editable fields. A key that is absent is left alone; `null` clears it. */
export interface VaultLotPatch {
  cardId?: string;
  cardName?: string;
  variant?: string | null;
  condition?: string;
  quantity?: number;
  cost?: CostBasis;
  acquisition?: VaultAcquisition | null;
  acquiredAt?: string | null;
  notes?: string | null;
  grade?: VaultGrade | null;
  card?: Record<string, unknown> | null;
  extra?: Record<string, unknown> | null;
}

export type VaultOperation =
  | { type: 'lot.create'; lot: VaultLotInput }
  | { type: 'lot.update'; lotId: string; patch: VaultLotPatch }
  /** Deletion always names its game: a delete can never reach outside that scope. */
  | { type: 'lot.delete'; lotId: string; game: VaultGame }
  | { type: 'lot.restore'; lotId: string }
  | { type: 'lot.sell'; lotId: string; sale: VaultLotSaleInput }
  | { type: 'sale.void'; lotId: string; saleId: string }
  | { type: 'link.put'; lotId: string; link: VaultLotLinkInput }
  | { type: 'link.remove'; lotId: string; linkId: string }
  /** Reverse an earlier mutation as a whole. Must be the only operation. */
  | { type: 'mutation.undo'; mutationId: string };

export type VaultOperationType = VaultOperation['type'];

export type VaultMutationKind =
  | 'edit'
  | 'add'
  | 'bundle'
  | 'trade'
  | 'sale'
  | 'import'
  | 'delete'
  | 'undo'
  | 'legacy_sync'
  | 'legacy_import';

export const VAULT_CLIENT_MUTATION_KINDS: readonly VaultMutationKind[] = [
  'edit',
  'add',
  'bundle',
  'trade',
  'sale',
  'import',
  'delete',
  'undo',
];

/**
 * One transaction group: every operation applies, or none does.
 *
 * - `mutationId` makes it idempotent. Sending it again returns the first outcome.
 * - `baseVersion` is the account version the device had seen when the change
 *   was made. A lot that another device changed after that version is a
 *   conflict, returned to the client and never merged silently.
 * - `deviceId` + `seq` order one device's outbox: `seq` starts at 1 and each
 *   mutation is exactly one more than the last one the server recorded for
 *   that device. Tabs that share an outbox share a `deviceId`.
 */
export interface VaultMutation {
  mutationId: string;
  deviceId: string;
  seq: number;
  baseVersion: number;
  kind?: VaultMutationKind;
  /** Collector-facing description, for example "Bundle from the Saturday show". */
  label?: string | null;
  /** Device clock when the change was made. Informational only. */
  clientTime?: string | null;
  ops: VaultOperation[];
}

export interface VaultMutationBatchRequest {
  /** Echo of the `epoch` the device last saw. A mismatch asks for a full reload. */
  epoch?: string | null;
  /** Validate and report what would happen, then change nothing. */
  dryRun?: boolean;
  mutations: VaultMutation[];
}

/** A state the server would not overwrite. The mutation it belongs to changed nothing. */
export type VaultConflictCode =
  /** Another device changed the lot after `baseVersion`. */
  | 'lot_changed'
  /** Another device deleted the lot after `baseVersion`, or it is already deleted. */
  | 'lot_deleted'
  | 'lot_not_found'
  /** `lot.create` for a `lotId` that already exists. */
  | 'lot_exists'
  /** `lot.restore` on a lot that is not deleted. */
  | 'lot_not_deleted'
  /** `lot.delete` named a game the lot does not belong to. */
  | 'scope_mismatch'
  /** A sale asked for more copies than the lot holds. */
  | 'insufficient_quantity'
  /** An edit set zero copies on a lot with no sales. Delete the lot instead. */
  | 'empty_lot'
  | 'sale_exists'
  | 'sale_not_found'
  | 'sale_already_voided'
  /** The `linkId` already belongs to another lot. */
  | 'link_exists'
  | 'link_not_found'
  /** `mutation.undo` of a mutation that does not exist or changed nothing. */
  | 'undo_target_not_found'
  | 'undo_already_undone'
  /** A lot the target touched has changed since, so it cannot be put back as it was. */
  | 'undo_blocked';

export interface VaultConflict {
  code: VaultConflictCode;
  /** Index into the mutation's `ops`. */
  opIndex: number;
  lotId: string | null;
  message: string;
  /** The server's current copy of the lot, tombstones included. `null` when it has none. */
  serverLot: VaultLot | null;
}

/** A mutation the server did not record. Nothing changed and `seq` was not used. */
export type VaultRejectionCode =
  /**
   * An earlier `seq` from this device has not arrived yet. Send that one first.
   * When `expectedSeq` is one the device already had acknowledged, the server
   * lost history (a restore): reload everything, then send what is still
   * pending under a new `deviceId`, numbered from 1.
   */
  | 'out_of_order'
  /** This `seq` was already used by a different mutation. */
  | 'sequence_reused'
  /** This `mutationId` was already used with different contents. */
  | 'mutation_id_reused'
  /** `baseVersion` is newer than the server: the account was restored. Reload everything. */
  | 'base_version_ahead'
  | 'epoch_mismatch';

export type VaultMutationResult =
  | {
      mutationId: string;
      status: 'applied';
      /** True when this is the stored outcome of an earlier delivery. */
      replayed: boolean;
      /** Account version this mutation produced. */
      version: number;
      /** Every lot it touched, as the server holds it now. */
      lots: VaultLot[];
    }
  | {
      /**
       * Nothing changed, but the outcome is recorded: this `seq` is used and
       * this `mutationId` always answers with a conflict. To resolve it, send
       * a new mutation (new id, next `seq`) based on the version just pulled.
       */
      mutationId: string;
      status: 'conflict';
      replayed: boolean;
      conflicts: VaultConflict[];
    }
  | {
      mutationId: string;
      status: 'rejected';
      code: VaultRejectionCode;
      message: string;
      /** True when sending the same mutation again later can succeed. */
      retryable: boolean;
      expectedSeq?: number;
      serverVersion?: number;
    };

export interface VaultMutationBatchResponse {
  contractVersion: number;
  epoch: string;
  /** Account version after the batch. */
  version: number;
  dryRun: boolean;
  /** One result per mutation, in request order. */
  results: VaultMutationResult[];
}

export interface VaultGameCounts {
  /** Lots holding at least one copy. */
  openLots: number;
  copies: number;
  /** Lots with no copies left and at least one sale. */
  soldLots: number;
  deletedLots: number;
}

export interface VaultLotListResponse {
  contractVersion: number;
  epoch: string;
  /** Account version when this page was read. Adopt it after the last page. */
  version: number;
  game: VaultGame | null;
  since: number | null;
  /** True when `since` was newer than the server: discard local state and reload. */
  resyncRequired: boolean;
  /**
   * In version order. A lot that changes while a device is paging comes again
   * on a later page, and a lot deleted meanwhile comes as a tombstone even when
   * tombstones were not asked for, so the last page's `version` is safe to adopt.
   */
  lots: VaultLot[];
  /** Opaque. Send it back as `cursor` with the same `game`, `since` and `includeDeleted`. */
  nextCursor: string | null;
}

export interface VaultStateResponse {
  contractVersion: number;
  epoch: string;
  version: number;
  games: Record<VaultGame, VaultGameCounts>;
  /** Legacy records that could not be read and are waiting in recovery. */
  recoveryCount: number;
}

/** A legacy record the server could not turn into a lot. Kept verbatim. */
export interface VaultRecoveryItem {
  recoveryId: number;
  source: 'legacy_sync' | 'legacy_migration';
  reason: string;
  /** The record exactly as it was received or stored. */
  raw: unknown;
  createdAt: string;
}

export interface VaultRecoveryResponse {
  contractVersion: number;
  items: VaultRecoveryItem[];
}

export type VaultApiErrorCode =
  | 'invalid_request'
  /** For clients to label a 401. The auth layer answers 401 with `{ error }` and no `code`. */
  | 'unauthorized'
  | 'not_found'
  | 'legacy_snapshot_rejected'
  /** 503: the account changed during the write and nothing was saved. Send the request again. */
  | 'busy'
  | 'internal_error';

export interface VaultValidationIssue {
  /** Dotted path into the request body, for example `mutations.0.ops.2.lot.quantity`. */
  path: string;
  message: string;
}

export interface VaultApiError {
  success: false;
  error: string;
  code: VaultApiErrorCode;
  issues?: VaultValidationIssue[];
}

/** A price to mark a lot at. Absent means there is no quote, never $0. */
export interface VaultQuote {
  unitCents: number;
  source: string;
  asOf: string | null;
}

export interface VaultHoldingStats {
  lotId: string;
  game: VaultGame;
  cardId: string;
  cardName: string;
  quantity: number;
  cost: CostBasis;
  quote: VaultQuote | null;
  marketValueCents: number | null;
  /** Known cost for the copies held. `null` when the cost is unknown or unverified. */
  basisCents: number | null;
  /** `null` unless both a quote and a known cost exist. */
  unrealizedCents: number | null;
  /** Gain over known cost, in hundredths of a percent. `null` when the cost is $0 or unknown. */
  unrealizedBps: number | null;
}

export interface VaultStats {
  lots: number;
  copies: number;
  /** Market value of every copy that has a quote. `null` when copies exist and none is quoted. */
  marketValueCents: number | null;
  quotedCopies: number;
  unquotedCopies: number;
  /** Known cost of every copy with a known cost, quoted or not. */
  knownBasisCents: number;
  costKnownCopies: number;
  costUnknownCopies: number;
  costUnverifiedCopies: number;
  /** Sum of unverified legacy amounts. Shown for review; excluded from every profit figure. */
  unverifiedBasisCents: number;
  /** Copies with both a quote and a known cost: the only ones a gain can be stated for. */
  comparableCopies: number;
  comparableMarketValueCents: number;
  comparableBasisCents: number;
  /** `comparableMarketValueCents - comparableBasisCents`. `null` when nothing is comparable. */
  unrealizedCents: number | null;
  unrealizedBps: number | null;
  saleCount: number;
  proceedsCents: number;
  /** Realized result over sales whose lot cost is known. `null` when there is none. */
  realizedCents: number | null;
  realizedSaleCount: number;
  /** Sales whose result is unknown because the lot's cost is. */
  unknownResultSaleCount: number;
  holdings: VaultHoldingStats[];
}

export interface VaultStatsResponse {
  contractVersion: number;
  version: number;
  game: VaultGame | null;
  stats: VaultStats;
}

export interface VaultExport {
  contractVersion: number;
  exportedAt: string;
  epoch: string;
  version: number;
  lots: VaultLot[];
  recovery: VaultRecoveryItem[];
}
