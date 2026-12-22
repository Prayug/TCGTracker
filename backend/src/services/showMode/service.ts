import { createHash, randomBytes } from 'crypto';
import type { Database } from 'sqlite3';
import { parseVaultMutationBatch, show } from '@tcgtracker/shared';
import type { VaultLot, VaultMutation, VaultOperation } from '@tcgtracker/shared';
import type { PortfolioService } from '../portfolioService';
import { allDbRows, getDbRow, runDb } from '../../utils/dbAsync';
import type { PocketsPort, VaultLedgerPort, WantSnapshot, WantsPort } from './ports';

export class ShowError extends Error {
  constructor(
    readonly code: show.ShowApiErrorCode,
    message: string,
    readonly status = 400,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export interface ShowModeDeps {
  vault: PortfolioService;
  ledger: VaultLedgerPort;
  wants: WantsPort;
  pockets: PocketsPort;
  now?: () => Date;
  newToken?: () => string;
}

interface SessionRow {
  session_id: string;
  name: string;
  game: show.ShowGame | null;
  budget_cents: number;
  settings_json: string | null;
  prep_json: string | null;
  status: 'open' | 'closed';
  started_at: string;
  closed_at: string | null;
  updated_at: string;
}

interface OfferRow {
  session_id: string;
  offer_id: string;
  status: 'draft' | 'declined';
  cash_cents: number;
  trade_credit_cents: number;
  trade_percent_ppm: number | null;
  lines_json: string;
  trade_lines_json: string;
  note: string | null;
  decline_reason: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
}

interface TransactionRow {
  session_id: string;
  offer_id: string;
  transaction_id: string;
  idempotency_key: string;
  request_hash: string;
  vault_mutation_id: string;
  vault_device_id: string;
  undo_attempts: number;
  cash_cents: number;
  trade_credit_cents: number;
  plan_json: string;
  wants_resolved_at: string | null;
  created_at: string;
}

type TradeOut = show.ShowAcceptancePreview['tradeOut'][number];

/** Everything acceptance will do, fixed when the decision is first recorded. */
interface Plan {
  transactionId: string;
  kind: 'bundle' | 'trade';
  lots: show.ShowPlannedLot[];
  ops: VaultOperation[];
  wants: WantSnapshot[];
  tradeOut: TradeOut[];
  label: string;
  acquiredAt: string;
}

type Budget = show.ShowSessionState['budget'];

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** JSON with object keys in a fixed order, so equal requests hash equally. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stable(inner)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const parse = <T>(json: string | null, fallback: T): T =>
  json ? (JSON.parse(json) as T) : fallback;

/** The driver's errors can come from another realm (a test runner's sandbox), so no instanceof. */
const errorMessage = (error: unknown): string | null => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : null;
};

const isUniqueViolation = (error: unknown): boolean =>
  /UNIQUE constraint failed/.test(errorMessage(error) ?? '');

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

function toSession(row: SessionRow): show.ShowSession {
  return {
    sessionId: row.session_id,
    name: row.name,
    game: row.game,
    budgetCents: row.budget_cents,
    settings: parse<Partial<show.ShowSettings> | null>(row.settings_json, null),
    prep: parse<Record<string, unknown> | null>(row.prep_json, null),
    status: row.status,
    startedAt: row.started_at,
    closedAt: row.closed_at,
    updatedAt: row.updated_at,
  };
}

/** The vault's field names in a collector's words, for the one message that quotes its rules. */
const VAULT_FIELD_WORDS: Record<string, string> = {
  acquiredAt: 'the purchase date',
  clientTime: 'the purchase date',
  soldAt: 'the purchase date',
  cardName: 'a card name',
  cardId: 'a card',
  condition: 'a condition',
  variant: 'a print variant',
  quantity: 'a quantity',
  card: 'a card snapshot',
  ref: 'a binder pocket',
};

export const SHOW_SHARE_DEFAULT_MINUTES = 120;
export const SHOW_SHARE_MAX_MINUTES = 7 * 24 * 60;

/** Each new try means another purchase was recorded in the session, so this is never near in use. */
const MAX_ACCEPT_TRIES = 20;

/** For a statement on `show_offers`: nobody has recorded a purchase of the row's offer. */
const NO_PURCHASE_OF_OFFER = `NOT EXISTS (
  SELECT 1 FROM show_transactions t
  WHERE t.user_id = show_offers.user_id AND t.session_id = show_offers.session_id
    AND t.offer_id = show_offers.offer_id)`;

/** For any statement: the offer named by (user, session, offer) has not been declined. */
const OFFER_IS_DRAFT = `EXISTS (
  SELECT 1 FROM show_offers
  WHERE user_id = ? AND session_id = ? AND offer_id = ? AND status = 'draft')`;

export class ShowModeService {
  private readonly now: () => Date;
  private readonly newToken: () => string;

  constructor(
    private readonly db: Database,
    private readonly deps: ShowModeDeps
  ) {
    this.now = deps.now ?? (() => new Date());
    this.newToken = deps.newToken ?? (() => randomBytes(32).toString('base64url'));
  }

  /* ------------------------------ sessions ------------------------------ */

  async putSession(
    userId: number,
    sessionId: string,
    input: show.ShowSessionInput
  ): Promise<show.ShowSessionState> {
    const now = this.now().toISOString();
    await runDb(
      this.db,
      `INSERT INTO show_sessions
         (user_id, session_id, name, game, budget_cents, settings_json, prep_json, status,
          started_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
       ON CONFLICT(user_id, session_id) DO UPDATE SET
         name = excluded.name,
         game = excluded.game,
         budget_cents = excluded.budget_cents,
         settings_json = excluded.settings_json,
         prep_json = excluded.prep_json,
         updated_at = excluded.updated_at`,
      [
        userId,
        sessionId,
        input.name,
        input.game ?? null,
        input.budgetCents,
        input.settings ? JSON.stringify(input.settings) : null,
        input.prep ? JSON.stringify(input.prep) : null,
        now,
        now,
        now,
      ]
    );
    return this.getSessionState(userId, sessionId);
  }

