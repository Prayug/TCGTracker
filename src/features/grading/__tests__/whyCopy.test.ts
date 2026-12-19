import { describe, expect, it } from 'vitest';
import { GradingResult } from '../../../types/grading';
import { buildGradeDecision } from '../gradingDecision';

const cat = (score: number) => ({ score, details: '', defects: [] as string[] });

function result(scores: [number, number, number, number]): GradingResult {
  const [centering, corners, edges, surface] = scores;
  return {
    id: '11',
    cardId: '',
    cardName: 'Card',
    game: 'pokemon',
    centering: cat(centering),
    corners: cat(corners),
    edges: cat(edges),
    surface: cat(surface),
    totalScore: 1000,
    grade: 10,
    gradeLabel: 'Gem Mint',
    imageUrl: '',
    backImageUrl: 'back.jpg',
    timestamp: '',
    confidence: 0.9,
  } as GradingResult;
}

describe('why the estimate sits where it does', () => {
  it('does not call one category the weakest when every measured one scores the same', () => {
    const decision = buildGradeDecision(result([10, 10, 10, 10]), { identified: true });
    expect(decision.why).not.toMatch(/weakest/);
    expect(decision.why).toMatch(/score the same/);
  });

  it('says nothing was measured instead of naming a withheld category', () => {
    const withheld = { score: null, details: '', defects: [] as string[], withheld: true };
    const report = {
      ...result([10, 10, 10, 10]),
      centering: withheld,
      corners: withheld,
      edges: withheld,
      surface: withheld,
    } as unknown as GradingResult;
    expect(buildGradeDecision(report, { identified: true }).why).toBe(
      'No category could be measured from these photos.'
    );
  });

  it('still names the weakest category when one is lower', () => {
    const decision = buildGradeDecision(result([9, 8.5, 9, 9]), { identified: true });
    expect(decision.why).toBe('Corners is the weakest category.');
  });
});
