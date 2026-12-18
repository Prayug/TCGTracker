import { describe, expect, it } from 'vitest';
import { errorFromBody, toVisionError } from '../../../services/gradingService';
import { actionForFailure, canSend, countdown, ENDED_COPY, nextSide } from '../phoneFlow';
import { RECOVERY_COPY, recoveryOptions } from '../recovery';

describe('recoveryOptions', () => {
  it('after a lost answer, asks what happened before anything is uploaded again', () => {
    const lost = toVisionError(new Error('Network Error'), 'op');
    expect(recoveryOptions(lost)).toEqual(['check']);
    expect(RECOVERY_COPY.check.note).toMatch(/Nothing is uploaded again/);
  });

  it('when the server kept the photos, runs them again without an upload', () => {
    for (const code of ['vision_unavailable', 'vision_timeout', 'internal_error', 'not_ready']) {
      const error = errorFromBody(
        { code, resumable: true, ambiguous: code === 'vision_timeout' },
        503,
        'op'
      );
      expect(recoveryOptions(error)).toEqual(['resume']);
    }
    expect(RECOVERY_COPY.resume.note).toMatch(/Nothing is uploaded again/);
  });

  it('a refused photo needs a different photo, not a retry', () => {
    for (const code of [
      'quality_rejected',
      'image_too_large',
      'image_undecodable',
      'duplicate_image',
    ]) {
      expect(recoveryOptions(errorFromBody({ code, error: 'x' }, 422, 'op'))).toEqual(['retake']);
    }
  });

  it('uploading again is offered only when the server does not have the photos', () => {
    expect(recoveryOptions(errorFromBody({ code: 'operation_unknown' }, 404, 'op'))).toEqual([
      'send-again',
    ]);
    expect(RECOVERY_COPY['send-again'].note).toMatch(/uploads them once more/);
  });
});

describe('phone capture screens', () => {
  it('shows a manual reconnect when nothing reached the server', () => {
    expect(actionForFailure('network', '')).toEqual({ kind: 'reconnect' });
    expect(actionForFailure('rate_limited', '')).toEqual({ kind: 'reconnect' });
  });

  it('shows why a session ended', () => {
    expect(actionForFailure('capture_session_expired', '')).toEqual({
      kind: 'ended',
      reason: 'expired',
    });
    expect(actionForFailure('capture_session_cancelled', '')).toEqual({
      kind: 'ended',
      reason: 'cancelled',
    });
    expect(actionForFailure('capture_link_revoked', '')).toEqual({
      kind: 'ended',
      reason: 'replaced',
    });
    expect(actionForFailure('capture_session_in_use', '')).toEqual({
      kind: 'ended',
      reason: 'in-use',
    });
    expect(actionForFailure('capture_session_closed', '')).toEqual({
      kind: 'ended',
      reason: 'collected',
    });
    expect(actionForFailure('capture_token_required', '')).toEqual({
      kind: 'ended',
      reason: 'no-link',
    });
    expect(ENDED_COPY.expired.body).toMatch(/deleted/);
    expect(ENDED_COPY.expired.body).toMatch(/new code/);
  });

  it('asks for another photo when one is refused, using the server wording', () => {
    expect(actionForFailure('image_too_small', 'This photo is 200 by 280 pixels.')).toEqual({
      kind: 'retake',
      message: 'This photo is 200 by 280 pixels.',
    });
    expect(actionForFailure('capture_duplicate_image', 'Same photo as the front.').kind).toBe(
      'retake'
    );
  });

  it('walks the requested sides in order and allows sending the front alone', () => {
    const both = { sides: ['front', 'back'] as const, hasFront: false, hasBack: false };
    expect(nextSide({ ...both, sides: [...both.sides] })).toBe('front');
    expect(canSend({ ...both, sides: [...both.sides] })).toBe(false);
    expect(nextSide({ sides: ['front', 'back'], hasFront: true, hasBack: false })).toBe('back');
    expect(canSend({ sides: ['front', 'back'], hasFront: true, hasBack: false })).toBe(true);
    expect(nextSide({ sides: ['front', 'back'], hasFront: true, hasBack: true })).toBeNull();
    expect(nextSide({ sides: ['back'], hasFront: false, hasBack: false })).toBe('back');
    expect(canSend({ sides: ['back'], hasFront: true, hasBack: false })).toBe(false);
  });

  it('formats the time left', () => {
    expect(countdown(600)).toBe('10:00');
    expect(countdown(61.9)).toBe('1:01');
    expect(countdown(-5)).toBe('0:00');
  });
});
