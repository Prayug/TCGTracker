import { describe, expect, it } from 'vitest';
import { AxisOutcome, GradingResult } from '../../../types/grading';
import { buildGradeDecision } from '../gradingDecision';

const measured = (score: number): AxisOutcome => ({
  score,
  status: 'measured',
  reason: null,
  uncertainty: null,
  sources: ['classical-cv'],
  sides: { front: null, back: null },
});

function result(surface: AxisOutcome): GradingResult {
  return {
    id: '7',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    game: 'pokemon',
    axes: {
      centering: measured(9),
      corners: measured(8.5),
      edges: measured(9),
      surface,
    },
    centering: { score: 9, details: '', defects: [] },
    corners: { score: 8.5, details: '', defects: [] },
    edges: { score: 9, details: '', defects: [] },
    surface: { score: surface.score as number, details: '', defects: [] },
    totalScore: 880,
    grade: 8.8,
    gradeLabel: null,
    imageUrl: '',
    backImageUrl: 'back.jpg',
    timestamp: '',
    confidence: 0.85,
  } as GradingResult;
}

describe('a withheld surface reads as not measured', () => {
  const withheld: AxisOutcome = {
    score: null,
    status: 'withheld',
    reason: 'Glare covers most of the front; surface cannot be judged from this photo.',
    uncertainty: null,
    sources: [],
    sides: { front: null, back: null },
  };

  it('widens the range and says the surface is unknown instead of describing findings', () => {
    const measuredDecision = buildGradeDecision(result(measured(9)), { identified: true });
    const decision = buildGradeDecision(result(withheld), { identified: true });
    expect(decision.surfaceUnknown).toBe(true);
    expect(measuredDecision.surfaceUnknown).toBe(false);
    const width = (d: typeof decision) => (d.psaRange ? d.psaRange.high - d.psaRange.low : 0);
    expect(width(decision)).toBeGreaterThan(width(measuredDecision));
    expect(decision.confidenceReason).toMatch(/Glare covers most of the front/);
    expect(decision.confidenceReason).not.toMatch(/Surface findings may include/);
  });
});

describe('a range from the vision service', () => {
  it('is kept as sent when the service withheld the surface, so history and the page agree', () => {
    const base = {
      score: null,
      status: 'withheld' as const,
      reason: 'Surface wear was not scored.',
      uncertainty: null,
      sources: [],
      sides: { front: null, back: null },
    };
    const r = { ...result(base), psaRange: { low: 8, high: 10 } } as GradingResult;
    const decision = buildGradeDecision(r, { identified: true });
    expect(decision.psaRangeLabel).toBe('PSA 8–10');
    expect(decision.surfaceUnknown).toBe(true);
    expect(decision.confidenceReason).toMatch(/Surface not measured/);
  });
});
