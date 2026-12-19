import { costEquals } from './costBasis';
import type {
  CostBasis,
  VaultConflictCode,
  VaultGameSource,
  VaultLot,
  VaultLotInput,
  VaultLotLink,
  VaultLotOrigin,
  VaultLotSale,
  VaultLotSaleInput,
  VaultOperation,
} from './types';

/** Everything the reducer needs from outside: no clock and no randomness inside. */
export interface VaultApplyContext {
  /** Account version this change will carry. */
  version: number;
  /** Server time of the change, ISO. */
  now: string;
  origin?: VaultLotOrigin;
  gameSource?: VaultGameSource;
}

export type VaultApplyOutcome =
  | { ok: true; lot: VaultLot }
  | { ok: false; code: VaultConflictCode; message: string };

export type VaultLotOperation = Exclude<VaultOperation, { type: 'mutation.undo' }>;

/** Result of selling `quantity` copies, or `null` when the lot's cost is not known. */
export function realizedCents(
  cost: CostBasis,
  sale: Pick<VaultLotSaleInput, 'quantity' | 'unitPriceCents' | 'feesCents'>
): number | null {
  if (cost.state !== 'known') return null;
  return (
    sale.quantity * sale.unitPriceCents - (sale.feesCents ?? 0) - sale.quantity * cost.unitCents
  );
}

export function activeSales(lot: Pick<VaultLot, 'sales'>): VaultLotSale[] {
  return lot.sales.filter((sale) => sale.voidedAt === null);
}

export function soldQuantity(lot: Pick<VaultLot, 'sales'>): number {
  return activeSales(lot).reduce((sum, sale) => sum + sale.quantity, 0);
}

export function activeLinks(lot: Pick<VaultLot, 'links'>): VaultLotLink[] {
  return lot.links.filter((link) => link.removedAt === null);
}

/** A lot that still holds copies and has not been deleted. */
export function isOpenLot(lot: Pick<VaultLot, 'quantity' | 'deletedAt'>): boolean {
  return lot.deletedAt === null && lot.quantity > 0;
}

/**
 * Id for one physical copy inside a lot, for places that point at a single
 * card (a binder pocket). Ordinals run from 1 over the copies ever held.
 */
export function vaultCopyId(lotId: string, ordinal: number): string {
  return `${lotId}#${ordinal}`;
}

