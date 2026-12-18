import { afterEach, describe, expect, it } from 'vitest';
import { cost } from '@tcgtracker/shared';
import {
  PREFERENCE_DEFAULTS,
  costAssumptionsFor,
  defaultCostOverrides,
  preferencesStore,
  setPreferences,
} from '../preferences';

afterEach(() => {
  preferencesStore.reset();
  window.localStorage.clear();
});

describe('preferences', () => {
  it('starts from the shared defaults and invents no margin or ceiling', () => {
    const prefs = preferencesStore.get();
    expect(prefs).toEqual(PREFERENCE_DEFAULTS);
    expect(prefs.targetMarginPpm).toBeNull();
    expect(prefs.offerCeilingPpm).toBeNull();
    expect(costAssumptionsFor(prefs)).toBe(cost.DEFAULT_COST_ASSUMPTIONS);
  });

  it('seeding an edit form from the defaults changes no answer', () => {
    const seeded = costAssumptionsFor({
      ...PREFERENCE_DEFAULTS,
      cost: defaultCostOverrides('2026-12-18'),
    });
    const d = cost.DEFAULT_COST_ASSUMPTIONS;
    expect(seeded.rawSale).toEqual(d.rawSale);
    expect(seeded.slabSale).toEqual(d.slabSale);
    expect(seeded.rawPurchaseShippingCents).toBe(d.rawPurchaseShippingCents);
    expect(seeded.slabPurchaseShippingCents).toBe(d.slabPurchaseShippingCents);
    expect(seeded.grading).toEqual(d.grading);
  });

  it('the collector own fees flow into the engine and are labelled as theirs', () => {
    setPreferences({
      cost: {
        ...defaultCostOverrides('2026-12-18'),
        marketplaceFeePpm: 100_000,
        fixedFeeCents: 200,
        rawSellerShippingCents: 300,
      },
    });
    const assumptions = costAssumptionsFor(preferencesStore.get());
    expect(assumptions.provenance.source).toBe('Your own fee and shipping settings.');
    expect(assumptions.provenance.asOf).toBe('2026-12-18');

    // The brief's golden case: 10% fee, $2 fixed, $3 shipping, $100 paid, $5 buyer
    // shipping, raw sells for $130: raw net proceeds $112, raw profit $7.
    const { result } = cost.quoteGradeDecision({
      position: 'owned',
      grader: 'psa',
      paidPriceCents: 10_000,
      buyerShippingCents: 500,
      rawPriceCents: 13_000,
      outcomes: [],
      assumptions,
    });
    expect(result.sellRaw?.sale.netCents).toBe(11_200);
    expect(result.sellRaw?.profitCents).toBe(700);
  });

  it('repairs out-of-range and wrong-typed stored values instead of using them', () => {
    window.localStorage.setItem(
      'tcg.preferences',
      JSON.stringify({
        v: 1,
        data: {
          cost: { editedOn: '2026-12-01', marketplaceFeePpm: 1_500_000, fixedFeeCents: -4 },
          purchaseTaxPpm: 'lots',
          targetMarginPpm: 250_000,
          tradeFairnessPpm: 2_000_000,
          offerCeilingPpm: 0,
          grader: 'Beckett',
          purchaseCurrency: 'XYZ',
        },
      })
    );
    const off = preferencesStore.subscribe(() => {});
    window.dispatchEvent(new StorageEvent('storage', { key: 'tcg.preferences' }));
    const prefs = preferencesStore.get();
    off();

    const d = cost.DEFAULT_COST_ASSUMPTIONS;
    expect(prefs.cost?.marketplaceFeePpm).toBe(d.rawSale.marketplaceFeePpm);
    expect(prefs.cost?.fixedFeeCents).toBe(d.rawSale.fixedFeeCents);
    expect(prefs.purchaseTaxPpm).toBe(0);
    expect(prefs.targetMarginPpm).toBe(250_000);
    expect(prefs.tradeFairnessPpm).toBe(50_000);
    expect(prefs.offerCeilingPpm).toBeNull();
    expect(prefs.grader).toBe('bgs');
    expect(prefs.purchaseCurrency).toBe('USD');
  });

  it('cost overrides without an edit date are dropped, not half-applied', () => {
    window.localStorage.setItem(
      'tcg.preferences',
      JSON.stringify({ v: 1, data: { cost: { marketplaceFeePpm: 90_000 } } })
    );
    const off = preferencesStore.subscribe(() => {});
    window.dispatchEvent(new StorageEvent('storage', { key: 'tcg.preferences' }));
    expect(preferencesStore.get().cost).toBeNull();
    off();
  });
});
