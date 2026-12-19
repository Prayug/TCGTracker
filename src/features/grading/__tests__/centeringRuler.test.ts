import { describe, expect, it } from 'vitest';
import { AxisOutcome, GradingResult } from '../../../types/grading';
import { centeringReadings, rulerMax, rulerPosition, splitLabel } from '../centeringRuler';

function withCentering(axis: Partial<AxisOutcome>, backImageUrl?: string): GradingResult {
  return {
    id: '9',
    cardId: '',
    cardName: 'Card',
    game: 'pokemon',
    axes: { centering: axis as AxisOutcome },
    backImageUrl,
  } as unknown as GradingResult;
}

// The shape the real vision service returned (recorded in visionGradeRecorded.ts).
const front = {
  score: 10,
  status: 'measured' as const,
  reason: null,
  uncertainty: { low: 10, high: 10, basis: 'border-fit' },
  measurement: {
    bordersMm: { left: 3.24, right: 3.18, top: 3.21, bottom: 3.17 },
    boundSigmas: 2,
    leftRight: { ratio: 50.5, low: 50, high: 52.1 },
    topBottom: { ratio: 50.3, low: 50, high: 51.9 },
  },
};

describe('centering ruler readings', () => {
  it('reads the measured split, its error bounds and which border is wider', () => {
    const [f] = centeringReadings(
      withCentering({ sides: { front, back: null } } as Partial<AxisOutcome>, 'back.jpg')
    );
    expect(f.status).toBe('measured');
    expect(f.leftRight).toEqual({
      ratio: 50.5,
      low: 50,
      high: 52.1,
      wider: 'left',
      mm: [3.24, 3.18],
    });
    expect(f.topBottom?.wider).toBe('top');
    expect(f.boundSigmas).toBe(2);
    expect(splitLabel(f.leftRight!.ratio)).toBe('50.5/49.5');
  });

  it('keeps a withheld side as not measured with its reason, never as centred', () => {
    const readings = centeringReadings(
      withCentering(
        {
          sides: {
            front,
            back: {
              score: null,
              status: 'withheld',
              reason: 'Back border not found.',
              uncertainty: null,
            },
          },
        } as Partial<AxisOutcome>,
        'back.jpg'
      )
    );
    const back = readings[1];
    expect(back.status).toBe('withheld');
    expect(back.reason).toBe('Back border not found.');
    expect(back.leftRight).toBeNull();
  });

  it('says why the back is missing when no back photo was sent', () => {
    const readings = centeringReadings(
      withCentering({ sides: { front, back: null } } as Partial<AxisOutcome>)
    );
    expect(readings[1].status).toBe('missing');
    expect(readings[1].reason).toMatch(/No back photo/);
  });

  it('does not invent a reading from a score alone', () => {
    const readings = centeringReadings(
      withCentering({
        sides: {
          front: { score: 9, status: 'measured', reason: null, uncertainty: null },
          back: null,
        },
      } as Partial<AxisOutcome>)
    );
    expect(readings[0].status).toBe('missing');
    expect(readings[0].leftRight).toBeNull();
  });

  it('normalises a ratio given from the narrow side and keeps bounds around it', () => {
    const readings = centeringReadings(
      withCentering({
        sides: {
          front: {
            ...front,
            measurement: { leftRight: { ratio: 38, low: 58, high: 66 } },
          },
          back: null,
        },
      } as Partial<AxisOutcome>)
    );
    expect(readings[0].leftRight?.ratio).toBe(62);
    expect(readings[0].leftRight?.low).toBe(58);
    expect(readings[0].leftRight?.high).toBe(66);
  });

  it('places readings on a ruler that stretches past 75/25 only when needed', () => {
    expect(rulerPosition(50, 75)).toBe(0);
    expect(rulerPosition(62.5, 75)).toBe(0.5);
    expect(rulerPosition(90, 75)).toBe(1);
    const wide = centeringReadings(
      withCentering({
        sides: {
          front: { ...front, measurement: { leftRight: { ratio: 78, low: 76, high: 81 } } },
          back: null,
        },
      } as Partial<AxisOutcome>)
    );
    expect(rulerMax(wide)).toBe(90);
    expect(
      rulerMax(
        centeringReadings(withCentering({ sides: { front, back: null } } as Partial<AxisOutcome>))
      )
    ).toBe(75);
  });
});