export function createVaultLot(input: VaultLotInput, ctx: VaultApplyContext): VaultLot {
  return {
    lotId: input.lotId,
    game: input.game,
    cardId: input.cardId,
    cardName: input.cardName,
    variant: input.variant ?? null,
    condition: input.condition,
    quantity: input.quantity,
    cost: input.cost,
    acquisition: input.acquisition ?? null,
    acquiredAt: input.acquiredAt ?? null,
    notes: input.notes ?? null,
    grade: input.grade ?? null,
    card: input.card ?? null,
    extra: input.extra ?? null,
    links: (input.links ?? []).map((link) => ({
      linkId: link.linkId,
      kind: link.kind,
      ref: link.ref,
      data: link.data ?? null,
      removedAt: null,
      version: ctx.version,
    })),
    sales: [],
    origin: ctx.origin ?? 'client',
    gameSource: ctx.gameSource ?? 'explicit',
    version: ctx.version,
    createdVersion: ctx.version,
    deletedAt: null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
}

const fail = (code: VaultConflictCode, message: string): VaultApplyOutcome => ({
  ok: false,
  code,
  message,
});

function touched(lot: VaultLot, ctx: VaultApplyContext): VaultLot {
  return { ...lot, version: ctx.version, updatedAt: ctx.now };
}

/**
 * Apply one operation to one lot. Pure: the same lot, operation and context
 * always give the same outcome, on the server and on a device previewing its
 * own outbox. A failure leaves the lot as it was and says why.
 */
export function applyVaultOperation(
  current: VaultLot | null,
  op: VaultLotOperation,
  ctx: VaultApplyContext
): VaultApplyOutcome {
  if (op.type === 'lot.create') {
    if (current) {
      return fail(
        'lot_exists',
        current.deletedAt
          ? 'A deleted lot already uses this id. Restore it or record the copies under a new id.'
          : 'A lot with this id already exists.'
      );
    }
    return { ok: true, lot: createVaultLot(op.lot, ctx) };
  }

  if (!current) return fail('lot_not_found', 'This lot does not exist on the server.');

  if (op.type === 'lot.restore') {
    if (current.deletedAt === null) return fail('lot_not_deleted', 'This lot is not deleted.');
    return { ok: true, lot: touched({ ...current, deletedAt: null }, ctx) };
  }

  if (current.deletedAt !== null) {
    return fail('lot_deleted', 'This lot was deleted. Restore it before changing it.');
  }

  switch (op.type) {
    case 'lot.update': {
      const next: VaultLot = { ...current };
      const patch = op.patch;
      if (patch.cardId !== undefined) next.cardId = patch.cardId;
      if (patch.cardName !== undefined) next.cardName = patch.cardName;
      if (patch.variant !== undefined) next.variant = patch.variant;
      if (patch.condition !== undefined) next.condition = patch.condition;
      if (patch.acquisition !== undefined) next.acquisition = patch.acquisition;
      if (patch.acquiredAt !== undefined) next.acquiredAt = patch.acquiredAt;
      if (patch.notes !== undefined) next.notes = patch.notes;
      if (patch.grade !== undefined) next.grade = patch.grade;
      if (patch.card !== undefined) next.card = patch.card;
      if (patch.extra !== undefined) next.extra = patch.extra;
      if (patch.quantity !== undefined) {
        if (patch.quantity === 0 && soldQuantity(current) === 0) {
          return fail(
            'empty_lot',
            'A lot with no sales cannot hold zero copies. Delete the lot instead.'
          );
        }
        next.quantity = patch.quantity;
      }
      if (patch.cost !== undefined && !costEquals(patch.cost, current.cost)) {
        const cost = patch.cost;
        next.cost = cost;
        // One acquisition has one cost, so correcting it corrects the result of its sales.
        next.sales = current.sales.map((sale) =>
          sale.voidedAt === null
            ? { ...sale, realizedCents: realizedCents(cost, sale), version: ctx.version }
            : sale
        );
      }
      return { ok: true, lot: touched(next, ctx) };
    }

    case 'lot.delete': {
      if (op.game !== current.game) {
        return fail(
          'scope_mismatch',
          `This lot belongs to ${current.game}, not ${op.game}. Nothing was deleted.`
        );
      }
      return { ok: true, lot: touched({ ...current, deletedAt: ctx.now }, ctx) };
    }

    case 'lot.sell': {
      if (current.sales.some((sale) => sale.saleId === op.sale.saleId)) {
        return fail('sale_exists', 'This sale is already recorded.');
      }
      if (op.sale.quantity > current.quantity) {
        return fail(
          'insufficient_quantity',
          `The lot holds ${current.quantity} ${current.quantity === 1 ? 'copy' : 'copies'}; ` +
            `${op.sale.quantity} cannot be sold.`
        );
      }
      const sale: VaultLotSale = {
        saleId: op.sale.saleId,
        quantity: op.sale.quantity,
        unitPriceCents: op.sale.unitPriceCents,
        feesCents: op.sale.feesCents ?? 0,
        soldAt: op.sale.soldAt,
        notes: op.sale.notes ?? null,
        realizedCents: realizedCents(current.cost, op.sale),
        voidedAt: null,
        version: ctx.version,
      };
      return {
        ok: true,
        lot: touched(
          {
            ...current,
            quantity: current.quantity - op.sale.quantity,
            sales: [...current.sales, sale],
          },
          ctx
        ),
      };
    }

    case 'sale.void': {
      const sale = current.sales.find((entry) => entry.saleId === op.saleId);
      if (!sale) return fail('sale_not_found', 'This sale is not recorded on the lot.');
      if (sale.voidedAt !== null) {
        return fail('sale_already_voided', 'This sale was already reversed.');
      }
      return {
        ok: true,
        lot: touched(
          {
            ...current,
            quantity: current.quantity + sale.quantity,
            sales: current.sales.map((entry) =>
              entry === sale ? { ...entry, voidedAt: ctx.now, version: ctx.version } : entry
            ),
          },
          ctx
        ),
      };
    }

    case 'link.put': {
      const link: VaultLotLink = {
        linkId: op.link.linkId,
        kind: op.link.kind,
        ref: op.link.ref,
        data: op.link.data ?? null,
        removedAt: null,
        version: ctx.version,
      };
      const exists = current.links.some((entry) => entry.linkId === link.linkId);
      return {
        ok: true,
        lot: touched(
          {
            ...current,
            links: exists
              ? current.links.map((entry) => (entry.linkId === link.linkId ? link : entry))
              : [...current.links, link],
          },
          ctx
        ),
      };
    }

    case 'link.remove': {
      const link = current.links.find((entry) => entry.linkId === op.linkId);
      if (!link || link.removedAt !== null) {
        return fail('link_not_found', 'This link is not on the lot.');
      }
      return {
        ok: true,
        lot: touched(
          {
            ...current,
            links: current.links.map((entry) =>
              entry === link ? { ...entry, removedAt: ctx.now, version: ctx.version } : entry
            ),
          },
          ctx
        ),
      };
    }
  }
}

/** The lot an operation is aimed at. `mutation.undo` has none. */
export function operationLotId(op: VaultOperation): string | null {
  if (op.type === 'mutation.undo') return null;
  return op.type === 'lot.create' ? op.lot.lotId : op.lotId;
}
