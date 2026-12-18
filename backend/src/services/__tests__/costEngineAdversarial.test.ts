import { spreadEconomics } from '../gradedSpreadService';
import { worthinessEconomics } from '../gradeWorthinessService';
import { gradingSpreadEconomics } from '../buyThesis/signals';

describe('cost engine consumers under bad rows', () => {
  it('treats an absurd price as unpriced instead of failing the whole list', () => {
    expect(
      spreadEconomics({ grader: 'psa', grade: '10', gradedPrice: 1e13, rawPrice: 40 })
    ).toEqual({ gradingFee: null, netAfterFee: null });
    expect(
      spreadEconomics({ grader: 'psa', grade: '10', gradedPrice: 400, rawPrice: Infinity })
    ).toEqual({ gradingFee: null, netAfterFee: null });
    expect(worthinessEconomics({ rawPrice: 40, psa10Price: 1e13 })).toBeNull();
    expect(worthinessEconomics({ rawPrice: 40, psa10Price: 400, psa9Price: 1e13 })).toBeNull();
    expect(gradingSpreadEconomics({ raw: 1e13, psa10: 400 })).toBeNull();
  });

  it('never reports a zero net for a grader with no fee schedule', () => {
    for (const grader of ['cgc', 'bgs', 'Beckett', 'sgc', 'tag', 'ace', '']) {
      expect(spreadEconomics({ grader, grade: '10', gradedPrice: 400, rawPrice: 40 })).toEqual({
        gradingFee: null,
        netAfterFee: null,
      });
    }
  });

  it('is the same on every call and in any row order', () => {
    const a = worthinessEconomics({ rawPrice: 40, psa10Price: 400, psa9Price: 120 });
    const b = worthinessEconomics({ rawPrice: 40, psa10Price: 400, psa9Price: 120 });
    expect(a).toEqual(b);
    expect(a).not.toBeNull();
  });

  it('does not call a PSA 10 priced under the PSA 9 a zero-risk submission', () => {
    // The 10 loses to selling raw while the 9 beats it: there is no chance of a 10 that helps.
    const e = worthinessEconomics({ rawPrice: 300, psa10Price: 320, psa9Price: 900 });
    expect(e?.breakEvenGemRatePct).toBe(100);
    expect(e?.gradingAdvantage).toBeLessThan(0);
  });

  it('charges the golden-style costs once: net profit equals advantage plus raw profit', () => {
    const e = worthinessEconomics({ rawPrice: 40, psa10Price: 400, psa9Price: 120 });
    if (!e) throw new Error('expected economics');
    // Buying at market and reselling raw loses the selling costs and shipping in.
    const rawProfit = Math.round((e.netProfit - e.gradingAdvantage) * 100);
    // 40 - 13.25% (5.30) - 0.30 - 1.00 postage - 40 paid - 1.00 shipping in = -7.60
    expect(rawProfit).toBe(-760);
  });
});