  async listSessions(userId: number): Promise<show.ShowSession[]> {
    const rows = await allDbRows<SessionRow>(
      this.db,
      'SELECT * FROM show_sessions WHERE user_id = ? ORDER BY started_at DESC, id DESC',
      [userId]
    );
    return rows.map(toSession);
  }

  async closeSession(userId: number, sessionId: string): Promise<show.ShowSessionState> {
    await this.session(userId, sessionId);
    const now = this.now().toISOString();
    await runDb(
      this.db,
      `UPDATE show_sessions SET status = 'closed', closed_at = COALESCE(closed_at, ?), updated_at = ?
       WHERE user_id = ? AND session_id = ?`,
      [now, now, userId, sessionId]
    );
    return this.getSessionState(userId, sessionId);
  }

  async getSessionState(userId: number, sessionId: string): Promise<show.ShowSessionState> {
    const session = await this.session(userId, sessionId);
    const transactions = await this.transactions(userId, sessionId);
    const byOffer = new Map(transactions.map((entry) => [entry.offerId, entry]));
    const offers = await allDbRows<OfferRow>(
      this.db,
      'SELECT * FROM show_offers WHERE user_id = ? AND session_id = ? ORDER BY id',
      [userId, sessionId]
    );
    return {
      contractVersion: show.SHOW_CONTRACT_VERSION,
      session: toSession(session),
      budget: this.budgetOf(session, transactions),
      stack: await this.stack(userId, sessionId),
      offers: offers.map((row) => this.toOffer(row, byOffer.get(row.offer_id) ?? null)),
      transactions,
    };
  }

  /* ------------------------------- stack -------------------------------- */

  async putStackItem(
    userId: number,
    sessionId: string,
    itemId: string,
    input: show.ShowStackItemInput
  ): Promise<show.ShowSessionState> {
    await this.session(userId, sessionId);
    const now = this.now().toISOString();
    const existing = await getDbRow<{ item_json: string }>(
      this.db,
      'SELECT item_json FROM show_stack_items WHERE user_id = ? AND session_id = ? AND item_id = ?',
      [userId, sessionId, itemId]
    );
    const record: show.ShowStackRecord = {
      itemId,
      game: input.game,
      cardId: input.cardId,
      cardName: input.cardName,
      variant: input.variant ?? null,
      condition: input.condition,
      quantity: input.quantity,
      askCents: input.askCents ?? null,
      reference: input.reference,
      unknownTreatment: input.unknownTreatment ?? null,
      grading: input.grading ?? null,
      source: input.source ?? 'search',
      card: input.card ?? null,
      addedAt: existing
        ? parse<show.ShowStackRecord>(existing.item_json, null as never).addedAt
        : now,
      updatedAt: now,
    };
    await runDb(
      this.db,
      `INSERT INTO show_stack_items
         (user_id, session_id, item_id, quantity, ask_cents, reference_unit_cents, item_json,
          removed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT(user_id, session_id, item_id) DO UPDATE SET
         quantity = excluded.quantity,
         ask_cents = excluded.ask_cents,
         reference_unit_cents = excluded.reference_unit_cents,
         item_json = excluded.item_json,
         removed_at = NULL,
         updated_at = excluded.updated_at`,
      [
        userId,
        sessionId,
        itemId,
        record.quantity,
        record.askCents,
        record.reference.unitCents,
        JSON.stringify(record),
        now,
        now,
      ]
    );
    return this.getSessionState(userId, sessionId);
  }

  async removeStackItem(
    userId: number,
    sessionId: string,
    itemId: string
  ): Promise<show.ShowSessionState> {
    await this.session(userId, sessionId);
    const now = this.now().toISOString();
    await runDb(
      this.db,
      `UPDATE show_stack_items SET removed_at = COALESCE(removed_at, ?), updated_at = ?
       WHERE user_id = ? AND session_id = ? AND item_id = ?`,
      [now, now, userId, sessionId, itemId]
    );
    return this.getSessionState(userId, sessionId);
  }

  /* ------------------------------- offers ------------------------------- */

  /** Save an offer. This is a quote: it changes no holding and no budget. */
  async putOffer(
    userId: number,
    sessionId: string,
    offerId: string,
    input: show.ShowOfferInput
  ): Promise<show.ShowOffer> {
    await this.session(userId, sessionId);
    const existing = await this.offerRow(userId, sessionId, offerId);
    if ((await this.decided(userId, sessionId, offerId)) || existing?.status === 'declined') {
      throw new ShowError('offer_already_decided', 'This offer was already decided.', 409);
    }
    const stack = await this.stack(userId, sessionId);
    const byId = new Map(stack.map((item) => [item.itemId, item]));
    const lines: show.ShowStackRecord[] = [];
    for (const itemId of input.itemIds) {
      const item = byId.get(itemId);
      if (!item) throw new ShowError('invalid_request', `${itemId} is not in the stack.`, 400);
      lines.push(item);
    }
    const tradeLines = input.tradeLines ?? [];
    const tradeCreditCents = tradeLines.reduce((sum, line) => sum + line.creditCents, 0);
    const now = this.now().toISOString();
    // The offer can be decided after the check above, so the write checks again itself.
    const { changes } = await runDb(
      this.db,
      `INSERT INTO show_offers
         (user_id, session_id, offer_id, status, cash_cents, trade_credit_cents, trade_percent_ppm,
          lines_json, trade_lines_json, note, created_at, updated_at)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, session_id, offer_id) DO UPDATE SET
         cash_cents = excluded.cash_cents,
         trade_credit_cents = excluded.trade_credit_cents,
         trade_percent_ppm = excluded.trade_percent_ppm,
         lines_json = excluded.lines_json,
         trade_lines_json = excluded.trade_lines_json,
         note = excluded.note,
         updated_at = excluded.updated_at
       WHERE show_offers.status = 'draft' AND ${NO_PURCHASE_OF_OFFER}`,
      [
        userId,
        sessionId,
        offerId,
        input.cashCents,
        tradeCreditCents,
        input.tradePercentPpm ?? null,
        JSON.stringify(lines),
        JSON.stringify(tradeLines),
        input.note ?? null,
        now,
        now,
      ]
    );
    if (changes === 0) {
      throw new ShowError('offer_already_decided', 'This offer was already decided.', 409);
    }
    return this.offer(userId, sessionId, offerId);
  }

