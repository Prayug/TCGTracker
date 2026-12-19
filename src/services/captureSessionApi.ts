/**
 * Phone capture sessions.
 *
 * The desktop tab opens a session and holds a read token. The QR link carries a
 * separate upload token in its fragment, so the phone can add photos but never
 * read them back, and the token never appears in a server log. Either side can
 * end the session; the photos are deleted when it ends or expires.
 */
import axios from 'axios';
import { buildApiUrl } from '../config/env';

export type CapturePurpose = 'scan' | 'grade';
export type CaptureSide = 'front' | 'back';
export type CaptureSessionStatus = 'waiting' | 'partial' | 'ready' | 'consumed';

export interface CaptureSession {
  id: string;
  purpose: CapturePurpose;
  sides: CaptureSide[];
  game: 'pokemon' | 'onepiece' | null;
  status: CaptureSessionStatus;
  hasFront: boolean;
  hasBack: boolean;
  photos: Partial<Record<CaptureSide, { width: number; height: number; bytes: number }>>;
  claimed: boolean;
  createdAt: number;
  expiresAt: number;
  completedAt: number | null;
  serverTime: number;
}

export interface CreatedCaptureSession extends CaptureSession {
  readToken: string;
  uploadToken: string;
  /** `/capture/<id>#<uploadToken>`: append to an origin the phone can reach. */
  capturePath: string;
  ttlSeconds: number;
  limits: { maxBytes: number; maxPixels: number };
  /** LAN addresses of the API host; only disclosed to a browser on that same machine. */
  lanHosts: string[];
}

export interface CollectedCapture extends CaptureSession {
  frontImage: string | null;
  backImage: string | null;
}

export type CaptureErrorCode =
  | 'network'
  | 'capture_session_not_found'
  | 'capture_session_expired'
  | 'capture_session_cancelled'
  | 'capture_link_revoked'
  | 'capture_token_required'
  | 'capture_token_invalid'
  | 'capture_session_in_use'
  | 'capture_session_closed'
  | 'capture_side_not_expected'
  | 'capture_front_required'
  | 'capture_duplicate_image'
  | 'capture_nothing_to_swap'
  | 'capture_not_ready'
  | 'capture_storage_failed'
  | 'image_missing'
  | 'image_undecodable'
  | 'image_format_unsupported'
  | 'image_too_large'
  | 'image_too_small'
  | 'rate_limited'
  | 'unknown';

/** How a capture request failed, sorted into what the screen should do next. */
export class CaptureSessionError extends Error {
  readonly code: CaptureErrorCode;
  readonly status: number | null;

  constructor(code: CaptureErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = 'CaptureSessionError';
    this.code = code;
    this.status = status;
  }

  /** The session is over for good: a new code is the only way forward. */
  get ended(): boolean {
    return (
      this.code === 'capture_session_not_found' ||
      this.code === 'capture_session_expired' ||
      this.code === 'capture_session_cancelled' ||
      this.code === 'capture_link_revoked' ||
      this.code === 'capture_session_closed' ||
      this.code === 'capture_token_invalid' ||
      this.code === 'capture_token_required'
    );
  }

  /** Nothing reached the server, or it was busy: the same request can be sent again. */
  get retryable(): boolean {
    return this.code === 'network' || this.code === 'rate_limited' || (this.status ?? 0) >= 500;
  }

  /** The photo itself was refused: a different photo is needed. */
  get photoRefused(): boolean {
    return this.code.startsWith('image_') || this.code === 'capture_duplicate_image';
  }
}

const client = axios.create({ withCredentials: true, timeout: 60_000 });

function toCaptureError(error: unknown): CaptureSessionError {
  if (error instanceof CaptureSessionError) return error;
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  if (!response) {
    return new CaptureSessionError('network', 'The connection dropped. Nothing was lost.');
  }
  const status = response.status ?? null;
  const body = (response.data ?? {}) as { code?: unknown; error?: unknown };
  if (status === 429) {
    return new CaptureSessionError('rate_limited', 'Too many requests. Wait a moment.', status);
  }
  const code = typeof body.code === 'string' ? (body.code as CaptureErrorCode) : 'unknown';
  const message =
    typeof body.error === 'string' && body.error ? body.error : 'That did not work. Try again.';
  return new CaptureSessionError(code, message, status);
}

