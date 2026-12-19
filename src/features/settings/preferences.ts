import { cost } from '@tcgtracker/shared';
import {
  asInteger,
  asOneOf,
  asRecord,
  createLocalStore,
  useLocalStore,
  type LocalStore,
} from './localStore';

/**
 * The collector's own assumptions, kept in one place so the same copy with the
 * same assumptions gives the same answer on every screen.
 *
 * Amounts are integer cents and rates are parts per million, the units the
 * shared cost engine uses. A value of null means "not chosen": screens ask or
 * fall back to the engine's labelled defaults, they never invent a number.
 */
export const PURCHASE_CURRENCIES = ['USD', 'JPY', 'EUR', 'GBP', 'CAD', 'AUD'] as const;
export type PurchaseCurrency = (typeof PURCHASE_CURRENCIES)[number];

export interface CostOverrides {
  marketplaceFeePpm: number;
  paymentFeePpm: number;
  fixedFeeCents: number;
  rawSellerShippingCents: number;
  slabSellerShippingCents: number;
  rawPurchaseShippingCents: number;
  slabPurchaseShippingCents: number;
  shipToGraderCents: number;
  returnShippingCents: number;
  /** ISO date the collector last edited these. */
  editedOn: string;
}

export interface Preferences {
  /** null: the shared default assumptions, untouched. */
  cost: CostOverrides | null;
  /** Sales tax on purchases, parts per million. 0: none. */
  purchaseTaxPpm: number;
  /** Profit I want on a resale, as a share of all-in cost. null: not chosen. */
  targetMarginPpm: number | null;
  /** How far apart two sides of a trade can be and still read as even. */
  tradeFairnessPpm: number;
  /** Most I will offer at a show, as a share of the reference value. null: not chosen. */
  offerCeilingPpm: number | null;
  /** Grader a card would go to unless a screen says otherwise. */
  grader: string;
  /** Currency a new purchase is entered in. */
  purchaseCurrency: PurchaseCurrency;
}

export const DEFAULT_TRADE_FAIRNESS_PPM = 50_000;

export const PREFERENCE_DEFAULTS: Preferences = {
  cost: null,
  purchaseTaxPpm: 0,
  targetMarginPpm: null,
  tradeFairnessPpm: DEFAULT_TRADE_FAIRNESS_PPM,
  offerCeilingPpm: null,
  grader: 'psa',
  purchaseCurrency: 'USD',
};

const MAX_RATE_PPM = 999_999;
const MAX_CENTS = 100_000_00;

function nullableInteger(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : null;
}

/** The overrides the shared defaults would produce, for seeding an edit form. */
export function defaultCostOverrides(editedOn: string): CostOverrides {
  const d = cost.DEFAULT_COST_ASSUMPTIONS;
  return {
    marketplaceFeePpm: d.rawSale.marketplaceFeePpm,
    paymentFeePpm: d.rawSale.paymentFeePpm,
    fixedFeeCents: d.rawSale.fixedFeeCents,
    rawSellerShippingCents: d.rawSale.sellerShippingCents,
    slabSellerShippingCents: d.slabSale.sellerShippingCents,
    rawPurchaseShippingCents: d.rawPurchaseShippingCents,
    slabPurchaseShippingCents: d.slabPurchaseShippingCents,
    shipToGraderCents: d.grading.shipToGraderCents,
    returnShippingCents: d.grading.returnShippingCents,
    editedOn,
  };
}

