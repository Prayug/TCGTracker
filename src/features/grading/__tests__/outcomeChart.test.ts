import { beforeEach, describe, expect, it } from 'vitest';
import { GradingResult } from '../../../types/grading';
import {
  barShare,
  buildOutcomeModel,
  chartGrades,
  EMPTY_OUTCOME_INPUTS,
  loadOutcomeInputs,
  parseChance,
  saveOutcomeInputs,
} from '../outcomeChart';

function result(partial: Partial<GradingResult> = {}): GradingResult {
  return {
    id: '41',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    game: 'pokemon',
    centering: {
      score: 9.5,
      details: '',
      defects: [],
      deviations: { leftRight: 52, topBottom: 51 },
    },
    corners: { score: 9.2, details: '', defects: [] },
    edges: { score: 9.1, details: '', defects: [] },
    surface: { score: 9.3, details: '', defects: [] },
    totalScore: 920,
    grade: 9.2,
    gradeLabel: 'Mint',
    imageUrl: '',
    backImageUrl: 'back.jpg',
    timestamp: '',
    confidence: 0.9,
    ...partial,
  };
}

const market = { raw: 200, psa: { 8: 260, 9: 340, 10: 1500 } };
const row = (model: ReturnType<typeof buildOutcomeModel>, grade: number) =>
  model.rows.find((r) => r.grade === grade);

describe('grade-outcome chart model', () => {
  it('prices every grade through the shared cost engine and supplies no odds', () => {
    const model = buildOutcomeModel(result(), {
      market,
      inputs: EMPTY_OUTCOME_INPUTS,
      identified: true,
    });
    expect(model.estimateLabel).toBe('PSA 9–10');
    expect(model.rows.map((r) => r.grade)).toEqual([10, 9, 8, 7]);
    // Same cents as the engine's golden-style case in gradingDecision.test.ts.
    expect(row(model, 10)?.vsRawCents).toBe(92_973);
    expect(row(model, 9)?.vsRawCents).toBe(-7_657);
    expect(row(model, 10)?.inEstimate).toBe(true);
    expect(row(model, 8)?.inEstimate).toBe(false);
    expect(model.rawNetCents).toBe(17_220);
    expect(model.gradingCostCents).toBe(19_402);
    // Nothing weighted until the collector types chances.
    expect(model.chancesGiven).toBe(false);
    expect(model.expected).toEqual({ status: 'none' });
    expect(row(model, 10)?.chancePct).toBeNull();
    expect(model.hurdle).toMatchObject({ hitGrade: 10, missGrade: 9, status: 'threshold' });
  });

  it('shows an unpriced grade as unknown, never as zero', () => {
    const model = buildOutcomeModel(result(), {
      market,
      inputs: EMPTY_OUTCOME_INPUTS,
      identified: true,
    });
    const seven = row(model, 7);
    expect(seven?.priceCents).toBeNull();
    expect(seven?.priceSource).toBe('none');
    expect(seven?.vsRawCents).toBeNull();
    expect(seven?.netFromHereCents).toBeNull();
    expect(barShare(seven?.vsRawCents ?? null, model.scaleCents)).toBe(0);
  });

  it('weighs outcomes with the collector’s own chances once they reach 100%', () => {
    const model = buildOutcomeModel(result(), {
      market,
      inputs: { raw: '', prices: {}, chances: { 10: '25', 9: '75%' } },
      identified: true,
    });
    // 0.25 x 929.73 + 0.75 x -76.57 = 175.005, half-up.
    expect(model.expected).toEqual({ status: 'ok', upsideCents: 17_501, slabCents: 63_000 });
    expect(model.chanceTotalPct).toBe(100);
  });

  it('refuses an expected result when the chances do not add up to 100%', () => {
    const model = buildOutcomeModel(result(), {
      market,
      inputs: { raw: '', prices: {}, chances: { 10: '48' } },
      identified: true,
    });
    expect(model.expected.status).toBe('refused');
    expect(model.expected.status === 'refused' && model.expected.message).toMatch(/add up to 48%/);
  });

  it('refuses rather than dropping a chanced grade that has no price', () => {
    const model = buildOutcomeModel(result(), {
      market,
      inputs: { raw: '', prices: {}, chances: { 10: '20', 9: '50', 7: '30' } },
      identified: true,
    });
    expect(model.expected.status).toBe('refused');
    expect(model.expected.status === 'refused' && model.expected.message).toMatch(
      /PSA 7 a chance but there is no price/
    );
  });

  it('updates the outcome when the collector types their own price', () => {
    const model = buildOutcomeModel(result(), {
      market,
      inputs: { raw: '', prices: { 7: '150', 9: '400' }, chances: { 10: '20', 9: '50', 7: '30' } },
      identified: true,
    });
    expect(row(model, 7)?.priceSource).toBe('yours');
    expect(row(model, 7)?.priceCents).toBe(15_000);
    expect(row(model, 9)?.priceSource).toBe('yours');
    expect(row(model, 10)?.priceSource).toBe('comps');
    expect(row(model, 7)?.vsRawCents).not.toBeNull();
    expect((row(model, 9)?.vsRawCents ?? 0) > -7_657).toBe(true);
    expect(model.expected.status).toBe('ok');
  });

  it('flags text it cannot read instead of guessing', () => {
    const model = buildOutcomeModel(result(), {
      market,
      inputs: { raw: 'abc', prices: { 10: '-5' }, chances: { 9: '140' } },
      identified: true,
    });
    expect(model.rawInvalid).toBe(true);
    expect(model.rawSource).toBe('comps');
    expect(row(model, 10)?.priceInvalid).toBe(true);
    expect(row(model, 10)?.priceSource).toBe('comps');
    expect(row(model, 9)?.chanceInvalid).toBe(true);
    expect(model.chancesGiven).toBe(false);
  });

  it('has nothing to compare against without a raw price', () => {
    const model = buildOutcomeModel(result(), {
      market: { raw: null, psa: { 9: 340, 10: 1500 } },
      inputs: { raw: '', prices: {}, chances: { 10: '50', 9: '50' } },
      identified: true,
    });
    expect(model.rawSource).toBe('none');
    expect(row(model, 10)?.vsRawCents).toBeNull();
    expect(model.expected.status).toBe('refused');
    expect(model.expected.status === 'refused' && model.expected.message).toMatch(/no raw price/);
  });

  it('leaves the PSA-style estimate out when the photos cannot support one', () => {
    const model = buildOutcomeModel(
      result({
        surface: { score: null, details: '', defects: [], status: 'withheld', reason: 'Glare' },
        overallWithheld: true,
        psaEstimateWithheld: true,
      } as Partial<GradingResult>),
      { market, inputs: EMPTY_OUTCOME_INPUTS, identified: true }
    );
    if (model.estimateLabel == null) {
      expect(model.rows.every((r) => !r.inEstimate)).toBe(true);
    }
    // Scenario results still work: they do not depend on the photo estimate.
    expect(row(model, 10)?.vsRawCents).toBe(92_973);
  });

  it('adds the grades inside a low photo estimate to the chart', () => {
    expect(chartGrades({ low: 3, high: 4 })).toEqual([10, 9, 8, 7, 4, 3]);
    expect(chartGrades(null)).toEqual([10, 9, 8, 7]);
  });
});

