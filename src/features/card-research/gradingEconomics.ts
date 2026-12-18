import { cost } from '@tcgtracker/shared';

/**
 * Card research grading calculator, as a pure model over the shared cost
 * engine. Dollars come in from the form and go out to the table; everything
 * in between is the engine's integer cents, so this screen and every other
 * one give the same answer for the same copy and assumptions.
 *
 * A null input means "not entered". Fields that have a default assumption
 * fall back to it; the purchase price and a grading fee with no schedule do
 * not, and are reported as missing instead.
 */
export interface CalculatorInputs {
  grader: string;
  /** Purchase price of the raw copy. null: not known. */
  paid: number | null;
  /** Shipping and tax on the purchase. null: the default raw shipping. */
  purchaseExtras: number | null;
  /** What the raw copy sells for now. null: no price. */
  rawPrice: number | null;
  /** Graded outcomes, best grade first. */
  slabs: Array<{ key: string; label: string; price: number | null }>;
  /** null: the best graded price. */
  declaredValue: number | null;
  /** null: the grader's schedule, when there is one. */
  gradingFee: number | null;
  /** Freight for the whole submission, split across `batchSize`. null: default. */
  shipToGrader: number | null;
  returnShipping: number | null;
  /** This card's insurance. null: the default estimate on the declared value. */
  insurance: number | null;
  batchSize: number;
  /** Percent, 13.25 for 13.25%. null: default. */
  sellerFeePct: number | null;
  fixedFee: number | null;
  slabPostage: number | null;
  rawPostage: number | null;
  /** Signed percent move in slab prices while the card is away. */
  priceChangePct: number;
  /** The user's own chance of the best grade, in percent. null: none given. */
  topGradeChancePct: number | null;
}

export interface CalculatorRow {
  key: string;
  label: string;
  /** Sale price used, after any price move. */
  salePrice: number | null;
  netAfterSelling: number | null;
  gradingCost: number | null;
  upcharge: number;
  upchargedTo: string | null;
  /** Net dollars versus selling raw now. Needs no purchase price. */
  vsRaw: number | null;
  /** Profit after the purchase cost. null while that is unknown. */
  profit: number | null;
}

export interface CalculatorDefaults {
  declaredValue: number | null;
  gradingFee: number | null;
  feeTier: string | null;
  insurance: number | null;
  purchaseExtras: number;
  shipToGrader: number;
  returnShipping: number;
  sellerFeePct: number;
  fixedFee: number;
  slabPostage: number;
  rawPostage: number;
}

export interface CalculatorHurdle {
  hitLabel: string;
  missLabel: string;
  /** null: one of the two outcomes has no price or a cost is missing. */
  result: cost.MinGemProbability | null;
}

export interface CalculatorExpected {
  chancePct: number;
  hitLabel: string;
  missLabel: string;
  /** Expected net versus selling raw, under the user's two-outcome what-if. */
  result: cost.ExpectedValue;
}

export interface CalculatorModel {
  /** Set when an input cannot be used at all; nothing else is computed. */
  error: string | null;
  quote: cost.GradeQuote | null;
  rows: CalculatorRow[];
  sellRaw: { salePrice: number; net: number; profit: number | null } | null;
  cashCost: number | null;
  gradingCost: {
    total: number | null;
    fee: number | null;
    tier: string | null;
    freight: number | null;
    insurance: number | null;
    declaredValue: number | null;
  };
  defaults: CalculatorDefaults;
  breakEvenVsRaw: cost.BreakEvenSale | null;
  breakEvenVsCost: cost.BreakEvenSale | null;
  hurdle: CalculatorHurdle | null;
  expected: CalculatorExpected | null;
  /** Plain names of what still has to be entered. */
  missing: string[];
  /** Where the fee came from: an estimate with a date, or the user's own figure. */
  feeSource: string;
  assumptionsSource: string;
}

const usd = cost.fromCentsOrNull;
const cents = (value: number | null): number | null =>
  value != null && Number.isFinite(value) && value >= 0 ? cost.toCents(value) : null;