async function call<T>(run: () => Promise<{ data: { data: T } }>): Promise<T> {
  try {
    return (await run()).data.data;
  } catch (error) {
    throw toCaptureError(error);
  }
}

const token = (value: string) => ({ 'X-Capture-Token': value });
const path = (id: string, rest = '') =>
  buildApiUrl(`/api/capture-sessions/${encodeURIComponent(id)}${rest}`);

/** Desktop: open a session. `sides` defaults to front only for a scan, both for a grade. */
export function createCaptureSession(input: {
  purpose: CapturePurpose;
  sides?: CaptureSide[];
  game?: 'pokemon' | 'onepiece';
}): Promise<CreatedCaptureSession> {
  return call(() => client.post(buildApiUrl('/api/capture-sessions'), input));
}

/** Either side: how far along the session is. Never returns a photo. */
export function getCaptureSession(id: string, anyToken: string): Promise<CaptureSession> {
  return call(() => client.get(path(id), { headers: token(anyToken) }));
}

/** Desktop: take the photos. The server deletes them shortly after. */
export function collectCaptureSession(id: string, readToken: string): Promise<CollectedCapture> {
  return call(() => client.post(path(id, '/collect'), {}, { headers: token(readToken) }));
}

/** Desktop: kill the QR link and anything uploaded through it, and get a fresh link. */
export function revokeCaptureLink(
  id: string,
  readToken: string
): Promise<CaptureSession & { uploadToken: string; capturePath: string }> {
  return call(() => client.post(path(id, '/revoke-link'), {}, { headers: token(readToken) }));
}

/** Desktop: end the session and delete its photos now. */
export async function cancelCaptureSession(id: string, readToken: string): Promise<void> {
  try {
    await client.delete(path(id), { headers: token(readToken), timeout: 8_000 });
  } catch {
    // Already gone, or offline: the server deletes it at expiry either way.
  }
}

/** Phone: add or replace one side. Safe to repeat after a dropped connection. */
export function uploadCaptureImage(
  id: string,
  uploadToken: string,
  deviceId: string,
  side: CaptureSide,
  image: string
): Promise<CaptureSession> {
  return call(() =>
    client.post(
      path(id, '/image'),
      { side, image },
      { headers: { ...token(uploadToken), 'X-Capture-Device': deviceId } }
    )
  );
}

/** Either side: the front and back were taken the wrong way round. */
export function swapCaptureSides(id: string, anyToken: string): Promise<CaptureSession> {
  return call(() => client.post(path(id, '/swap'), {}, { headers: token(anyToken) }));
}

/** Phone: the photos are reviewed; hand them to the desktop. */
export function completeCaptureSession(id: string, uploadToken: string): Promise<CaptureSession> {
  return call(() => client.post(path(id, '/complete'), {}, { headers: token(uploadToken) }));
}

/**
 * A random id for this browser tab, so a second phone that opens the same link
 * is told the session is in use instead of overwriting the first one's photos.
 */
export function captureDeviceId(storage: Pick<Storage, 'getItem' | 'setItem'> | null): string {
  const KEY = 'tcg_capture_device';
  const existing = storage?.getItem(KEY);
  if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) return existing;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const id = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  try {
    storage?.setItem(KEY, id);
  } catch {
    // Private mode: the id lasts for this page load, which is enough.
  }
  return id;
}

/**
 * The link the phone opens. On a hosted site that is the site itself. On a
 * local machine `localhost` means the phone, so the computer's LAN address is
 * used when the API disclosed one; otherwise there is no usable link.
 */
export function buildCaptureUrl(
  capturePath: string,
  location: { protocol: string; hostname: string; port: string; origin: string },
  lanHosts: string[]
): { url: string; reachable: boolean } {
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);
  if (!loopback) return { url: `${location.origin}${capturePath}`, reachable: true };
  const host = lanHosts[0];
  if (!host) return { url: `${location.origin}${capturePath}`, reachable: false };
  const port = location.port ? `:${location.port}` : '';
  return { url: `${location.protocol}//${host}${port}${capturePath}`, reachable: true };
}

export function secondsLeft(session: Pick<CaptureSession, 'expiresAt' | 'serverTime'>): number {
  return Math.max(0, Math.round((session.expiresAt - session.serverTime) / 1000));
}