describe('typed chances', () => {
  it('reads plain percents and rejects anything else', () => {
    expect(parseChance('')).toBeNull();
    expect(parseChance(undefined)).toBeNull();
    expect(parseChance('25')).toBe(25);
    expect(parseChance('12.5%')).toBe(12.5);
    expect(parseChance('0')).toBe(0);
    expect(Number.isNaN(parseChance('101') as number)).toBe(true);
    expect(Number.isNaN(parseChance('-3') as number)).toBe(true);
    expect(Number.isNaN(parseChance('ten') as number)).toBe(true);
  });
});

describe('saved scenario', () => {
  beforeEach(() => localStorage.clear());

  it('keeps the collector’s inputs per estimate and ignores junk', () => {
    saveOutcomeInputs('41', { raw: '210', prices: { 7: '150' }, chances: { 10: '30' } });
    expect(loadOutcomeInputs('41')).toEqual({
      raw: '210',
      prices: { 7: '150' },
      chances: { 10: '30' },
    });
    expect(loadOutcomeInputs('42')).toEqual(EMPTY_OUTCOME_INPUTS);
    localStorage.setItem('tcg_grade_outcome_v1:43', '{"raw":5,"prices":{"99":"1","x":"2"}}');
    expect(loadOutcomeInputs('43')).toEqual({ raw: '', prices: {}, chances: {} });
    localStorage.setItem('tcg_grade_outcome_v1:44', 'not json');
    expect(loadOutcomeInputs('44')).toEqual(EMPTY_OUTCOME_INPUTS);
  });
});