function parseCostOverrides(raw: unknown): CostOverrides | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = asRecord(raw);
  const editedOn =
    typeof r.editedOn === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.editedOn) ? r.editedOn : null;
  if (!editedOn) return null;
  const base = defaultCostOverrides(editedOn);
  return {
    marketplaceFeePpm: asInteger(r.marketplaceFeePpm, base.marketplaceFeePpm, 0, MAX_RATE_PPM),
    paymentFeePpm: asInteger(r.paymentFeePpm, base.paymentFeePpm, 0, MAX_RATE_PPM),
    fixedFeeCents: asInteger(r.fixedFeeCents, base.fixedFeeCents, 0, MAX_CENTS),
    rawSellerShippingCents: asInteger(
      r.rawSellerShippingCents,
      base.rawSellerShippingCents,
      0,
      MAX_CENTS
    ),
    slabSellerShippingCents: asInteger(
      r.slabSellerShippingCents,
      base.slabSellerShippingCents,
      0,
      MAX_CENTS
    ),
    rawPurchaseShippingCents: asInteger(
      r.rawPurchaseShippingCents,
      base.rawPurchaseShippingCents,
      0,
      MAX_CENTS
    ),
    slabPurchaseShippingCents: asInteger(
      r.slabPurchaseShippingCents,
      base.slabPurchaseShippingCents,
      0,
      MAX_CENTS
    ),
    shipToGraderCents: asInteger(r.shipToGraderCents, base.shipToGraderCents, 0, MAX_CENTS),
    returnShippingCents: asInteger(r.returnShippingCents, base.returnShippingCents, 0, MAX_CENTS),
    editedOn,
  };
}

export const preferencesStore: LocalStore<Preferences> = createLocalStore<Preferences>({
  key: 'tcg.preferences',
  version: 1,
  defaults: PREFERENCE_DEFAULTS,
  parse(raw) {
    const r = asRecord(raw);
    const grader = typeof r.grader === 'string' ? cost.normalizeGraderId(r.grader) : '';
    return {
      cost: parseCostOverrides(r.cost),
      purchaseTaxPpm: asInteger(r.purchaseTaxPpm, 0, 0, MAX_RATE_PPM),
      targetMarginPpm: nullableInteger(r.targetMarginPpm, 0, 100_000_000),
      tradeFairnessPpm: asInteger(r.tradeFairnessPpm, DEFAULT_TRADE_FAIRNESS_PPM, 0, MAX_RATE_PPM),
      offerCeilingPpm: nullableInteger(r.offerCeilingPpm, 1, 10_000_000),
      grader: grader || PREFERENCE_DEFAULTS.grader,
      purchaseCurrency: asOneOf(r.purchaseCurrency, PURCHASE_CURRENCIES, 'USD'),
    };
  },
});

export function usePreferences(): Preferences {
  return useLocalStore(preferencesStore);
}

export function setPreferences(patch: Partial<Preferences>): void {
  preferencesStore.set((current) => ({ ...current, ...patch }));
}

/**
 * The cost engine's assumptions with the collector's overrides applied. With
 * no overrides this is the shared default object itself, so its provenance
 * (an editable estimate, with its date) is what screens show.
 */
export function costAssumptionsFor(preferences: Preferences): cost.CostAssumptions {
  const o = preferences.cost;
  const d = cost.DEFAULT_COST_ASSUMPTIONS;
  if (!o) return d;
  const sale = (sellerShippingCents: number): cost.SaleTerms => ({
    marketplaceFeePpm: o.marketplaceFeePpm,
    paymentFeePpm: o.paymentFeePpm,
    fixedFeeCents: o.fixedFeeCents,
    sellerShippingCents,
  });
  return {
    rawSale: sale(o.rawSellerShippingCents),
    slabSale: sale(o.slabSellerShippingCents),
    rawPurchaseShippingCents: o.rawPurchaseShippingCents,
    slabPurchaseShippingCents: o.slabPurchaseShippingCents,
    grading: {
      shipToGraderCents: o.shipToGraderCents,
      returnShippingCents: o.returnShippingCents,
      insurance: d.grading.insurance,
    },
    provenance: {
      status: 'editable-estimate',
      source: 'Your own fee and shipping settings.',
      sourceUrl: null,
      asOf: o.editedOn,
      verifiedOn: null,
    },
  };
}

let memo: { preferences: Preferences; assumptions: cost.CostAssumptions } | null = null;

/** React binding for `costAssumptionsFor`, stable while the settings do not change. */
export function useCostAssumptions(): cost.CostAssumptions {
  const preferences = usePreferences();
  if (!memo || memo.preferences !== preferences) {
    memo = { preferences, assumptions: costAssumptionsFor(preferences) };
  }
  return memo.assumptions;
}
