/**
 * Requests and responses of the Card Show Mode API, mounted at /api/show.
 * Every route but the seller view needs the signed-in collector.
 *
 *   PUT    /sessions/:sessionId                        ShowSessionInput        -> ShowSessionState
 *   GET    /sessions                                                           -> ShowSession[]
 *   GET    /sessions/:sessionId                                                -> ShowSessionState
 *   POST   /sessions/:sessionId/close                                          -> ShowSessionState
 *   GET    /sessions/:sessionId/summary                                        -> ShowDaySummary
 *   PUT    /sessions/:sessionId/stack/:itemId          ShowStackItemInput      -> ShowSessionState
 *   DELETE /sessions/:sessionId/stack/:itemId                                  -> ShowSessionState
 *   PUT    /sessions/:sessionId/offers/:offerId        ShowOfferInput          -> ShowOffer
 *   POST   /sessions/:sessionId/offers/:offerId/decline { reason? }            -> ShowOffer
 *   POST   /sessions/:sessionId/offers/:offerId/share   { ttlMinutes? }        -> ShowOfferShare
 *   DELETE /sessions/:sessionId/offers/:offerId/share                          -> { revoked }
 *   POST   /sessions/:sessionId/offers/:offerId/preview ShowAcceptInput        -> ShowAcceptancePreview
 *   POST   /sessions/:sessionId/offers/:offerId/accept  ShowAcceptRequest      -> ShowTransaction
 *   POST   /transactions/:transactionId/undo                                   -> ShowTransaction
 *   GET    /offer/:token                    (no sign-in)                       -> SellerOffer
 *
 * Ids (`sessionId`, `itemId`, `offerId`) are minted by the device, so every
 * PUT can be retried offline without creating a second record. Saving an
 * offer buys nothing: only `accept` with `confirm: true` and an idempotency
 * key records a purchase, and sending it again returns the first outcome.
 */

import type { Cents, RatePpm } from '../cost';
import type { VaultLot } from '../vault';
import type { AllocationChoice, BundleAllocation } from './allocation';
import type { DaySummary } from './summary';
import type {
  ShowGame,
  ShowGradingCase,
  ShowReference,
  ShowSettings,
  ShowStackItem,
  UnknownTreatment,
} from './types';

export interface ShowSessionInput {
  name: string;
  game?: ShowGame | null;
  budgetCents: Cents;
  /** Overrides of `DEFAULT_SHOW_SETTINGS`. */
  settings?: Partial<ShowSettings> | null;
  /** What was chosen before leaving: favourite sets, active binders, trade pile, wanted prints. */
  prep?: Record<string, unknown> | null;
}

export interface ShowSession {
  sessionId: string;
  name: string;
  game: ShowGame | null;
  budgetCents: Cents;
  settings: Partial<ShowSettings> | null;
  prep: Record<string, unknown> | null;
  status: 'open' | 'closed';
  startedAt: string;
  closedAt: string | null;
  updatedAt: string;
}

export type ShowItemSource = 'scan' | 'search' | 'kit';

export interface ShowStackItemInput {
  game: ShowGame;
  cardId: string;
  cardName: string;
  variant?: string | null;
  condition: string;
  quantity: number;
  askCents?: Cents | null;
  reference: ShowReference;
  unknownTreatment?: UnknownTreatment | null;
  grading?: ShowGradingCase | null;
  source?: ShowItemSource;
  /** Catalog snapshot for display (set, number, images). */
  card?: Record<string, unknown> | null;
}

export interface ShowStackRecord extends ShowStackItem {
  source: ShowItemSource;
  card: Record<string, unknown> | null;
  addedAt: string;
  updatedAt: string;
}

/** A card the collector hands over, out of one of their vault lots. */
export interface ShowTradeLine {
  lotId: string;
  quantity: number;
  /** Credit the seller gives for the copies on this line. */
  creditCents: Cents;
}

export interface ShowOfferInput {
  /** Stack items in the offer. Each is copied into the offer as it stands now. */
  itemIds: string[];
  /** Cash to hand over. */
  cashCents: Cents;
  tradeLines?: ShowTradeLine[];
  /** Seller percentage the credit was agreed at, for the record. */
  tradePercentPpm?: RatePpm | null;
  note?: string | null;
}