  /** Keep a declined offer for the collector's own record and close its seller link. */
  async declineOffer(
    userId: number,
    sessionId: string,
    offerId: string,
    reason: string | null
  ): Promise<show.ShowOffer> {
    const row = await this.requireOffer(userId, sessionId, offerId);
    if (await this.decided(userId, sessionId, offerId)) {
      throw new ShowError('offer_already_decided', 'This offer was already accepted.', 409);
    }
    if (row.status !== 'declined') {
      const now = this.now().toISOString();
      // One statement decides: a purchase recorded since the check above wins, and
      // acceptOffer's INSERT refuses an offer this statement declined first.
      const { changes } = await runDb(
        this.db,
        `UPDATE show_offers SET status = 'declined', decline_reason = ?, decided_at = ?, updated_at = ?
         WHERE user_id = ? AND session_id = ? AND offer_id = ? AND status = 'draft'
           AND ${NO_PURCHASE_OF_OFFER}`,
        [reason, now, now, userId, sessionId, offerId]
      );
      if (changes === 0 && (await this.transactionForOffer(userId, sessionId, offerId))) {
        throw new ShowError('offer_already_decided', 'This offer was already accepted.', 409);
      }
      // Otherwise a twin of this request declined it first, which is the answer asked for.
      await this.revokeShares(userId, sessionId, offerId);
    }
    return this.offer(userId, sessionId, offerId);
  }

  /* --------------------------- seller-facing view --------------------------- */

  async shareOffer(
    userId: number,
    sessionId: string,
    offerId: string,
    ttlMinutes = SHOW_SHARE_DEFAULT_MINUTES
  ): Promise<show.ShowOfferShare> {
    const row = await this.requireOffer(userId, sessionId, offerId);
    if (row.status === 'declined') {
      throw new ShowError('offer_already_decided', 'A declined offer cannot be shared.', 409);
    }
    const now = this.now();
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000).toISOString();
    const lines = parse<show.ShowStackRecord[]>(row.lines_json, []);
    const tradeLines = parse<show.ShowTradeLine[]>(row.trade_lines_json, []);
    const lots = tradeLines.length > 0 ? await this.vaultLots(userId) : new Map<string, VaultLot>();
    const describe = (
      card: Record<string, unknown> | null
    ): Pick<show.SellerOfferCard, 'setName' | 'number' | 'imageUrl'> => {
      const set = card?.set as Record<string, unknown> | undefined;
      const images = card?.images as Record<string, unknown> | undefined;
      return {
        setName: text(card?.setName) ?? text(set?.name),
        number: text(card?.number),
        imageUrl: text(card?.imageUrl) ?? text(images?.small),
      };
    };
    // Built from named fields only: nothing private on the offer can ride along.
    const payload = show.buildSellerOffer({
      cards: lines.map((line) => ({
        name: line.cardName,
        game: line.game,
        variant: line.variant,
        condition: line.condition,
        quantity: line.quantity,
        ...describe(line.card),
      })),
      tradeCards: tradeLines.map((line) => {
        const lot = lots.get(line.lotId);
        return {
          name: lot?.cardName ?? 'Card',
          game: lot?.game,
          variant: lot?.variant ?? null,
          condition: lot?.condition,
          quantity: line.quantity,
          ...describe(lot?.card ?? null),
        };
      }),
      cashCents: row.cash_cents,
      tradeCreditCents: row.trade_credit_cents,
      createdAt: now.toISOString(),
      expiresAt,
    });
    const token = this.newToken();
    // A decline revokes the links it finds, so a link must not appear after one.
    const { changes } = await runDb(
      this.db,
      `INSERT INTO show_offer_shares
         (token_hash, user_id, session_id, offer_id, payload_json, expires_at, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${OFFER_IS_DRAFT}`,
      [
        sha256(token),
        userId,
        sessionId,
        offerId,
        JSON.stringify(payload),
        expiresAt,
        now.toISOString(),
        userId,
        sessionId,
        offerId,
      ]
    );
    if (changes === 0) {
      throw new ShowError('offer_already_decided', 'A declined offer cannot be shared.', 409);
    }
    return { token, path: `/show/offer/${token}`, expiresAt };
  }

  async revokeShares(userId: number, sessionId: string, offerId: string): Promise<number> {
    const { changes } = await runDb(
      this.db,
      `UPDATE show_offer_shares SET revoked_at = ?
       WHERE user_id = ? AND session_id = ? AND offer_id = ? AND revoked_at IS NULL`,
      [this.now().toISOString(), userId, sessionId, offerId]
    );
    return changes;
  }

