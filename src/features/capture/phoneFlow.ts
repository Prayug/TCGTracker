/**
 * What the phone capture page shows, decided from the session and from how a
 * request failed. Kept free of React so every screen can be tested directly.
 */
import type {
  CaptureErrorCode,
  CaptureSession,
  CaptureSide,
} from '../../services/captureSessionApi';

export type EndedReason =
  | 'no-link'
  | 'expired'
  | 'cancelled'
  | 'replaced'
  | 'in-use'
  | 'collected'
  | 'not-found';

export const ENDED_COPY: Record<EndedReason, { title: string; body: string }> = {
  'no-link': {
    title: 'This link is incomplete',
    body: 'Scan the code on your computer again. Typing the address by hand leaves out the part that lets this phone send photos.',
  },
  expired: {
    title: 'This code has run out',
    body: 'Codes last ten minutes. Any photos sent with it were deleted. Start a new code on your computer and scan it.',
  },
  cancelled: {
    title: 'Capture was closed on your computer',
    body: 'Photos sent with this code were deleted. Start a new code on your computer to try again.',
  },
  replaced: {
    title: 'This code was replaced',
    body: 'A new code was started on your computer, which cancelled this one and deleted its photos. Scan the new code.',
  },
  'in-use': {
    title: 'Another phone is using this code',
    body: 'Only the first phone to send a photo can use a code. Carry on with that phone, or start a new code on your computer.',
  },
  collected: {
    title: 'Photos already received',
    body: 'Your computer has these photos and they have been deleted from the server. You can close this page.',
  },
  'not-found': {
    title: 'This code is not recognised',
    body: 'It may be from an older session. Start a new code on your computer and scan it.',
  },
};

export type FailureAction =
  /** The session is over; show the ended screen. */
  | { kind: 'ended'; reason: EndedReason }
  /** Nothing reached the server; keep everything and offer a manual reconnect. */
  | { kind: 'reconnect' }
  /** The photo was refused; ask for a different one. */
  | { kind: 'retake'; message: string }
  /** Something recoverable on the same screen. */
  | { kind: 'notice'; message: string };

export function actionForFailure(code: CaptureErrorCode, message: string): FailureAction {
  switch (code) {
    case 'network':
    case 'rate_limited':
    case 'capture_storage_failed':
      return { kind: 'reconnect' };
    case 'capture_session_expired':
      return { kind: 'ended', reason: 'expired' };
    case 'capture_session_cancelled':
      return { kind: 'ended', reason: 'cancelled' };
    case 'capture_link_revoked':
    case 'capture_token_invalid':
      return { kind: 'ended', reason: 'replaced' };
    case 'capture_token_required':
      return { kind: 'ended', reason: 'no-link' };
    case 'capture_session_in_use':
      return { kind: 'ended', reason: 'in-use' };
    case 'capture_session_closed':
      return { kind: 'ended', reason: 'collected' };
    case 'capture_session_not_found':
      return { kind: 'ended', reason: 'not-found' };
    case 'image_missing':
    case 'image_undecodable':
    case 'image_format_unsupported':
    case 'image_too_large':
    case 'image_too_small':
    case 'capture_duplicate_image':
      return { kind: 'retake', message };
    default:
      return { kind: 'notice', message };
  }
}

/** The side to photograph next, or null when every requested side is in. */
export function nextSide(
  session: Pick<CaptureSession, 'sides' | 'hasFront' | 'hasBack'>
): CaptureSide | null {
  for (const side of session.sides) {
    if (side === 'front' ? !session.hasFront : !session.hasBack) return side;
  }
  return null;
}

/** Whether the phone can hand the photos over now. The first requested side is required. */
export function canSend(session: Pick<CaptureSession, 'sides' | 'hasFront' | 'hasBack'>): boolean {
  const first = session.sides[0];
  return first === 'front' ? session.hasFront : session.hasBack;
}

export function countdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}
