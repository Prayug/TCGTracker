import {
  PSA_FEE_CONTEXT,
  estimatePsaGradingFee,
  scoreCard,
  worthinessEconomics,
} from '../gradeWorthinessService';

describe('PSA grading fee estimate', () => {
  it('uses the Regular estimate as the lowest tier', () => {
    const low = estimatePsaGradingFee(80);
    expect(low.tier).toBe('Regular');
    expect(low.baseFee).toBe(79.99);
    expect(low.fee).toBe(79.99);
  });

  it('adds insurance above $499 declared', () => {
    const mid = estimatePsaGradingFee(1000);
    expect(mid.tier).toBe('Regular');
    expect(mid.insurance).toBeCloseTo((1000 - 499) * 0.02, 2);
    expect(mid.fee).toBeCloseTo(79.99 + mid.insurance, 2);
  });

  it('steps up tiers for higher declared values', () => {
    expect(estimatePsaGradingFee(2000).tier).toBe('Express');
    expect(estimatePsaGradingFee(4000).tier).toBe('Super Express');
    expect(estimatePsaGradingFee(8000).tier).toBe('Walk-Through');
  });

  it('makes a $5 raw / $80 PSA 10 submission unprofitable after fees', () => {
    const fee = estimatePsaGradingFee(80).fee;
    const net = 80 - 5 - fee;
    expect(net).toBeLessThan(0);
  });

  it('keeps the exact tier boundary of the schedule', () => {
    expect(estimatePsaGradingFee(1499).tier).toBe('Regular');
    expect(estimatePsaGradingFee(1499.01).tier).toBe('Express');
    expect(estimatePsaGradingFee(499).insurance).toBe(0);
  });

  it('labels the schedule as an estimate with a source and date, not as current pricing', () => {
    expect(PSA_FEE_CONTEXT.status).toBe('editable-estimate');
    expect(PSA_FEE_CONTEXT.asOf).toBe('2026-06');
    expect(PSA_FEE_CONTEXT.source).toMatch(/Not checked against PSA/);
    expect(PSA_FEE_CONTEXT.note).toMatch(/our estimate as of June 2026/);
    expect(PSA_FEE_CONTEXT.note).not.toMatch(/current floor/);
    expect(PSA_FEE_CONTEXT.floorFee).toBe(79.99);
  });
});

describe('worth-grading economics', () => {
  it('counts selling fees, postage and shipping, not just slab minus raw minus fee', () => {
    const e = worthinessEconomics({ rawPrice: 100, psa10Price: 600 });
    // 600 - 79.50 - 0.30 - 5.00 = 515.20 from the sale.
    // Out: 100 + 1 shipping + 79.99 fee + 25 shipping + 2.02 insurance = 208.01.
    expect(e?.gradingFee).toBe(82.01);
    expect(e?.gradingCost).toBe(107.01);
    expect(e?.costBasis).toBe(208.01);
    expect(e?.netProfit).toBe(307.19);
    // The old figure was 600 - 100 - 82.01 = 417.99.
    expect(e?.netProfit).toBeLessThan(417.99);
    expect(e?.netRoiPct).toBeCloseTo((307.19 / 208.01) * 100, 3);
  });

  it('charges the upper tier one cent past a ceiling', () => {
    const under = worthinessEconomics({ rawPrice: 200, psa10Price: 1499 });
    const over = worthinessEconomics({ rawPrice: 200, psa10Price: 1499.01 });
    expect(under?.gradingTier).toBe('Regular');
    expect(over?.gradingTier).toBe('Express');
    // $69.01 more fee for one more cent of slab price.
    expect((under?.netProfit ?? 0) - (over?.netProfit ?? 0)).toBeCloseTo(69, 2);
  });
});

describe('grade worthiness scoring', () => {
  it('ranks high-net-ROI easy-gem above high-net-ROI hard-gem', () => {
    const easy = scoreCard({ netRoiPct: 200, gemRatePct: 40, psa10Pop: 2000 });
    const hard = scoreCard({ netRoiPct: 200, gemRatePct: 3, psa10Pop: 40 });
    expect(easy.score).toBeGreaterThan(hard.score);
    expect(easy.gemEaseScore).toBeGreaterThan(hard.gemEaseScore);
  });

  it('ranks fat after-fee ROI above thin ROI at same gem rate', () => {
    const fat = scoreCard({ netRoiPct: 300, gemRatePct: 20, psa10Pop: 500 });
    const thin = scoreCard({ netRoiPct: 40, gemRatePct: 20, psa10Pop: 500 });
    expect(fat.score).toBeGreaterThan(thin.score);
    expect(fat.upliftScore).toBeGreaterThan(thin.upliftScore);
  });

  it('does not pin every high-ROI card at 100', () => {
    const a = scoreCard({ netRoiPct: 400, gemRatePct: 30, psa10Pop: 1000 });
    const b = scoreCard({ netRoiPct: 800, gemRatePct: 30, psa10Pop: 1000 });
    expect(b.score).toBeGreaterThan(a.score);
    expect(a.score).toBeLessThan(100);
  });
});
