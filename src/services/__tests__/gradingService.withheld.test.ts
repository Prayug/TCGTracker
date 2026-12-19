import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyReview,
  errorFromBody,
  historyEntryFromReport,
  newOperationId,
  parseGradingReport,
  toVisionError,
} from '../gradingService';
import { hasOverallEstimate } from '../../types/grading';
import { RECORDED_API_GRADE } from './fixtures/apiGradeRecorded';

const measured = (score: number) => ({
  score,
  status: 'measured',
  reason: null,
  uncertainty: { low: score - 1, high: Math.min(10, score + 1), basis: 'heuristic-band' },
  sources: ['classical-cv'],
  sides: { front: { score, status: 'measured' }, back: null },
});
const withheld = (reason: string) => ({
  score: null,
  status: 'withheld',
  reason,
  uncertainty: null,
  sources: [],
  sides: { front: { score: null, status: 'withheld', reason }, back: null },
});

/** What the API returns for a report whose surface could not be measured. */
const apiReport = {
  id: 'grade-1',
  operationId: '00000000-0000-4000-8000-000000000001',
  cardId: '',
  cardName: 'Unknown Card',
  game: 'pokemon',
  grade: 8.5,
  gradeLabel: 'NM-MT+ 8.5',
  totalScore: 850,
  axes: {
    centering: measured(9),
    corners: measured(8.5),
    edges: measured(9),
    surface: withheld('Glare covers the lower right corner.'),
  },
  overall: {
    estimate: 8.5,
    status: 'measured',
    low: 7,
    high: 9,
    axesUsed: ['centering', 'corners', 'edges'],
  },
  centering: { score: 9, details: '', defects: [] },
  corners: { score: 8.5, details: '', defects: ['Light whitening'] },
  edges: { score: 9, details: '', defects: [] },
  surface: { score: null, withheld: true, withheldReason: 'Glare covers the lower right corner.' },
  front: {
    centering: { score: 9 },
    corners: { score: 8.5 },
    edges: { score: 9 },
    surface: { score: null, withheld: true },
  },
  imageUrl: 'data:image/jpeg;base64,AAAA',
  timestamp: '2026-12-18T18:00:00.000Z',
};

describe('parseGradingReport', () => {
  it('keeps a withheld axis unknown with its reason, at every level of the report', () => {
    const report = parseGradingReport(apiReport);
    expect(report.axes.surface).toMatchObject({
      score: null,
      status: 'withheld',
      reason: 'Glare covers the lower right corner.',
    });
    expect(report.surface.score).toBeNull();
    expect(report.surface.withheld).toBe(true);
    expect(report.surface.withheldReason).toBe('Glare covers the lower right corner.');
    expect(report.front?.surface.score).toBeNull();
    expect(report.axes.corners.score).toBe(8.5);
    expect(report.corners.defects).toEqual(['Light whitening']);
    expect(report.overall.axesWithheld).toEqual([
      { axis: 'surface', reason: 'Glare covers the lower right corner.' },
    ]);
    expect(hasOverallEstimate(report)).toBe(true);
  });

  it('reads the answer recorded from the real service: surface stays unknown beside shadow numbers', () => {
    const report = parseGradingReport(RECORDED_API_GRADE.grading);
    const reason =
      'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.';
    // The shadow surface models reported 2, 4 and 7 for this card. None of them is a score.
    const shadow = (
      RECORDED_API_GRADE.grading.models as Array<{ id: string; mode: string }>
    ).filter((m) => m.id.includes('surface'));
    expect(shadow.length).toBeGreaterThan(0);
    expect(shadow.every((m) => m.mode === 'shadow')).toBe(true);
    expect(report.axes.surface).toEqual({
      score: null,
      status: 'withheld',
      reason,
      uncertainty: null,
      sources: [],
      sides: {
        front: { score: null, status: 'withheld', reason, uncertainty: null },
        back: { score: null, status: 'withheld', reason, uncertainty: null },
      },
    });
    expect(report.surface).toMatchObject({ score: null, withheld: true, withheldReason: reason });
    expect(report.front?.surface.score).toBeNull();
    expect(report.back?.surface.score).toBeNull();
    expect(report.axes.centering).toMatchObject({
      score: 10,
      status: 'measured',
      uncertainty: { low: 10, high: 10, basis: 'border-fit' },
    });
    expect(report.overall).toMatchObject({
      estimate: 10,
      status: 'measured',
      low: 8,
      high: 10,
      axesUsed: ['centering', 'corners', 'edges'],
      axesWithheld: [{ axis: 'surface', reason }],
    });
    expect(report.cardConfirmed).toBe(false);
    expect(report.estimatedGradedValue).toBeNull();
    expect(hasOverallEstimate(report)).toBe(true);

    const entry = historyEntryFromReport(report);
    expect(entry.axes.surface).toEqual({ score: null, status: 'withheld' });
    expect(entry).toMatchObject({ grade: 10, gradeStatus: 'measured', gradeLow: 8, gradeHigh: 10 });
  });

  it('reads a withheld overall estimate as no grade, never as 0', () => {
    const report = parseGradingReport({
      ...apiReport,
      grade: null,
      gradeLabel: null,
      totalScore: null,
      overall: { estimate: null, status: 'withheld', reason: 'Only centering could be measured.' },
    });
    expect(report.grade).toBeNull();
    expect(report.totalScore).toBeNull();
    expect(report.gradeLabel).toBeNull();
    expect(report.overall).toMatchObject({
      estimate: null,
      status: 'withheld',
      low: null,
      high: null,
    });
    expect(hasOverallEstimate(report)).toBe(false);
    expect(historyEntryFromReport(report)).toMatchObject({ grade: null, gradeStatus: 'withheld' });
  });

  it('treats a 0 saved by the old writer as not measured', () => {
    // The shape older builds wrote to local history: a withheld surface saved as 0.
    const old = parseGradingReport({
      id: 'grade-old',
      cardName: 'Graded Card',
      grade: 7.5,
      totalScore: 750,
      centering: { score: 9, details: '', defects: [] },
      corners: { score: 7.5, details: '', defects: [] },
      edges: { score: 8, details: '', defects: [] },
      surface: { score: 0, details: '', defects: [] },
      imageUrl: '',
      timestamp: '2026-10-01T00:00:00.000Z',
    });
    expect(old.axes.surface).toMatchObject({ score: null, status: 'withheld' });
    expect(old.surface.score).toBeNull();
    expect(old.axes.centering.score).toBe(9);
    expect(old.grade).toBe(7.5);
  });

  it('gives an axis that is missing altogether no score', () => {
    const report = parseGradingReport({ id: 'x', grade: 8, centering: { score: 8 } });
    expect(report.axes.edges).toMatchObject({ score: null, status: 'withheld' });
    expect(report.edges.score).toBeNull();
    expect(report.axes.centering.score).toBe(8);
  });

  it('converts the pre-2026 250-point scale and never returns a made-up slab value', () => {
    const report = parseGradingReport({
      id: 'x',
      grade: 9,
      estimatedGradedValue: 480,
      centering: { score: 225 },
    });
    expect(report.axes.centering.score).toBe(9);
    expect(report.estimatedGradedValue).toBeNull();
  });
});