/** The defaults a blank field falls back to, for one grader and declared value. */
export function calculatorDefaults(
  grader: string,
  declaredValue: number | null
): CalculatorDefaults {
  const a = cost.DEFAULT_COST_ASSUMPTIONS;
  const estimate = declaredValue == null ? null : cost.gradingFeeEstimateUsd(grader, declaredValue);
  const declaredCents = cents(declaredValue);
  return {
    declaredValue,
    gradingFee: estimate?.baseFee ?? null,
    feeTier: estimate?.tier ?? null,
    insurance: usd(cost.insuranceEstimate(a.grading.insurance, declaredCents)),
    purchaseExtras: cost.fromCents(a.rawPurchaseShippingCents),
    shipToGrader: cost.fromCents(a.grading.shipToGraderCents),
    returnShipping: cost.fromCents(a.grading.returnShippingCents),
    sellerFeePct: cost.rateToFraction(a.rawSale.marketplaceFeePpm) * 100,
    fixedFee: cost.fromCents(a.slabSale.fixedFeeCents),
    slabPostage: cost.fromCents(a.slabSale.sellerShippingCents),
    rawPostage: cost.fromCents(a.rawSale.sellerShippingCents),
  };
}

function emptyModel(error: string, defaults: CalculatorDefaults): CalculatorModel {
  return {
    error,
    quote: null,
    rows: [],
    sellRaw: null,
    cashCost: null,
    gradingCost: {
      total: null,
      fee: null,
      tier: null,
      freight: null,
      insurance: null,
      declaredValue: null,
    },
    defaults,
    breakEvenVsRaw: null,
    breakEvenVsCost: null,
    hurdle: null,
    expected: null,
    missing: [],
    feeSource: '',
    assumptionsSource: '',
  };
}

/**
 * The engine refuses amounts it cannot hold exactly rather than lose cents.
 * A mistyped field must not take the page down, so that refusal becomes the
 * model's error and nothing is computed.
 */
export function buildCalculatorModel(inputs: CalculatorInputs): CalculatorModel {
  try {
    return computeCalculatorModel(inputs);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return emptyModel(
      'One of these amounts is too large to work out exactly. Check for a mistyped figure.',
      calculatorDefaults(inputs.grader, null)
    );
  }
}