  /** The stored projection for a live token, or `null`. Reads nothing but that projection. */
  async getSellerOffer(token: string): Promise<show.SellerOffer | null> {
    const row = await getDbRow<{
      payload_json: string;
      expires_at: string;
      revoked_at: string | null;
    }>(
      this.db,
      'SELECT payload_json, expires_at, revoked_at FROM show_offer_shares WHERE token_hash = ?',
      [sha256(token)]
    );
    if (!row || row.revoked_at !== null) return null;
    if (Date.parse(row.expires_at) <= this.now().getTime()) return null;
    return JSON.parse(row.payload_json) as show.SellerOffer;
  }

  /* ----------------------------- acceptance ----------------------------- */

  /** Exactly what accepting would record. Changes nothing. */
  async previewAcceptance(
    userId: number,
    sessionId: string,
    offerId: string,
    input: show.ShowAcceptInput
  ): Promise<show.ShowAcceptancePreview> {
    return (await this.plan(userId, sessionId, offerId, input)).preview;
  }

  /**
   * Record the purchase. The lots, the sales of traded cards and their pocket
   * links are one vault transaction group, and that group is the purchase:
   * the budget and the offer's status are read from it. The idempotency key
   * finds the first decision again, so a retry can never buy twice.
   */
  async acceptOffer(
    userId: number,
    sessionId: string,
    offerId: string,
    request: show.ShowAcceptRequest
  ): Promise<show.ShowTransaction> {
    if (request.confirm !== true) {
      throw new ShowError(
        'confirmation_required',
        'Nothing was recorded. Confirm the purchase to record it.',
        400
      );
    }
    const { idempotencyKey } = request;
    const input: show.ShowAcceptInput = {
      choices: request.choices,
      pockets: request.pockets,
      acquiredAt: request.acquiredAt,
      acceptOverBudget: request.acceptOverBudget,
    };
    const requestHash = sha256(stable({ sessionId, offerId, input }));

    let row = await this.recordedDecision(userId, sessionId, offerId, idempotencyKey);
    for (let tries = 1; !row; tries += 1) {
      const offer = await this.requireOffer(userId, sessionId, offerId);
      if (offer.status === 'declined') {
        throw new ShowError('offer_already_decided', 'This offer was declined.', 409);
      }
      // The plan is built from this same read of the offer, so the cash recorded below
      // matches the lots it plans.
      const { preview, plan, purchasesSeen } = await this.plan(
        userId,
        sessionId,
        offerId,
        input,
        offer
      );
      if (plan) {
        try {
          // One statement decides. It records nothing if the offer was declined since it
          // was read, or if the session gained a purchase the plan's budget did not count.
          await runDb(
            this.db,
            `INSERT INTO show_transactions
             (user_id, session_id, offer_id, transaction_id, idempotency_key, request_hash,
              vault_mutation_id, vault_device_id, cash_cents, trade_credit_cents, plan_json, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE ${OFFER_IS_DRAFT}
             AND (SELECT COUNT(*) FROM show_transactions WHERE user_id = ? AND session_id = ?) = ?`,
            [
              userId,
              sessionId,
              offerId,
              plan.transactionId,
              idempotencyKey,
              requestHash,
              `show:${plan.transactionId}`,
              `show:${plan.transactionId}`,
              offer.cash_cents,
              offer.trade_credit_cents,
              JSON.stringify(plan),
              this.now().toISOString(),
              userId,
              sessionId,
              offerId,
              userId,
              sessionId,
              purchasesSeen,
            ]
          );
        } catch (error) {
          // Another request recorded this offer, or used this key, first: the look below finds which.
          if (!isUniqueViolation(error)) throw error;
        }
      }
      // Another request may have recorded this offer since the first look. A twin with
      // this key is replayed, even when its purchase is what made this plan refuse (the
      // budget it spent, a lot it sold); a decision under another key wins the offer.
      row = await this.recordedDecision(userId, sessionId, offerId, idempotencyKey);
      if (!row && !plan) {
        throw new ShowError(
          'not_ready',
          preview.message ?? 'This offer cannot be recorded yet.',
          422,
          {
            preview,
          }
        );
      }
      // Still nothing: the offer was declined, or another offer's purchase came first.
      // Look at the offer again and plan against what is recorded now.
      if (!row && tries >= MAX_ACCEPT_TRIES) {
        throw new ShowError('busy', 'Other purchases are being recorded. Try again.', 503);
      }
    }
    if (
      row.request_hash !== requestHash ||
      row.session_id !== sessionId ||
      row.offer_id !== offerId
    ) {
      throw new ShowError(
        'idempotency_key_reused',
        'This key was already used for a different purchase.',
        409
      );
    }
    return this.settle(userId, row);
  }

  /** Send the recorded decision to the vault if it is not there yet, then finish the wishlist. */
  private async settle(userId: number, row: TransactionRow): Promise<show.ShowTransaction> {
    const plan = parse<Plan>(row.plan_json, null as never);
    let vaultLots: VaultLot[] = [];
    let entry = await this.deps.ledger.find(userId, row.vault_mutation_id);
    // The vault already holding the group means this request is a repeat.
    let replayed = entry !== null;
    if (!entry) {
      const result = await this.sendToVault(userId, {
        mutationId: row.vault_mutation_id,
        deviceId: row.vault_device_id,
        seq: 1,
        kind: plan.kind,
        label: plan.label,
        clientTime: plan.acquiredAt,
        ops: plan.ops,
      });
      if (result.status === 'rejected') {
        throw new ShowError(
          result.retryable ? 'busy' : 'vault_conflict',
          result.message,
          result.retryable ? 503 : 409,
          { vaultCode: result.code }
        );
      }
      replayed = result.replayed;
      if (result.status === 'applied') vaultLots = result.lots;
      entry = await this.deps.ledger.find(userId, row.vault_mutation_id);
    }
    if (entry?.status === 'applied' && entry.undoneBy === null && row.wants_resolved_at === null) {
      await this.resolveWants(userId, row, plan.wants);
    }
    const view = await this.transactionView(userId, row, replayed, vaultLots);
    if (view.status === 'failed') {
      throw new ShowError('vault_conflict', 'The vault would not record this purchase.', 409, {
        transaction: view,
      });
    }
    return view;
  }