/** `failed`: the offer was accepted but the vault refused the purchase. Make a new offer. */
export type ShowOfferStatus = 'draft' | 'declined' | 'accepted' | 'undone' | 'failed';

export interface ShowOffer {
  offerId: string;
  sessionId: string;
  status: ShowOfferStatus;
  lines: ShowStackRecord[];
  tradeLines: ShowTradeLine[];
  cashCents: Cents;
  tradeCreditCents: Cents;
  /** Cash plus trade credit: the price the cards are bought for. */
  totalCents: Cents;
  tradePercentPpm: RatePpm | null;
  note: string | null;
  declineReason: string | null;
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
}

export interface ShowOfferShare {
  /** Shown once. Only its hash is stored. */
  token: string;
  /** Path of the seller-facing screen. */
  path: string;
  expiresAt: string;
}

export interface ShowPocket {
  binderId: number;
  slotId: number;
}

export interface ShowAcceptInput {
  /** Choices for the bundle allocation, by `itemId`. */
  choices?: Record<string, AllocationChoice>;
  /** Binder pockets the collector confirmed, by `itemId`. */
  pockets?: Record<string, ShowPocket>;
  /** Device time of the purchase. */
  acquiredAt?: string | null;
  /** Needed to record a purchase that costs more cash than the budget has left. */
  acceptOverBudget?: boolean;
}

export interface ShowAcceptRequest extends ShowAcceptInput {
  /** Must be `true`. Anything else is a preview. */
  confirm: true;
  /** One key per decision to buy. Retries send the same key. */
  idempotencyKey: string;
}

export interface ShowPlannedLot {
  /** The vault lot this becomes. Derived from the offer, so a preview already names it. */
  lotId: string;
  itemId: string;
  cardId: string;
  cardName: string;
  quantity: number;
  unitCents: Cents;
  referenceUnitCents: Cents | null;
  pocketRef: string | null;
}

export interface ShowWant {
  game: string;
  cardId: string;
  cardName: string;
}

export interface ShowAcceptancePreview {
  /** `ok`: accepting would record exactly this. Otherwise nothing can be recorded yet. */
  status: 'ok' | 'needs-choice' | 'invalid' | 'over-budget';
  message: string | null;
  allocation: BundleAllocation;
  lots: ShowPlannedLot[];
  tradeOut: Array<ShowTradeLine & { cardName: string; costUnitCents: Cents | null }>;
  wantsResolved: ShowWant[];
  budget: {
    budgetCents: Cents;
    spentCents: Cents;
    leftCents: Cents;
    afterCents: Cents;
    overCents: Cents;
  };
}

export type ShowTransactionStatus = 'pending' | 'applied' | 'undone' | 'failed';

export interface ShowTransaction {
  transactionId: string;
  sessionId: string;
  offerId: string;
  /** Read from the vault's own record of the transaction group, never kept as a second copy. */
  status: ShowTransactionStatus;
  /** True when this answer is the stored outcome of an earlier request. */
  replayed: boolean;
  cashCents: Cents;
  tradeCreditCents: Cents;
  vaultMutationId: string;
  lots: ShowPlannedLot[];
  /** The lots as the vault holds them, when this request created or reversed them. */
  vaultLots: VaultLot[];
  wantsResolved: ShowWant[];
  budget: { budgetCents: Cents; spentCents: Cents; leftCents: Cents; overCents: Cents };
  createdAt: string;
}

export interface ShowSessionState {
  contractVersion: number;
  session: ShowSession;
  budget: { budgetCents: Cents; spentCents: Cents; leftCents: Cents; overCents: Cents };
  stack: ShowStackRecord[];
  offers: ShowOffer[];
  transactions: ShowTransaction[];
}

export interface ShowDaySummary {
  contractVersion: number;
  sessionId: string;
  summary: DaySummary;
  transactions: ShowTransaction[];
}

export type ShowApiErrorCode =
  | 'invalid_request'
  | 'not_found'
  /** `accept` without `confirm: true`. Nothing was recorded. */
  | 'confirmation_required'
  | 'idempotency_key_reused'
  | 'offer_already_decided'
  /** The preview is not `ok`; the response carries it as `preview`. */
  | 'not_ready'
  | 'vault_conflict'
  | 'undo_blocked'
  | 'busy'
  | 'internal_error';
