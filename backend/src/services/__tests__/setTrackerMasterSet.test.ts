import {
  isReverseFinish,
  extractReversePriceFromVariants,
  computeSetSummary,
  type SetCardDto,
} from '../setTrackerService';
import { customScope } from '../setScope';

describe('isReverseFinish', () => {
  it('detects common reverse key forms', () => {
    expect(isReverseFinish('reverseHolofoil', 'normal')).toBe(true);
    expect(isReverseFinish('Reverse Holofoil', 'normal')).toBe(true);
    expect(isReverseFinish('normal', 'reverseholofoil')).toBe(true);
    expect(isReverseFinish('holofoil', 'holofoil')).toBe(false);
    expect(isReverseFinish('normal', 'normal')).toBe(false);
  });
});

describe('extractReversePriceFromVariants', () => {
  it('reads reverseHolofoil market from catalog JSON', () => {
    const price = extractReversePriceFromVariants({
      normal: { market: 0.14, low: 0.01, mid: 0.17, high: 1 },
      reverseHolofoil: { market: 0.26, low: 0.03, mid: 0.26, high: 1 },
    });
    expect(price).toBe(0.26);
  });

  it('returns null when no reverse listing exists', () => {
    expect(
      extractReversePriceFromVariants({
        normal: { market: 0.14 },
        holofoil: { market: 1.2 },
      })
    ).toBeNull();
  });
});

const card = (
  partial: Partial<SetCardDto> & Pick<SetCardDto, 'id' | 'marketPrice'>
): SetCardDto => ({
  name: partial.name || partial.id,
  number: partial.number || '1',
  reverseMarketPrice: partial.reverseMarketPrice ?? 0,
  hasPriceData: (partial.marketPrice ?? 0) > 0,
  priceSource: partial.priceSource ?? 'market_sync',
  priceDate: partial.priceDate ?? '2026-08-04',
  images: { small: '', large: '' },
  set: {
    id: 'sv8',
    name: 'Surging Sparks',
    releaseDate: '2024-11-08',
    total: 2,
  },
  ...partial,
});

describe('computeSetSummary scopes', () => {
  const cards = [
    card({ id: 'sv8-1', marketPrice: 0.14, reverseMarketPrice: 0.26 }),
    card({ id: 'sv8-2', marketPrice: 10, reverseMarketPrice: 2 }),
  ];

  it('reports the numbered checklist by default, value and cost on the same slots', () => {
    const summary = computeSetSummary(cards, new Set(['sv8-1']), new Set());

    expect(summary.scope.kind).toBe('numbered');
    expect(summary.requiredCount).toBe(2);
    expect(summary.ownedCount).toBe(1);
    expect(summary.valueCents).toBe(1014);
    expect(summary.ownedValueCents).toBe(14);
    expect(summary.missingCostCents).toBe(1000);
    expect(summary.setValue).toBeCloseTo(10.14);
    expect(summary.costToComplete).toBeCloseTo(10);
    // Named figures stay available whatever the scope.
    expect(summary.checklistValue).toBeCloseTo(10.14);
    expect(summary.masterSetValue).toBeCloseTo(12.4);
    expect(summary.reverseHoloCount).toBe(2);
    expect(summary.reverseHoloValue).toBeCloseTo(2.26);
    expect(summary.missingReverseValue).toBe(0);
  });

  it('master set counts each reverse holo as its own slot', () => {
    const summary = computeSetSummary(cards, new Set(['sv8-1']), new Set(), {
      ownedReverseIds: new Set(['sv8-1']),
      includeReverseInCost: true,
    });

    expect(summary.scope.kind).toBe('master');
    expect(summary.requiredCount).toBe(4);
    expect(summary.ownedCount).toBe(2);
    expect(summary.ownedReverseCount).toBe(1);
    expect(summary.ownedValue).toBeCloseTo(0.14 + 0.26);
    expect(summary.missingReverseValue).toBeCloseTo(2);
    expect(summary.costToComplete).toBeCloseTo(12);
    expect(summary.ownedValueCents + summary.missingCostCents).toBe(summary.valueCents);
  });

  it('a reverse-only owner fills one master pocket, not two', () => {
    const summary = computeSetSummary(cards, new Set(), new Set(), {
      ownedReverseIds: new Set(['sv8-2']),
    });

    expect(summary.ownedCount).toBe(1);
    expect(summary.byRole.primary?.owned).toBe(0);
    expect(summary.byRole.reverse?.owned).toBe(1);
    expect(summary.missingCostCents).toBe(14 + 26 + 1000);
  });

  it('an explicit scope wins over the legacy switches', () => {
    const summary = computeSetSummary(cards, new Set(), new Set(), {
      includeReverseInCost: true,
      scope: customScope(['reverse'], null),
    });

    expect(summary.scope.label).toBe('Custom scope');
    expect(summary.requiredCount).toBe(2);
    expect(summary.valueCents).toBe(226);
    expect(summary.missingCostCents).toBe(226);
  });

  it('a card with no price is unknown, counted as unpriced, never added as zero', () => {
    const summary = computeSetSummary(
      [...cards, card({ id: 'sv8-3', marketPrice: 0, priceSource: null })],
      new Set(),
      new Set()
    );

    expect(summary.requiredCount).toBe(3);
    expect(summary.pricedSlotCount).toBe(2);
    expect(summary.unpricedSlotCount).toBe(1);
    expect(summary.missingUnpricedCount).toBe(1);
    expect(summary.costIsComplete).toBe(false);
    expect(summary.slotCoveragePct).toBeCloseTo((2 / 3) * 100);
    expect(summary.pricedCardCount).toBe(2);
    expect(summary.priceCoveragePct).toBeCloseTo((2 / 3) * 100);
  });
});