  /**
   * Take the bought cards off the wishlist, once. The step is claimed before anything
   * is removed, so an undo that overlaps it sees the claim and restores the entries;
   * and the vault is read again afterwards, because that undo may have restored them
   * before they were removed here. Restoring twice is harmless.
   */
  private async resolveWants(
    userId: number,
    row: TransactionRow,
    wants: WantSnapshot[]
  ): Promise<void> {
    const claim = await runDb(
      this.db,
      `UPDATE show_transactions SET wants_resolved_at = ?
       WHERE user_id = ? AND transaction_id = ? AND wants_resolved_at IS NULL`,
      [this.now().toISOString(), userId, row.transaction_id]
    );
    if (claim.changes === 0) return;
    let failure: { error: unknown } | null = null;
    try {
      await this.deps.wants.resolve(userId, wants);
    } catch (error) {
      failure = { error };
    }
    const entry = await this.deps.ledger.find(userId, row.vault_mutation_id);
    if (entry && entry.undoneBy !== null) {
      await this.restoreWants(userId, row.transaction_id, wants);
    } else if (failure) {
      // Give the claim back, so the retry this error asks for finishes the step.
      await this.releaseWants(userId, row.transaction_id);
    }
    if (failure) throw failure.error;
  }

  /** Put the entries back, then drop the claim: a fault in between leaves it for the next undo. */
  private async restoreWants(
    userId: number,
    transactionId: string,
    wants: WantSnapshot[]
  ): Promise<void> {
    await this.deps.wants.restore(userId, wants);
    await this.releaseWants(userId, transactionId);
  }

  private async releaseWants(userId: number, transactionId: string): Promise<void> {
    await runDb(
      this.db,
      'UPDATE show_transactions SET wants_resolved_at = NULL WHERE user_id = ? AND transaction_id = ?',
      [userId, transactionId]
    );
  }

  /** Reverse a purchase as a whole: the lots, the traded cards, the budget and the wishlist. */
  async undoTransaction(userId: number, transactionId: string): Promise<show.ShowTransaction> {
    const row = await getDbRow<TransactionRow>(
      this.db,
      'SELECT * FROM show_transactions WHERE user_id = ? AND transaction_id = ?',
      [userId, transactionId]
    );
    if (!row) throw new ShowError('not_found', 'There is no such purchase.', 404);
    const plan = parse<Plan>(row.plan_json, null as never);
    const entry = await this.deps.ledger.find(userId, row.vault_mutation_id);
    if (!entry || entry.status !== 'applied') {
      throw new ShowError(
        'vault_conflict',
        'This purchase was never recorded, so there is nothing to undo.',
        409
      );
    }
    let replayed = true;
    let vaultLots: VaultLot[] = [];
    if (entry.undoneBy === null) {
      replayed = false;
      const attempt = row.undo_attempts + 1;
      const result = await this.sendToVault(userId, {
        mutationId: `${row.vault_mutation_id}:undo:${attempt}`,
        deviceId: row.vault_device_id,
        seq: 1 + attempt,
        kind: 'undo',
        label: `Undo: ${plan.label}`,
        clientTime: this.now().toISOString(),
        ops: [{ type: 'mutation.undo', mutationId: row.vault_mutation_id }],
      });
      if (result.status === 'conflict') {
        // The vault keeps the refusal under this id, so the next try needs a new one.
        await runDb(
          this.db,
          'UPDATE show_transactions SET undo_attempts = ? WHERE user_id = ? AND transaction_id = ?',
          [attempt, userId, transactionId]
        );
        throw new ShowError(
          'undo_blocked',
          result.conflicts[0]?.message ?? 'This purchase can no longer be undone as a whole.',
          409,
          { conflicts: result.conflicts }
        );
      }
      if (result.status === 'rejected') {
        if (result.expectedSeq !== undefined) {
          await runDb(
            this.db,
            'UPDATE show_transactions SET undo_attempts = ? WHERE user_id = ? AND transaction_id = ?',
            [Math.max(0, result.expectedSeq - 2), userId, transactionId]
          );
        }
        throw new ShowError('busy', result.message, 503);
      }
      vaultLots = result.lots;
    }
    // Read again: the purchase's wishlist step may have started since this request did.
    const latest = await this.transactionForOffer(userId, row.session_id, row.offer_id);
    if (latest && latest.wants_resolved_at !== null) {
      await this.restoreWants(userId, transactionId, plan.wants);
    }
    return this.transactionView(userId, row, replayed, vaultLots);
  }

  /* ------------------------------- summary ------------------------------- */

