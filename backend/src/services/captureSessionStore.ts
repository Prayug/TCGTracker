/**
 * Phone-to-desktop photo hand-off.
 *
 * A desktop page opens a session and shows a QR code; the phone photographs the
 * card and uploads; the desktop collects the photos. A session is a short-lived
 * mailbox with two separate keys:
 *
 *   - the upload token travels in the QR link. It can add photos and see how
 *     far the session has got. It can never read a photo back.
 *   - the read token stays in the desktop tab that opened the session. It can
 *     collect the photos, revoke the QR link, or cancel.
 *
 * Photos are cleaned of metadata before they touch disk, capped by bytes and by
 * pixel dimensions, and deleted when the desktop has collected them, when the
 * session is cancelled or revoked, and when it expires unfinished.
 *
 * Time and randomness are injected so every rule here is testable.
 */
import { createHash, randomBytes as cryptoRandomBytes, timingSafeEqual } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  decodeImagePayload,
  ImageLimits,
  ImageRejection,
  sanitizeImage,
  toDataUrl,
} from './vision/imageSanitizer';

export type CapturePurpose = 'scan' | 'grade';
export type CaptureSide = 'front' | 'back';
export type CaptureGame = 'pokemon' | 'onepiece';
export type CaptureSessionStatus = 'waiting' | 'partial' | 'ready' | 'consumed';
export type CaptureRole = 'read' | 'upload';

export type CaptureErrorCode =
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
  | ImageRejection['code'];

export class CaptureError extends Error {
  readonly code: CaptureErrorCode;
  readonly status: number;
  readonly detail: Record<string, unknown>;

