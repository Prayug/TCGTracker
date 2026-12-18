import { beforeEach, describe, expect, it } from 'vitest';
import {
  addToSubmissionQueue,
  compareReturned,
  loadSubmissionQueue,
  recordReturnedGrade,
} from '../submissionQueue';

const NOW = new Date('2026-12-18T17:00:00.000Z');
const LATER = new Date('2027-02-02T09:30:00.000Z');

const queued = () =>
  addToSubmissionQueue(
    {
      gradingId: 'g1',
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      action: 'consider',
      psaRangeLabel: 'PSA 8–9',
      expectedUpside: null,
      predicted: { low: 8, high: 9 },
    },
    NOW
  )[0];

describe('returned from grading', () => {
  beforeEach(() => localStorage.clear());

  it('freezes the photo estimate when the card is queued', () => {
    const item = queued();
    expect(item.predicted).toEqual({ low: 8, high: 9 });
    expect(item.returned).toBeNull();
    expect(item.addedAt).toBe('2026-12-18T17:00:00.000Z');
    expect(item.id).toBe(`g1-${NOW.getTime()}`);
  });

  it('records the returned grade beside the untouched prediction', () => {
    const item = queued();
    const [after] = recordReturnedGrade(item.id, 9, ' 8123 4567 ', LATER);
    expect(after.predicted).toEqual({ low: 8, high: 9 });
    expect(after.returned).toEqual({
      grade: 9,
      cert: '81234567',
      recordedAt: '2027-02-02T09:30:00.000Z',
    });
    expect(compareReturned(after)).toEqual({ status: 'inside', grade: 9 });
    expect(loadSubmissionQueue()[0].returned?.grade).toBe(9);
  });

  it('says how far outside the estimate a grade landed, in either direction', () => {
    const item = queued();
    expect(compareReturned(recordReturnedGrade(item.id, 10, null, LATER)[0])).toEqual({
      status: 'above',
      grade: 10,
      by: 1,
    });
    expect(compareReturned(recordReturnedGrade(item.id, 6, null, LATER)[0])).toEqual({
      status: 'below',
      grade: 6,
      by: 2,
    });
  });

  it('refuses a grade PSA does not give', () => {
    const item = queued();
    expect(() => recordReturnedGrade(item.id, 9.5, null, LATER)).toThrow(RangeError);
    expect(loadSubmissionQueue()[0].returned).toBeNull();
  });

  it('has nothing to compare until a grade is recorded, and says so without a prediction', () => {
    const item = queued();
    expect(compareReturned(item)).toBeNull();
    const [bare] = addToSubmissionQueue(
      {
        gradingId: 'g2',
        cardId: 'x',
        cardName: 'Older entry',
        action: 'submit',
        psaRangeLabel: 'PSA estimate',
        expectedUpside: null,
      },
      NOW
    );
    expect(compareReturned(recordReturnedGrade(bare.id, 8, null, LATER)[0])).toEqual({
      status: 'no-prediction',
      grade: 8,
    });
  });

  it('records a PSA half-point grade and compares it with the frozen estimate', () => {
    // PSA issues half points from 1.5 to 8.5; an 8.5 return must be recordable.
    const item = queued();
    const [after] = recordReturnedGrade(item.id, 8.5, '81234567', LATER);
    expect(after.returned?.grade).toBe(8.5);
    expect(compareReturned(after)).toEqual({ status: 'inside', grade: 8.5 });
    expect(after.predicted).toEqual({ low: 8, high: 9 });
  });

  it('refuses grades PSA does not issue', () => {
    const item = queued();
    expect(() => recordReturnedGrade(item.id, 9.5, null, LATER)).toThrow(RangeError);
    expect(() => recordReturnedGrade(item.id, 0, null, LATER)).toThrow(RangeError);
  });
});