  async getSummary(userId: number, sessionId: string): Promise<show.ShowDaySummary> {
    const session = await this.session(userId, sessionId);
    const rows = await this.transactionRows(userId, sessionId);
    const transactions = await this.transactions(userId, sessionId);
    const decided = transactions.filter(
      (entry) => entry.status === 'applied' || entry.status === 'undone'
    );
    const plans = new Map(
      rows.map((row) => [row.transaction_id, parse<Plan>(row.plan_json, null as never)])
    );
    const declined = await getDbRow<{ n: number }>(
      this.db,
      `SELECT COUNT(*) AS n FROM show_offers WHERE user_id = ? AND session_id = ? AND status = 'declined'`,
      [userId, sessionId]
    );
    return {
      contractVersion: show.SHOW_CONTRACT_VERSION,
      sessionId,
      summary: show.summarizeDay({
        budgetCents: session.budget_cents,
        declinedOffers: declined?.n ?? 0,
        transactions: decided.map((entry) => ({
          transactionId: entry.transactionId,
          undone: entry.status === 'undone',
          cashCents: entry.cashCents,
          tradeCreditCents: entry.tradeCreditCents,
          acquired: entry.lots.map((lot) => ({
            quantity: lot.quantity,
            costCents: lot.unitCents * lot.quantity,
            referenceUnitCents: lot.referenceUnitCents,
          })),
          tradedAway: (plans.get(entry.transactionId)?.tradeOut ?? []).map((line) => ({
            quantity: line.quantity,
            creditCents: line.creditCents,
            costUnitCents: line.costUnitCents,
          })),
        })),
      }),
      transactions: decided,
    };
  }

  /* ------------------------------ internals ------------------------------ */

  private async plan(
    userId: number,
    sessionId: string,
    offerId: string,
    input: show.ShowAcceptInput,
    offerRow?: OfferRow
  ): Promise<{
    preview: show.ShowAcceptancePreview;
    plan: Plan | null;
    /** How many of the session's purchases the budget below counts. Rows are only ever added. */
    purchasesSeen: number;
  }> {
    const transactionId = this.transactionIdFor(userId, sessionId, offerId);
    const session = await this.session(userId, sessionId);
    const offer = offerRow ?? (await this.requireOffer(userId, sessionId, offerId));
    const lines = parse<show.ShowStackRecord[]>(offer.lines_json, []);
    const tradeLines = parse<show.ShowTradeLine[]>(offer.trade_lines_json, []);
    const totalCents = offer.cash_cents + offer.trade_credit_cents;

    const allocation = show.allocateBundle(
      totalCents,
      lines.map((line) => ({
        itemId: line.itemId,
        quantity: line.quantity,
        weightUnitCents: line.reference.unitCents,
        // A value the collector already gave the card is their stated weight for it.
        choice:
          input.choices?.[line.itemId] ??
          (line.reference.unitCents == null && line.unknownTreatment?.kind === 'own-value'
            ? { kind: 'own-weight', unitCents: line.unknownTreatment.unitCents }
            : null),
      }))
    );

    // A purchase that is recorded but not in the vault yet is about to be, so its cash is spent.
    const purchases = await this.transactions(userId, sessionId);
    const spent = this.budgetOf(
      session,
      purchases.map((entry) =>
        entry.status === 'pending' && entry.offerId !== offerId
          ? { ...entry, status: 'applied' }
          : entry
      )
    );
    const budget = {
      ...spent,
      afterCents: Math.max(0, spent.leftCents - offer.cash_cents),
      overCents: spent.overCents + Math.max(0, offer.cash_cents - spent.leftCents),
    };
    const wants = await this.deps.wants.find(
      userId,
      lines.map((line) => ({ game: line.game, cardId: line.cardId, finish: line.variant ?? null }))
    );
    const preview: show.ShowAcceptancePreview = {
      status: 'ok',
      message: null,
      allocation,
      lots: [],
      tradeOut: [],
      wantsResolved: wants.map((want) => ({
        game: want.game,
        cardId: want.card_id,
        cardName: want.card_name,
      })),
      budget,
    };
    const stop = (status: show.ShowAcceptancePreview['status'], message: string) => ({
      preview: { ...preview, status, message },
      plan: null,
      purchasesSeen: purchases.length,
    });
    if (allocation.status !== 'ok') {
      return stop(
        allocation.status === 'needs-choice' ? 'needs-choice' : 'invalid',
        allocation.message
      );
    }

    const acquiredAt = input.acquiredAt ?? this.now().toISOString();
    const acquisition =
      offer.cash_cents === 0 && offer.trade_credit_cents > 0 ? 'trade' : 'purchase';
    const ops: VaultOperation[] = [];
    const byId = new Map(lines.map((line) => [line.itemId, line]));
    let n = 0;
    for (const allocated of allocation.lines) {
      const line = byId.get(allocated.itemId) as show.ShowStackRecord;
      const pocket = input.pockets?.[line.itemId];
      let pocketRef: string | null = null;
      if (pocket) {
        pocketRef = await this.deps.pockets.refFor(userId, pocket.binderId, pocket.slotId);
        if (!pocketRef)
          return stop(
            'invalid',
            `The pocket chosen for ${line.cardName} is not in one of your binders.`
          );
      }
      allocated.lots.forEach((part, index) => {
        n += 1;
        const lotId = `show-${transactionId}-${n}`;
        // A pocket holds one card: the link goes on the first lot of the line.
        const ref = index === 0 ? pocketRef : null;
        preview.lots.push({
          lotId,
          itemId: line.itemId,
          cardId: line.cardId,
          cardName: line.cardName,
          quantity: part.quantity,
          unitCents: part.unitCents,
          referenceUnitCents: line.reference.unitCents,
          pocketRef: ref,
        });
        ops.push({
          type: 'lot.create',
          lot: {
            lotId,
            game: line.game,
            cardId: line.cardId,
            cardName: line.cardName,
            variant: line.variant,
            condition: line.condition,
            quantity: part.quantity,
            cost: { state: 'known', unitCents: part.unitCents },
            acquisition,
            acquiredAt,
            card: line.card,
            extra: { show: { sessionId, offerId, transactionId, itemId: line.itemId } },
            ...(ref ? { links: [{ linkId: `${lotId}-pocket`, kind: 'binder_pocket', ref }] } : {}),
          },
        });
      });
    }

    if (tradeLines.length > 0) {
      const lots = await this.vaultLots(userId);
      const asked = new Map<string, number>();
      for (const line of tradeLines) {
        const lot = lots.get(line.lotId);
        const total = (asked.get(line.lotId) ?? 0) + line.quantity;
        asked.set(line.lotId, total);
        if (!lot || lot.deletedAt !== null || lot.quantity < total) {
          return stop(
            'invalid',
            'A card in the trade is no longer in your vault in that quantity.'
          );
        }
        preview.tradeOut.push({
          ...line,
          cardName: lot.cardName,
          costUnitCents: lot.cost.state === 'known' ? lot.cost.unitCents : null,
        });
        show.splitAcrossCopies(line.creditCents, line.quantity).forEach((part, index) => {
          ops.push({
            type: 'lot.sell',
            lotId: line.lotId,
            sale: {
              saleId: `show-${transactionId}-trade-${preview.tradeOut.length}-${index + 1}`,
              quantity: part.quantity,
              unitPriceCents: part.unitCents,
              feesCents: 0,
              soldAt: acquiredAt,
              notes: 'Traded at a card show',
            },
          });
        });
      }
    }

    // The vault's own rules decide what it can hold. Checking them here means
    // a preview never promises, and a decision is never recorded for, a group
    // the vault would then refuse.
    const kind: Plan['kind'] = tradeLines.length > 0 ? 'trade' : 'bundle';
    const label = `Card show: ${session.name}`.slice(0, 200);
    const checked = parseVaultMutationBatch({
      mutations: [
        {
          mutationId: `show:${transactionId}`,
          deviceId: `show:${transactionId}`,
          seq: 1,
          baseVersion: 0,
          kind,
          label,
          clientTime: acquiredAt,
          ops,
        },
      ],
    });
    if (!checked.ok) {
      const issue = checked.issues[0];
      const field = issue.path.split('.').pop() ?? '';
      return stop(
        'invalid',
        `The vault cannot hold this purchase as entered: ${VAULT_FIELD_WORDS[field] ?? 'one of its details'} ${issue.message}.`
      );
    }

    if (budget.overCents > spent.overCents && input.acceptOverBudget !== true) {
      return stop(
        'over-budget',
        'This costs more cash than your budget has left. Confirm going over budget to record it.'
      );
    }
    return {
      preview,
      purchasesSeen: purchases.length,
      plan: {
        transactionId,
        kind,
        lots: preview.lots,
        ops,
        wants,
        tradeOut: preview.tradeOut,
        label,
        acquiredAt,
      },
    };
  }