  constructor(
    code: CaptureErrorCode,
    message: string,
    status: number,
    detail: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'CaptureError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

interface StoredImage {
  file: string;
  mime: string;
  sha256: string;
  width: number;
  height: number;
  bytes: number;
  uploadedAt: number;
}

interface SessionRecord {
  id: string;
  purpose: CapturePurpose;
  sides: CaptureSide[];
  game: CaptureGame | null;
  readTokenHash: string;
  uploadTokenHash: string;
  /** Device that has uploaded to this session; other devices are turned away. */
  deviceId: string | null;
  images: Partial<Record<CaptureSide, StoredImage>>;
  createdAt: number;
  expiresAt: number;
  completedAt: number | null;
  consumedAt: number | null;
}

type TombstoneReason = 'expired' | 'cancelled' | 'collected';

export interface CaptureSessionView {
  id: string;
  purpose: CapturePurpose;
  sides: CaptureSide[];
  game: CaptureGame | null;
  status: CaptureSessionStatus;
  hasFront: boolean;
  hasBack: boolean;
  /** Size of each stored photo. Never the photo itself. */
  photos: Partial<Record<CaptureSide, { width: number; height: number; bytes: number }>>;
  /** True once a phone has uploaded; a second phone can no longer join. */
  claimed: boolean;
  createdAt: number;
  expiresAt: number;
  completedAt: number | null;
  serverTime: number;
}

export interface CreatedCaptureSession extends CaptureSessionView {
  readToken: string;
  uploadToken: string;
}

export interface CollectedCapture extends CaptureSessionView {
  frontImage: string | null;
  backImage: string | null;
}

export interface CaptureStoreOptions {
  dir: string;
  now: () => number;
  randomBytes: (size: number) => Buffer;
  /** How long a session accepts photos. */
  ttlMs: number;
  /** After collection, how long a repeated collect still returns the photos. */
  collectGraceMs: number;
  /** How long an ended session is remembered so the phone can say why it ended. */
  tombstoneMs: number;
  maxSessions: number;
  limits: ImageLimits;
  /** Smallest accepted short side per purpose. */
  minShortSide: Record<CapturePurpose, number>;
}

export const CAPTURE_DEFAULTS: Omit<CaptureStoreOptions, 'dir' | 'now' | 'randomBytes'> = {
  ttlMs: 10 * 60 * 1000,
  collectGraceMs: 60 * 1000,
  tombstoneMs: 60 * 60 * 1000,
  maxSessions: 200,
  limits: { maxBytes: 8 * 1024 * 1024, maxPixels: 24_000_000 },
  minShortSide: { scan: 320, grade: 600 },
};

const SIDES: CaptureSide[] = ['front', 'back'];
const ID_PATTERN = /^[0-9a-f]{32}$/;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isCaptureSessionId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export interface CaptureSessionStore {
  create(input: {
    purpose: CapturePurpose;
    sides?: CaptureSide[];
    game?: CaptureGame | null;
  }): CreatedCaptureSession;
  /** Which key this token is for the session. Throws when it is neither. */
  authorize(id: string, token: string | undefined): CaptureRole;
  view(id: string): CaptureSessionView;
  upload(id: string, side: CaptureSide, image: unknown, deviceId: string): CaptureSessionView;
  swapSides(id: string): CaptureSessionView;
  complete(id: string): CaptureSessionView;
  collect(id: string): CollectedCapture;
  /** Kill the QR link and anything uploaded through it; returns a fresh link. */
  revokeUploadLink(id: string): { uploadToken: string; session: CaptureSessionView };
  cancel(id: string): boolean;
  /** Delete everything that has expired. Returns how many sessions ended. */
  sweep(): number;
  /** Files currently held, for readiness checks and tests. */
  storedFiles(): string[];
  readonly options: CaptureStoreOptions;
}

export function createCaptureSessionStore(
  overrides: Partial<CaptureStoreOptions> & { dir: string }
): CaptureSessionStore {
  const options: CaptureStoreOptions = {
    ...CAPTURE_DEFAULTS,
    now: Date.now,
    randomBytes: cryptoRandomBytes,
    ...overrides,
  };
  const sessions = new Map<string, SessionRecord>();
  const tombstones = new Map<string, { reason: TombstoneReason; until: number }>();

  const metaPath = (id: string): string => path.join(options.dir, `${id}.json`);
  const imagePath = (id: string, side: CaptureSide): string =>
    path.join(options.dir, `${id}.${side}.img`);

  function ensureDir(): void {
    fs.mkdirSync(options.dir, { recursive: true, mode: 0o700 });
  }

  function removeFile(file: string): void {
    try {
      fs.unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  function deleteImages(id: string): void {
    for (const side of SIDES) removeFile(imagePath(id, side));
  }

  function persist(session: SessionRecord): void {
    // Token hashes only: the tokens themselves exist in the two browsers.
    fs.writeFileSync(metaPath(session.id), JSON.stringify(session), { mode: 0o600 });
  }

  function end(id: string, reason: TombstoneReason): void {
    sessions.delete(id);
    deleteImages(id);
    removeFile(metaPath(id));
    tombstones.set(id, { reason, until: options.now() + options.tombstoneMs });
  }

  function statusOf(session: SessionRecord): CaptureSessionStatus {
    if (session.consumedAt != null) return 'consumed';
    if (session.completedAt != null) return 'ready';
    return SIDES.some((side) => session.images[side]) ? 'partial' : 'waiting';
  }

  function toView(session: SessionRecord): CaptureSessionView {
    const photos: CaptureSessionView['photos'] = {};
    for (const side of SIDES) {
      const image = session.images[side];
      if (image) photos[side] = { width: image.width, height: image.height, bytes: image.bytes };
    }
    return {
      id: session.id,
      purpose: session.purpose,
      sides: session.sides,
      game: session.game,
      status: statusOf(session),
      hasFront: Boolean(session.images.front),
      hasBack: Boolean(session.images.back),
      photos,
      claimed: session.deviceId != null,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      completedAt: session.completedAt,
      serverTime: options.now(),
    };
  }

  function sweep(): number {
    const now = options.now();
    let ended = 0;
    for (const session of [...sessions.values()]) {
      if (session.consumedAt != null) {
        if (now - session.consumedAt >= options.collectGraceMs) {
          end(session.id, 'collected');
          ended += 1;
        }
      } else if (now >= session.expiresAt) {
        end(session.id, 'expired');
        ended += 1;
      }
    }
    for (const [id, stone] of tombstones) {
      if (now >= stone.until) tombstones.delete(id);
    }
    return ended;
  }

  function recover(): void {
    ensureDir();
    const now = options.now();
    const known = new Set<string>();
    for (const file of fs.readdirSync(options.dir)) {
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0, -5);
      try {
        const record = JSON.parse(fs.readFileSync(metaPath(id), 'utf8')) as SessionRecord;
        const live =
          isCaptureSessionId(record?.id) &&
          record.id === id &&
          typeof record.readTokenHash === 'string' &&
          typeof record.uploadTokenHash === 'string' &&
          record.expiresAt > now &&
          record.consumedAt == null;
        if (!live) throw new Error('stale');
        for (const side of SIDES) {
          if (record.images?.[side] && !fs.existsSync(imagePath(id, side))) {
            delete record.images[side];
          }
        }
        sessions.set(id, record);
        known.add(id);
      } catch {
        removeFile(metaPath(id));
      }
    }
    // Photos whose session is gone (crash, expiry while the process was down).
    for (const file of fs.readdirSync(options.dir)) {
      if (!file.endsWith('.img')) continue;
      if (!known.has(file.split('.')[0])) removeFile(path.join(options.dir, file));
    }
  }

  function find(id: string): SessionRecord {
    sweep();
    const session = isCaptureSessionId(id) ? sessions.get(id) : undefined;
    if (session) return session;
    const stone = isCaptureSessionId(id) ? tombstones.get(id) : undefined;
    if (stone?.reason === 'expired') {
      throw new CaptureError(
        'capture_session_expired',
        'This capture link expired. Show a new code on your computer.',
        410
      );
    }
    if (stone?.reason === 'cancelled') {
      throw new CaptureError(
        'capture_session_cancelled',
        'This capture was cancelled on the computer. Show a new code to start again.',
        410
      );
    }
    if (stone?.reason === 'collected') {
      throw new CaptureError(
        'capture_session_closed',
        'These photos were already collected. Show a new code to send more.',
        410
      );
    }
    throw new CaptureError(
      'capture_session_not_found',
      'This capture link is not valid. Show a new code on your computer.',
      404
    );
  }

  function newToken(): string {
    return options.randomBytes(32).toString('base64url');
  }

  function create(input: {
    purpose: CapturePurpose;
    sides?: CaptureSide[];
    game?: CaptureGame | null;
  }): CreatedCaptureSession {
    sweep();
    try {
      ensureDir();
    } catch {
      throw new CaptureError(
        'capture_storage_failed',
        'The server cannot store temporary photos right now.',
        503
      );
    }
    if (sessions.size >= options.maxSessions) {
      // Oldest unfinished sessions make room; their photos go with them.
      const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt);
      for (const session of oldest.slice(0, sessions.size - options.maxSessions + 1)) {
        end(session.id, 'expired');
      }
    }
    const wanted = input.sides?.length
      ? SIDES.filter((side) => input.sides!.includes(side))
      : input.purpose === 'grade'
        ? SIDES
        : (['front'] as CaptureSide[]);
    const readToken = newToken();
    const uploadToken = newToken();
    const now = options.now();
    const session: SessionRecord = {
      id: options.randomBytes(16).toString('hex'),
      purpose: input.purpose,
      sides: wanted,
      game: input.game ?? null,
      readTokenHash: sha256(readToken),
      uploadTokenHash: sha256(uploadToken),
      deviceId: null,
      images: {},
      createdAt: now,
      expiresAt: now + options.ttlMs,
      completedAt: null,
      consumedAt: null,
    };
    sessions.set(session.id, session);
    persist(session);
    return { ...toView(session), readToken, uploadToken };
  }

  function authorize(id: string, token: string | undefined): CaptureRole {
    const session = find(id);
    if (!token) {
      throw new CaptureError(
        'capture_token_required',
        'This capture link is incomplete. Scan the code again.',
        401
      );
    }
    const hash = sha256(token);
    if (sameHash(hash, session.readTokenHash)) return 'read';
    if (sameHash(hash, session.uploadTokenHash)) return 'upload';
    throw new CaptureError(
      'capture_link_revoked',
      'This capture link no longer works. Scan the code now showing on your computer.',
      403
    );
  }

  function openForUpload(id: string): SessionRecord {
    const session = find(id);
    if (session.consumedAt != null || session.completedAt != null) {
      throw new CaptureError(
        'capture_session_closed',
        'These photos were already sent. Show a new code to send more.',
        409
      );
    }
    return session;
  }

  function upload(
    id: string,
    side: CaptureSide,
    image: unknown,
    deviceId: string
  ): CaptureSessionView {
    const session = openForUpload(id);
    if (!session.sides.includes(side)) {
      throw new CaptureError(
        'capture_side_not_expected',
        `This capture only needs the ${session.sides.join(' and ')} of the card.`,
        400,
        { sides: session.sides }
      );
    }
    if (session.deviceId && session.deviceId !== deviceId) {
      throw new CaptureError(
        'capture_session_in_use',
        'Another phone is already sending photos for this code. Keep using that phone, or show a new code on your computer.',
        409
      );
    }
    if (side === 'back' && session.sides.includes('front') && !session.images.front) {
      throw new CaptureError(
        'capture_front_required',
        'Photograph the front of the card first.',
        409
      );
    }

    const limits: ImageLimits = {
      ...options.limits,
      minShortSide: options.minShortSide[session.purpose],
    };
    const clean = sanitizeImage(decodeImagePayload(image, limits.maxBytes), limits);

    const existing = session.images[side];
    if (existing?.sha256 === clean.sha256) {
      // The same photo again: a retry after a dropped connection. Nothing to do.
      return toView(session);
    }
    const other = session.images[side === 'front' ? 'back' : 'front'];
    if (other?.sha256 === clean.sha256) {
      throw new CaptureError(
        'capture_duplicate_image',
        side === 'back'
          ? 'That is the same photo as the front. Flip the card over and photograph the back.'
          : 'That is the same photo as the back. Turn the card face up and photograph the front.',
        409,
        { side }
      );
    }

    try {
      ensureDir();
      const file = imagePath(id, side);
      const temp = `${file}.${options.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(temp, clean.bytes, { mode: 0o600 });
      fs.renameSync(temp, file); // a reader never sees a half-written photo
      session.images[side] = {
        file,
        mime: clean.mime,
        sha256: clean.sha256,
        width: clean.width,
        height: clean.height,
        bytes: clean.bytes.length,
        uploadedAt: options.now(),
      };
      session.deviceId = deviceId;
      // One photo wanted: it is done the moment it lands. With two, the phone
      // reviews the pair (and can swap them) before sending.
      if (session.sides.length === 1) session.completedAt = options.now();
      persist(session);
    } catch {
      // The file system message names server paths, so it stays out of the answer.
      throw new CaptureError(
        'capture_storage_failed',
        'The photo could not be saved. Send it again.',
        503
      );
    }
    return toView(session);
  }

  function swapSides(id: string): CaptureSessionView {
    const session = find(id);
    if (session.consumedAt != null) {
      throw new CaptureError('capture_session_closed', 'These photos were already collected.', 409);
    }
    const { front, back } = session.images;
    if (!front || !back) {
      throw new CaptureError(
        'capture_nothing_to_swap',
        'Both sides are needed before they can be swapped.',
        409
      );
    }
    const holding = `${imagePath(id, 'front')}.swap`;
    fs.renameSync(imagePath(id, 'front'), holding);
    fs.renameSync(imagePath(id, 'back'), imagePath(id, 'front'));
    fs.renameSync(holding, imagePath(id, 'back'));
    session.images.front = { ...back, file: imagePath(id, 'front') };
    session.images.back = { ...front, file: imagePath(id, 'back') };
    persist(session);
    return toView(session);
  }

  function complete(id: string): CaptureSessionView {
    const session = find(id);
    if (session.consumedAt != null) {
      throw new CaptureError('capture_session_closed', 'These photos were already collected.', 409);
    }
    const first = session.sides[0];
    if (!session.images[first]) {
      throw new CaptureError(
        first === 'front' ? 'capture_front_required' : 'capture_not_ready',
        `Photograph the ${first} of the card before finishing.`,
        409
      );
    }
    if (session.completedAt == null) {
      session.completedAt = options.now();
      persist(session);
    }
    return toView(session);
  }

  function collect(id: string): CollectedCapture {
    const session = find(id);
    if (session.completedAt == null) {
      throw new CaptureError(
        'capture_not_ready',
        'The phone has not finished sending photos yet.',
        409
      );
    }
    const read = (side: CaptureSide): string | null => {
      const image = session.images[side];
      if (!image) return null;
      return toDataUrl({ mime: image.mime, bytes: fs.readFileSync(image.file) });
    };
    const collected: CollectedCapture = {
      ...toView(session),
      frontImage: read('front'),
      backImage: read('back'),
    };
    if (session.consumedAt == null) {
      // Kept for a short grace period so a dropped response can be asked for
      // again, then deleted by sweep().
      session.consumedAt = options.now();
      persist(session);
    }
    return { ...collected, status: 'consumed' };
  }

  function revokeUploadLink(id: string): { uploadToken: string; session: CaptureSessionView } {
    const session = find(id);
    if (session.consumedAt != null) {
      throw new CaptureError('capture_session_closed', 'These photos were already collected.', 409);
    }
    const uploadToken = newToken();
    session.uploadTokenHash = sha256(uploadToken);
    session.deviceId = null;
    session.completedAt = null;
    session.images = {};
    deleteImages(id);
    persist(session);
    return { uploadToken, session: toView(session) };
  }

  function cancel(id: string): boolean {
    sweep();
    if (!isCaptureSessionId(id) || !sessions.has(id)) return false;
    end(id, 'cancelled');
    return true;
  }

  function storedFiles(): string[] {
    try {
      return fs.readdirSync(options.dir).sort();
    } catch {
      return [];
    }
  }

  try {
    recover();
  } catch {
    // No usable photo folder: the store still answers, readiness reports the phone
    // link as unavailable (captureStorageStatus) and create() tries the folder again.
  }

  return {
    create,
    authorize,
    view: (id) => toView(find(id)),
    upload,
    swapSides,
    complete,
    collect,
    revokeUploadLink,
    cancel,
    sweep,
    storedFiles,
    options,
  };
}

/** Where the running API keeps phone photos while a hand-off is in progress. */
export function defaultCaptureDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CAPTURE_SESSION_DIR) return path.resolve(env.CAPTURE_SESSION_DIR);
  if (env.TCG_ISOLATED_STORAGE) return path.join(env.TCG_ISOLATED_STORAGE, 'capture-sessions');
  return path.join(os.tmpdir(), 'tcgtracker-capture-sessions');
}

let shared: CaptureSessionStore | null = null;
let sweeper: NodeJS.Timeout | null = null;

/** The process-wide store, with a timer so abandoned photos go without traffic. */
export function getCaptureSessionStore(): CaptureSessionStore {
  if (!shared) {
    shared = createCaptureSessionStore({ dir: defaultCaptureDir() });
    sweeper = setInterval(() => {
      try {
        shared?.sweep();
      } catch {
        // The next request sweeps again; a failed timer tick must not crash the API.
      }
    }, 30_000);
    sweeper.unref();
  }
  return shared;
}

/** Whether the store can hold photos right now. */
export function captureStorageStatus(store: CaptureSessionStore): {
  ready: boolean;
  reason: string | null;
} {
  try {
    fs.mkdirSync(store.options.dir, { recursive: true, mode: 0o700 });
    fs.accessSync(store.options.dir, fs.constants.W_OK | fs.constants.R_OK);
    return { ready: true, reason: null };
  } catch {
    return { ready: false, reason: 'The server cannot store temporary photos right now.' };
  }
}
