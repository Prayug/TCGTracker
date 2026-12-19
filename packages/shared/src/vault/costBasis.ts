import { centsToDollars, dollarsToCents, isCents } from './money';
import type { CostBasis } from './types';

export const UNKNOWN_COST: CostBasis = { state: 'unknown' };

export function knownCost(unitCents: number): CostBasis {
  return { state: 'known', unitCents };
}

export function isKnownCost(cost: CostBasis): cost is { state: 'known'; unitCents: number } {
  return cost.state === 'known';
}

export function isValidCostBasis(value: unknown): value is CostBasis {
  if (!value || typeof value !== 'object') return false;
  const cost = value as { state?: unknown; unitCents?: unknown };
  if (cost.state === 'unknown') return cost.unitCents === undefined;
  if (cost.state === 'known' || cost.state === 'legacy_unverified') return isCents(cost.unitCents);
  return false;
}

export function costEquals(a: CostBasis, b: CostBasis): boolean {
  if (a.state !== b.state) return false;
  if (a.state === 'unknown' || b.state === 'unknown') return true;
  return a.unitCents === b.unitCents;
}

/** Legacy storage: a per-copy dollar price and an optional "the collector entered this" flag. */
export interface LegacyCostFields {
  purchasePrice?: unknown;
  costKnown?: unknown;
}

/**
 * Read the three cost states out of legacy fields, matching what the legacy
 * client showed: a flagged price is known (a flagged 0 is a gift), a flag of
 * false is unknown, and an unflagged price is unverified. An unflagged 0 was
 * how "not entered" used to be stored, so it is unknown rather than free.
 */
export function costFromLegacy(fields: LegacyCostFields): CostBasis {
  const cents = dollarsToCents(
    typeof fields.purchasePrice === 'string' && fields.purchasePrice.trim() !== ''
      ? Number(fields.purchasePrice)
      : fields.purchasePrice
  );
  if (fields.costKnown === false) return UNKNOWN_COST;
  if (fields.costKnown === true) return cents == null ? UNKNOWN_COST : knownCost(cents);
  if (cents == null || cents === 0) return UNKNOWN_COST;
  return { state: 'legacy_unverified', unitCents: cents };
}

/** The legacy fields that decode back to the same state with `costFromLegacy`. */
export function costToLegacy(cost: CostBasis): { purchasePrice: number; costKnown?: boolean } {
  switch (cost.state) {
    case 'known':
      return { purchasePrice: centsToDollars(cost.unitCents), costKnown: true };
    case 'unknown':
      return { purchasePrice: 0, costKnown: false };
    case 'legacy_unverified':
      return { purchasePrice: centsToDollars(cost.unitCents) };
  }
}

/**
 * Cost to keep when a legacy client writes over a lot the server already has.
 * A legacy write can record a new amount or an explicit state. An echo of the
 * same amount without the flag (clients older than the flag drop it) must not
 * turn a confirmed cost, a confirmed $0 included, back into an unverified or
 * unknown one.
 */
export function mergeLegacyCost(existing: CostBasis, fields: LegacyCostFields): CostBasis {
  const incoming = costFromLegacy(fields);
  if (typeof fields.costKnown === 'boolean' || existing.state !== 'known') return incoming;
  const echoedCents = incoming.state === 'unknown' ? 0 : incoming.unitCents;
  return echoedCents === existing.unitCents ? existing : incoming;
}

/** Known cost for `quantity` copies, or `null` when it is not known. */
export function knownBasisCents(cost: CostBasis, quantity: number): number | null {
  return cost.state === 'known' ? cost.unitCents * quantity : null;
}