  /**
   * One offer is one purchase, so its transaction id is derived from the offer
   * instead of drawn at random. The vault files the group under that id, which
   * is what stops a second purchase even if this service's own record of the
   * first were lost.
   */
  private transactionIdFor(userId: number, sessionId: string, offerId: string): string {
    return sha256(`${userId}\u0001${sessionId}\u0001${offerId}`).slice(0, 32);
  }

  /** True once the offer has a purchase on record, here or in the vault. */
  private async decided(userId: number, sessionId: string, offerId: string): Promise<boolean> {
    if (await this.transactionForOffer(userId, sessionId, offerId)) return true;
    const mutationId = `show:${this.transactionIdFor(userId, sessionId, offerId)}`;
    return (await this.deps.ledger.find(userId, mutationId)) !== null;
  }

  private async sendToVault(userId: number, mutation: Omit<VaultMutation, 'baseVersion'>) {
    // The vault fills in the version it holds when it applies the group.
    const parsed = parseVaultMutationBatch({ mutations: [{ ...mutation, baseVersion: 0 }] });
    if (!parsed.ok) {
      throw new ShowError(
        'invalid_request',
        'The vault cannot hold this purchase as entered.',
        400,
        {
          issues: parsed.issues,
        }
      );
    }
    return this.deps.vault.applyServerGroup(userId, parsed.value.mutations[0]);
  }