describe('applyReview', () => {
  const at = '2026-12-18T18:05:00.000Z';

  it('records an own call beside the report and leaves the model output alone', () => {
    const report = parseGradingReport(apiReport);
    const before = JSON.stringify({
      axes: report.axes,
      overall: report.overall,
      grade: report.grade,
    });
    const review = applyReview(report.review, { kind: 'override', axis: 'surface', value: 8 }, at);
    expect(review.overrides.surface).toEqual({ value: 8, note: null, createdAt: at });
    expect(
      JSON.stringify({ axes: report.axes, overall: report.overall, grade: report.grade })
    ).toBe(before);
    expect(report.axes.surface.score).toBeNull();
  });

  it('withdraws an own call and keeps the entry that says so', () => {
    const first = applyReview(undefined, { kind: 'override', axis: 'overall', value: 7.5 }, at);
    const second = applyReview(first, { kind: 'override', axis: 'overall', value: null }, at);
    expect(second.overrides.overall).toBeUndefined();
    expect(second.entries).toHaveLength(2);
  });

  it('keeps one dispute per finding and drops it when the finding is confirmed', () => {
    const label = 'Whitening on the top left corner';
    let review = applyReview(
      undefined,
      { kind: 'dispute', axis: 'corners', label, reason: 'glare' },
      at
    );
    review = applyReview(review, { kind: 'dispute', axis: 'corners', label, reason: 'print' }, at);
    expect(review.disputes).toHaveLength(1);
    expect(review.disputes[0].reason).toBe('print');
    review = applyReview(review, { kind: 'confirm', axis: 'corners', label }, at);
    expect(review.disputes).toHaveLength(0);
    expect(review.entries).toHaveLength(3);
  });
});

describe('request failures', () => {
  beforeEach(() => localStorage.clear());

  it('marks a lost connection as ambiguous and not resumable', () => {
    const error = toVisionError(new Error('Network Error'), 'op-1');
    expect(error).toMatchObject({
      code: 'network',
      ambiguous: true,
      resumable: false,
      operationId: 'op-1',
    });
  });

  it('reads a resumable timeout from the API', () => {
    const error = errorFromBody(
      {
        success: false,
        code: 'vision_timeout',
        error: 'x',
        resumable: true,
        ambiguous: true,
        operationId: 'op-2',
      },
      504,
      'op-2'
    );
    expect(error).toMatchObject({
      code: 'vision_timeout',
      resumable: true,
      ambiguous: true,
      status: 504,
    });
    expect(error.message).not.toBe('x');
  });

  it('carries one correction with its side and region', () => {
    const error = errorFromBody(
      {
        code: 'quality_rejected',
        error: 'The back photo cannot be graded.',
        correction: {
          code: 'glare',
          side: 'back',
          message: 'Glare covers the lower right corner. Tilt the light and retake the back.',
          region: { x: 0.61, y: 0.66, width: 0.3, height: 0.25 },
          regionSpace: 'original',
        },
      },
      422,
      'op-3'
    );
    expect(error.side).toBe('back');
    expect(error.correction?.region).toEqual({ x: 0.61, y: 0.66, width: 0.3, height: 0.25 });
    expect(error.message).toBe(
      'Glare covers the lower right corner. Tilt the light and retake the back.'
    );
  });

  it('does not show unfamiliar server text to the collector', () => {
    const error = errorFromBody(
      { code: 'something_new', error: 'Traceback (most recent call last)' },
      500,
      null
    );
    expect(error.code).toBe('unknown');
    expect(error.message).toBe('That did not work.');
  });

  it('makes operation ids that the API accepts', () => {
    expect(newOperationId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(newOperationId()).not.toBe(newOperationId());
  });
});