function computeCalculatorModel(inputs: CalculatorInputs): CalculatorModel {
  const base = cost.DEFAULT_COST_ASSUMPTIONS;
  const outcomes: cost.GradeOutcomeInput[] = inputs.slabs.map((s) => ({
    key: s.key,
    label: s.label,
    salePriceCents: cents(s.price),
  }));
  const rawPriceCents = cents(inputs.rawPrice);
  const declaredCents =
    cents(inputs.declaredValue) ?? cost.defaultDeclaredValueCents(outcomes, rawPriceCents);
  const defaults = calculatorDefaults(inputs.grader, usd(declaredCents));

  const feePct = inputs.sellerFeePct ?? defaults.sellerFeePct;
  if (!Number.isFinite(feePct) || feePct < 0 || feePct >= 100) {
    return emptyModel('Selling fees have to be under 100%.', defaults);
  }
  if (!Number.isFinite(inputs.priceChangePct) || inputs.priceChangePct < -100) {
    return emptyModel('A price cannot fall by more than 100%.', defaults);
  }
  const chance = inputs.topGradeChancePct;
  if (chance != null && (!Number.isFinite(chance) || chance < 0 || chance > 100)) {
    return emptyModel('A chance has to be between 0% and 100%.', defaults);
  }

  const marketplaceFeePpm = cost.rateFromPercent(feePct);
  const fixedFeeCents = cents(inputs.fixedFee) ?? base.slabSale.fixedFeeCents;
  const assumptions: cost.CostAssumptions = {
    ...base,
    rawSale: {
      marketplaceFeePpm,
      paymentFeePpm: 0,
      fixedFeeCents,
      sellerShippingCents: cents(inputs.rawPostage) ?? base.rawSale.sellerShippingCents,
    },
    slabSale: {
      marketplaceFeePpm,
      paymentFeePpm: 0,
      fixedFeeCents,
      sellerShippingCents: cents(inputs.slabPostage) ?? base.slabSale.sellerShippingCents,
    },
    grading: {
      ...base.grading,
      shipToGraderCents: cents(inputs.shipToGrader) ?? base.grading.shipToGraderCents,
      returnShippingCents: cents(inputs.returnShipping) ?? base.grading.returnShippingCents,
    },
  };
  const batchSize =
    Number.isInteger(inputs.batchSize) && inputs.batchSize >= 1 ? inputs.batchSize : 1;
  const priceChangePpm = cost.rateFromPercent(inputs.priceChangePct);

  const request: cost.GradeQuoteRequest = {
    position: 'prospective',
    grader: inputs.grader,
    paidPriceCents: cents(inputs.paid),
    buyerShippingCents: cents(inputs.purchaseExtras) ?? base.rawPurchaseShippingCents,
    rawPriceCents,
    outcomes,
    assumptions,
    declaredValueCents: declaredCents,
    serviceFeeOverrideCents: cents(inputs.gradingFee),
    batchSize,
    ...(inputs.insurance != null && cents(inputs.insurance) != null
      ? { insuranceCents: cents(inputs.insurance) }
      : {}),
    turnaround: priceChangePpm === 0 ? null : { days: null, priceChangePpm },
  };
  const quote = cost.quoteGradeDecision(request);
  const { result, input } = quote;

  const rows: CalculatorRow[] = result.outcomes.map((o) => ({
    key: o.key,
    label: o.label,
    salePrice: usd(o.salePriceCents),
    netAfterSelling: usd(o.sale?.netCents),
    gradingCost: usd(o.grading.totalCents),
    upcharge: cost.fromCents(o.grading.upchargeCents),
    upchargedTo: o.grading.upchargedToTierName,
    vsRaw: usd(o.gradingAdvantageCents),
    profit: usd(o.gradeProfitCents),
  }));

  const flat = cost.gradingCostFor(input.grading, null);
  const freight =
    flat.shipToGraderCents == null || flat.returnShippingCents == null
      ? null
      : flat.shipToGraderCents + flat.returnShippingCents;

  let hurdle: CalculatorHurdle | null = null;
  let expected: CalculatorExpected | null = null;
  if (result.outcomes.length >= 2) {
    const [hit, miss] = result.outcomes;
    hurdle = {
      hitLabel: hit.label,
      missLabel: miss.label,
      result: cost.minGemProbabilityForDecision(result, hit.key, miss.key, 'sell-raw'),
    };
    if (chance != null) {
      const hitPpm = cost.rateFromPercent(chance);
      const whatIf = cost.evaluateGradeDecision({
        ...input,
        outcomes: [
          { ...input.outcomes[0], probabilityPpm: hitPpm },
          { ...input.outcomes[1], probabilityPpm: cost.PPM - hitPpm },
        ],
      });
      expected = {
        chancePct: chance,
        hitLabel: hit.label,
        missLabel: miss.label,
        result: cost.expectedOutcomeValue(whatIf, 'grading-advantage'),
      };
    }
  }

  const schedule = quote.schedule;
  const feeSource =
    input.grading.serviceFeeOverrideCents != null
      ? 'Grading fee: your own figure.'
      : schedule
        ? `Grading fee: ${schedule.label}. ${cost.describeProvenance(schedule.provenance)}`
        : 'Grading fee: no schedule on file for this company, so it has to be entered.';

  return {
    error: null,
    quote,
    rows,
    sellRaw: result.sellRaw
      ? {
          salePrice: cost.fromCents(result.sellRaw.salePriceCents),
          net: cost.fromCents(result.sellRaw.sale.netCents),
          profit: usd(result.sellRaw.profitCents),
        }
      : null,
    cashCost: usd(result.cashCost.totalCents),
    gradingCost: {
      total: usd(flat.totalCents),
      fee: usd(flat.serviceFeeCents),
      tier: flat.tierName,
      freight: usd(freight),
      insurance: usd(flat.insuranceCents),
      declaredValue: usd(flat.declaredValueCents),
    },
    defaults,
    breakEvenVsRaw: cost.breakEvenForDecision(input, 'sell-raw'),
    breakEvenVsCost: cost.breakEvenForDecision(input, 'cash-cost'),
    hurdle,
    expected,
    missing: [
      ...new Set(
        result.missing.map((m) => {
          const outcome = m.outcomeKey && result.outcomes.find((o) => o.key === m.outcomeKey);
          return m.code === 'slab-price' && outcome ? `a sale price for ${outcome.label}` : m.label;
        })
      ),
    ],
    feeSource,
    assumptionsSource: `Selling fees, postage and insurance start from this app's estimates as of ${cost.formatAsOf(base.provenance.asOf)}, not from any marketplace's or carrier's quoted terms.`,
  };
}
