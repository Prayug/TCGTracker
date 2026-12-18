/**
 * What a collector can do after an identify or grade request fails.
 *
 * The rule: photos are uploaded a second time only when the collector chooses
 * to. After an answer is lost, the first step is to ask the server what
 * happened; if it still holds the photos, it runs them again itself.
 */
import type { VisionRequestError } from '../../services/gradingService';

export type RecoveryOption =
  /** The server holds the photos: run the same operation again. Uploads nothing. */
  | 'resume'
  /** Nobody knows whether it finished: ask the server. Uploads nothing. */
  | 'check'
  /** The server does not have the photos: sending again is the collector's call. */
  | 'send-again'
  /** The photo itself was refused: a different photo is needed. */
  | 'retake';

export type Recovery<T> =
  | { outcome: 'done'; value: T }
  | { outcome: 'failed'; error: VisionRequestError }
  | { outcome: 'running' }
  | { outcome: 'resumable'; error: VisionRequestError }
  | { outcome: 'not-received' }
  | { outcome: 'unreachable' };

const PHOTO_CODES = [
  'quality_rejected',
  'image_too_large',
  'image_too_small',
  'image_undecodable',
  'image_format_unsupported',
  'image_missing',
  'duplicate_image',
];

export function recoveryOptions(
  error: Pick<VisionRequestError, 'code' | 'resumable' | 'ambiguous'>
): RecoveryOption[] {
  if (PHOTO_CODES.includes(error.code)) return ['retake'];
  if (error.resumable) return ['resume'];
  if (error.ambiguous || error.code === 'operation_in_progress') return ['check'];
  return ['send-again'];
}

export const RECOVERY_COPY: Record<RecoveryOption, { label: string; note: string }> = {
  resume: { label: 'Try again', note: 'Uses the photos already sent. Nothing is uploaded again.' },
  check: {
    label: 'Check what happened',
    note: 'Asks whether it finished. Nothing is uploaded again.',
  },
  'send-again': {
    label: 'Send the photos again',
    note: 'The server does not have these photos, so this uploads them once more.',
  },
  retake: { label: 'Retake', note: 'Replace the photo above, then send.' },
};