  /** Every lot the collector holds, by id. */
  private async vaultLots(userId: number): Promise<Map<string, VaultLot>> {
    const lots = new Map<string, VaultLot>();
    let cursor: string | undefined;
    do {
      const page = await this.deps.vault.listVaultLots(userId, { limit: 1000, cursor });
      for (const lot of page.lots) lots.set(lot.lotId, lot);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return lots;
  }

  private budgetOf(session: SessionRow, transactions: show.ShowTransaction[]): Budget {
    const spentCents = transactions
      .filter((entry) => entry.status === 'applied')
      .reduce((sum, entry) => sum + entry.cashCents, 0);
    return show.budgetAfter(session.budget_cents, spentCents);
  }

  private async session(userId: number, sessionId: string): Promise<SessionRow> {
    const row = await getDbRow<SessionRow>(
      this.db,
      'SELECT * FROM show_sessions WHERE user_id = ? AND session_id = ?',
      [userId, sessionId]
    );
    if (!row) throw new ShowError('not_found', 'There is no such show session.', 404);
    return row;
  }

  private async stack(userId: number, sessionId: string): Promise<show.ShowStackRecord[]> {
    const rows = await allDbRows<{ item_json: string }>(
      this.db,
      `SELECT item_json FROM show_stack_items
       WHERE user_id = ? AND session_id = ? AND removed_at IS NULL ORDER BY id`,
      [userId, sessionId]
    );
    return rows.map((row) => JSON.parse(row.item_json) as show.ShowStackRecord);
  }

  private offerRow(
    userId: number,
    sessionId: string,
    offerId: string
  ): Promise<OfferRow | undefined> {
    return getDbRow<OfferRow>(
      this.db,
      'SELECT * FROM show_offers WHERE user_id = ? AND session_id = ? AND offer_id = ?',
      [userId, sessionId, offerId]
    );
  }

  private async requireOffer(
    userId: number,
    sessionId: string,
    offerId: string
  ): Promise<OfferRow> {
    const row = await this.offerRow(userId, sessionId, offerId);
    if (!row) throw new ShowError('not_found', 'There is no such offer.', 404);
    return row;
  }

  private async offer(userId: number, sessionId: string, offerId: string): Promise<show.ShowOffer> {
    const row = await this.requireOffer(userId, sessionId, offerId);
    const transaction = await this.transactionForOffer(userId, sessionId, offerId);
    return this.toOffer(
      row,
      transaction ? await this.transactionView(userId, transaction, true, []) : null
    );
  }

  private toOffer(row: OfferRow, transaction: show.ShowTransaction | null): show.ShowOffer {
    const status: show.ShowOfferStatus =
      transaction?.status === 'applied'
        ? 'accepted'
        : transaction?.status === 'undone'
          ? 'undone'
          : transaction?.status === 'failed'
            ? 'failed'
            : row.status;
    return {
      offerId: row.offer_id,
      sessionId: row.session_id,
      status,
      lines: parse<show.ShowStackRecord[]>(row.lines_json, []),
      tradeLines: parse<show.ShowTradeLine[]>(row.trade_lines_json, []),
      cashCents: row.cash_cents,
      tradeCreditCents: row.trade_credit_cents,
      totalCents: row.cash_cents + row.trade_credit_cents,
      tradePercentPpm: row.trade_percent_ppm,
      note: row.note,
      declineReason: row.decline_reason,
      transactionId: transaction?.transactionId ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      decidedAt: row.decided_at ?? (transaction ? transaction.createdAt : null),
    };
  }

  private transactionByKey(userId: number, key: string): Promise<TransactionRow | undefined> {
    return getDbRow<TransactionRow>(
      this.db,
      'SELECT * FROM show_transactions WHERE user_id = ? AND idempotency_key = ?',
      [userId, key]
    );
  }

  private transactionForOffer(
    userId: number,
    sessionId: string,
    offerId: string
  ): Promise<TransactionRow | undefined> {
    return getDbRow<TransactionRow>(
      this.db,
      'SELECT * FROM show_transactions WHERE user_id = ? AND session_id = ? AND offer_id = ?',
      [userId, sessionId, offerId]
    );
  }

  /**
   * The decision already recorded for an acceptance, if any: the one made under this
   * idempotency key, which the caller replays, or a refusal when the offer was taken
   * under another key. Rows are only ever added, so a twin request with this key that
   * records the offer between the two reads is found by the second.
   */
  private async recordedDecision(
    userId: number,
    sessionId: string,
    offerId: string,
    idempotencyKey: string
  ): Promise<TransactionRow | undefined> {
    const own = await this.transactionByKey(userId, idempotencyKey);
    if (own) return own;
    const taken = await this.transactionForOffer(userId, sessionId, offerId);
    if (taken && taken.idempotency_key !== idempotencyKey) {
      throw new ShowError('offer_already_decided', 'This offer was already accepted.', 409, {
        transactionId: taken.transaction_id,
      });
    }
    return taken;
  }

  private transactionRows(userId: number, sessionId: string): Promise<TransactionRow[]> {
    return allDbRows<TransactionRow>(
      this.db,
      'SELECT * FROM show_transactions WHERE user_id = ? AND session_id = ? ORDER BY id',
      [userId, sessionId]
    );
  }

  private async transactions(userId: number, sessionId: string): Promise<show.ShowTransaction[]> {
    const rows = await this.transactionRows(userId, sessionId);
    const session = await this.session(userId, sessionId);
    const views: show.ShowTransaction[] = [];
    for (const row of rows) views.push(await this.bareView(userId, row, false, []));
    const budget = this.budgetOf(session, views);
    return views.map((view) => ({ ...view, budget }));
  }

  private async transactionView(
    userId: number,
    row: TransactionRow,
    replayed: boolean,
    vaultLots: VaultLot[]
  ): Promise<show.ShowTransaction> {
    const all = await this.transactions(userId, row.session_id);
    const budget = all[0]?.budget ?? show.budgetAfter(0, 0);
    return { ...(await this.bareView(userId, row, replayed, vaultLots)), budget };
  }

  private async bareView(
    userId: number,
    row: TransactionRow,
    replayed: boolean,
    vaultLots: VaultLot[]
  ): Promise<show.ShowTransaction> {
    const plan = parse<Plan>(row.plan_json, null as never);
    const entry = await this.deps.ledger.find(userId, row.vault_mutation_id);
    const status: show.ShowTransactionStatus = !entry
      ? 'pending'
      : entry.status !== 'applied'
        ? 'failed'
        : entry.undoneBy !== null
          ? 'undone'
          : 'applied';
    return {
      transactionId: row.transaction_id,
      sessionId: row.session_id,
      offerId: row.offer_id,
      status,
      replayed,
      cashCents: row.cash_cents,
      tradeCreditCents: row.trade_credit_cents,
      vaultMutationId: row.vault_mutation_id,
      lots: plan.lots,
      vaultLots,
      wantsResolved:
        status === 'applied'
          ? plan.wants.map((want) => ({
              game: want.game,
              cardId: want.card_id,
              cardName: want.card_name,
            }))
          : [],
      budget: show.budgetAfter(0, 0),
      createdAt: row.created_at,
    };
  }
}
