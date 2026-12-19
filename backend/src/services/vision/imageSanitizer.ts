/**
 * Inspect and clean an uploaded photo without decoding its pixels.
 *
 * The API holds collectors' photos for a few minutes (phone capture) or hands
 * them to the vision service (grading). Before either, this module
 *   - confirms the bytes are a complete JPEG, PNG or WebP,
 *   - reads the pixel dimensions from the container so oversized images are
 *     refused before anything tries to decode them,
 *   - removes every metadata block (EXIF, GPS, XMP, IPTC, comments, maker
 *     notes, trailing data). A JPEG keeps only its orientation, re-written as a
 *     26-byte EXIF block that holds nothing else, so the photo still displays
 *     the right way up.
 *
 * It is a container rewrite: the compressed image data is copied byte for byte,
 * so nothing here can smooth or alter what the camera recorded.
 */
import { createHash } from 'crypto';

export type ImageKind = 'jpeg' | 'png' | 'webp';

export type ImageRejectionCode =
  | 'image_missing'
  | 'image_undecodable'
  | 'image_format_unsupported'
  | 'image_too_large'
  | 'image_too_small';

export class ImageRejection extends Error {
  readonly code: ImageRejectionCode;
  readonly status: number;
  readonly detail: Record<string, unknown>;

  constructor(
    code: ImageRejectionCode,
    message: string,
    status: number,
    detail: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'ImageRejection';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export interface ImageLimits {
  /** Largest accepted file, in bytes, after base64 decoding. */
  maxBytes: number;
  /** Largest accepted width x height. */
  maxPixels: number;
  /** Smallest accepted short side, in pixels. Omit to accept any size. */
  minShortSide?: number;
}

export interface SanitizedImage {
  kind: ImageKind;
  mime: string;
  bytes: Buffer;
  /** Stored pixel width and height (before EXIF orientation is applied). */
  width: number;
  height: number;
  /** EXIF orientation 1-8. 1 when absent or not a JPEG. */
  orientation: number;
  /** What was taken out. */
  removed: { blocks: number; exif: boolean; gps: boolean; trailingBytes: number };
  sha256: string;
}

const MIME: Record<ImageKind, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const megabytes = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

/** Decode a `data:image/...;base64,` URL or bare base64 into bytes. */
export function decodeImagePayload(input: unknown, maxBytes: number): Buffer {
  if (typeof input !== 'string' || input.length === 0) {
    throw new ImageRejection('image_missing', 'No photo was sent.', 400);
  }
  let payload = input;
  if (input.startsWith('data:')) {
    const comma = input.indexOf(',');
    const header = comma > 0 ? input.slice(0, comma) : '';
    if (!/^data:image\/[a-z0-9.+-]+;base64$/i.test(header)) {
      throw new ImageRejection(
        'image_undecodable',
        'The photo was not sent as an image. Take it again.',
        400
      );
    }
    payload = input.slice(comma + 1);
  }
  // 4 base64 characters carry 3 bytes; refuse before allocating the buffer.
  const approxBytes = Math.floor((payload.length * 3) / 4);
  if (approxBytes > maxBytes) {
    throw new ImageRejection(
      'image_too_large',
      `Photo is ${megabytes(approxBytes)} MB. The limit is ${megabytes(maxBytes)} MB.`,
      413,
      { limit: 'bytes', maxBytes, actualBytes: approxBytes }
    );
  }
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(payload.slice(0, 64)) || payload.length < 16) {
    throw new ImageRejection('image_undecodable', 'The photo arrived damaged. Take it again.', 400);
  }
  return Buffer.from(payload, 'base64');
}

export function toDataUrl(image: Pick<SanitizedImage, 'mime' | 'bytes'>): string {
  return `data:${image.mime};base64,${image.bytes.toString('base64')}`;
}

function detectKind(buf: Buffer): ImageKind | { unsupported: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) {
    return 'png';
  }
  if (
    buf.length >= 12 &&
    buf.toString('latin1', 0, 4) === 'RIFF' &&
    buf.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12).trim();
    return { unsupported: /^(heic|heix|hevc|mif1|msf1|heim|heis)$/.test(brand) ? 'HEIC' : brand };
  }
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) {
    return { unsupported: 'GIF' };
  }
  if (buf.length >= 2 && buf.toString('latin1', 0, 2) === 'BM') return { unsupported: 'BMP' };
  return null;
}

const damaged = (): ImageRejection =>
  new ImageRejection(
    'image_undecodable',
    'The photo arrived incomplete. Check your connection and send it again.',
    400
  );

// ── JPEG ─────────────────────────────────────────────────────────────────────

interface ExifFacts {
  orientation: number;
  gps: boolean;
}

/** Read the orientation tag and whether a GPS block exists. Never throws. */
function readExif(segment: Buffer): ExifFacts {
  const facts: ExifFacts = { orientation: 1, gps: false };
  // segment = "Exif\0\0" + TIFF
  if (segment.length < 14 || segment.toString('latin1', 0, 4) !== 'Exif') return facts;
  const tiff = segment.subarray(6);
  const order = tiff.toString('latin1', 0, 2);
  const little = order === 'II';
  if (!little && order !== 'MM') return facts;
  const u16 = (o: number): number => (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number): number => (little ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  try {
    const ifd = u32(4);
    const count = u16(ifd);
    for (let i = 0; i < count && i < 512; i += 1) {
      const entry = ifd + 2 + i * 12;
      const tag = u16(entry);
      if (tag === 0x0112) {
        const value = u16(entry + 8);
        if (value >= 1 && value <= 8) facts.orientation = value;
      } else if (tag === 0x8825) {
        facts.gps = true;
      }
    }
  } catch {
    // A malformed EXIF block is discarded anyway.
  }
  return facts;
}

/** A complete EXIF block that records the orientation and nothing else. */
function orientationOnlyExif(orientation: number): Buffer {
  const out = Buffer.alloc(36);
  out.writeUInt16BE(0xffe1, 0);
  out.writeUInt16BE(34, 2); // length field counts itself
  out.write('Exif\0\0', 4, 'latin1');
  out.write('MM', 10, 'latin1');
  out.writeUInt16BE(42, 12);
  out.writeUInt32BE(8, 14); // IFD0 offset
  out.writeUInt16BE(1, 18); // one entry
  out.writeUInt16BE(0x0112, 20); // Orientation
  out.writeUInt16BE(3, 22); // SHORT
  out.writeUInt32BE(1, 24); // count
  out.writeUInt16BE(orientation, 28);
  out.writeUInt16BE(0, 30);
  out.writeUInt32BE(0, 32); // no next IFD
  return out;
}

const isStartOfFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function sanitizeJpeg(buf: Buffer): Omit<SanitizedImage, 'sha256' | 'mime' | 'kind'> {
  const kept: Buffer[] = [buf.subarray(0, 2)];
  let exifSlot = -1;
  let pos = 2;
  let width = 0;
  let height = 0;
  let orientation = 1;
  let blocks = 0;
  let exif = false;
  let gps = false;
  let sawScan = false;
  let end = -1;

  while (pos < buf.length) {
    if (buf[pos] !== 0xff) throw damaged();
    let marker = buf[pos + 1];
    // Fill bytes before a marker are legal.
    while (marker === 0xff && pos + 2 < buf.length) {
      pos += 1;
      marker = buf[pos + 1];
    }
    if (marker === undefined) throw damaged();

    if (marker === 0xd9) {
      kept.push(Buffer.from([0xff, 0xd9]));
      end = pos + 2;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      kept.push(buf.subarray(pos, pos + 2));
      pos += 2;
      continue;
    }
    if (pos + 4 > buf.length) throw damaged();
    const length = buf.readUInt16BE(pos + 2);
    if (length < 2 || pos + 2 + length > buf.length) throw damaged();
    const body = buf.subarray(pos + 4, pos + 2 + length);
    const whole = buf.subarray(pos, pos + 2 + length);
    pos += 2 + length;

    if (isStartOfFrame(marker)) {
      if (body.length < 5) throw damaged();
      height = body.readUInt16BE(1);
      width = body.readUInt16BE(3);
      kept.push(whole);
      continue;
    }

    if (marker === 0xda) {
      sawScan = true;
      kept.push(whole);
      // Entropy-coded data runs until the next real marker.
      const scanStart = pos;
      for (;;) {
        const ff = buf.indexOf(0xff, pos);
        if (ff < 0 || ff + 1 >= buf.length) throw damaged();
        const next = buf[ff + 1];
        if (next === 0x00 || next === 0xff || (next >= 0xd0 && next <= 0xd7)) {
          pos = ff + (next === 0xff ? 1 : 2);
          continue;
        }
        pos = ff;
        break;
      }
      kept.push(buf.subarray(scanStart, pos));
      continue;
    }

    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (marker === 0xe0) {
      kept.push(whole); // JFIF header
      if (exifSlot < 0) exifSlot = kept.length;
      continue;
    }
    if (marker === 0xe1) {
      blocks += 1;
      if (body.toString('latin1', 0, 4) === 'Exif') {
        exif = true;
        const facts = readExif(body);
        orientation = facts.orientation;
        gps = gps || facts.gps;
      }
      continue;
    }
    if (marker === 0xe2 && body.toString('latin1', 0, 11) === 'ICC_PROFILE') {
      kept.push(whole); // colour profile: needed to show the photo correctly
      continue;
    }
    if (marker === 0xee && body.toString('latin1', 0, 5) === 'Adobe') {
      kept.push(whole); // colour transform flag: needed to decode
      continue;
    }
    if (isApp || marker === 0xfe) {
      blocks += 1; // maker notes, XMP, IPTC, thumbnails, comments
      continue;
    }
    kept.push(whole); // quantisation and Huffman tables, restart interval
  }

  if (end < 0 || !sawScan || width === 0 || height === 0) throw damaged();

  if (orientation !== 1) {
    kept.splice(exifSlot < 0 ? 1 : exifSlot, 0, orientationOnlyExif(orientation));
  }

  return {
    bytes: Buffer.concat(kept),
    width,
    height,
    orientation,
    removed: { blocks, exif, gps, trailingBytes: buf.length - end },
  };
}

// ── PNG ──────────────────────────────────────────────────────────────────────

const PNG_KEEP = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'pHYs',
]);

function sanitizePng(buf: Buffer): Omit<SanitizedImage, 'sha256' | 'mime' | 'kind'> {
  const kept: Buffer[] = [buf.subarray(0, 8)];
  let pos = 8;
  let width = 0;
  let height = 0;
  let blocks = 0;
  let exif = false;
  let sawData = false;
  let end = -1;

  while (pos + 12 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const total = 12 + length;
    if (pos + total > buf.length) throw damaged();
    const chunk = buf.subarray(pos, pos + total);
    pos += total;

    if (type === 'IHDR') {
      if (length < 8) throw damaged();
      width = chunk.readUInt32BE(8);
      height = chunk.readUInt32BE(12);
    }
    if (type === 'IDAT') sawData = true;
    if (PNG_KEEP.has(type)) {
      kept.push(chunk);
    } else {
      blocks += 1;
      if (type === 'eXIf') exif = true;
    }
    if (type === 'IEND') {
      end = pos;
      break;
    }
  }

  if (end < 0 || !sawData || width === 0 || height === 0) throw damaged();
  return {
    bytes: Buffer.concat(kept),
    width,
    height,
    orientation: 1,
    // A PNG's EXIF chunk can hold GPS; it is removed whole, so report it as such.
    removed: { blocks, exif, gps: exif, trailingBytes: buf.length - end },
  };
}

// ── WebP ─────────────────────────────────────────────────────────────────────

function sanitizeWebp(buf: Buffer): Omit<SanitizedImage, 'sha256' | 'mime' | 'kind'> {
  const declared = buf.readUInt32LE(4) + 8;
  if (declared > buf.length) throw damaged();
  const kept: Buffer[] = [];
  let pos = 12;
  let width = 0;
  let height = 0;
  let blocks = 0;
  let exif = false;
  let sawImage = false;

  while (pos + 8 <= declared) {
    const type = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const padded = size + (size % 2);
    if (pos + 8 + size > declared) throw damaged();
    const body = buf.subarray(pos + 8, pos + 8 + size);
    let chunk = buf.subarray(pos, Math.min(pos + 8 + padded, declared));
    pos += 8 + padded;

    if (type === 'EXIF' || type === 'XMP ') {
      blocks += 1;
      if (type === 'EXIF') exif = true;
      continue;
    }
    if (type === 'ANIM' || type === 'ANMF') {
      throw new ImageRejection(
        'image_format_unsupported',
        'Animated images cannot be used. Send a still photo.',
        415,
        { format: 'animated WebP' }
      );
    }
    if (type === 'VP8X') {
      if (size < 10) throw damaged();
      chunk = Buffer.from(chunk);
      chunk[8] &= ~0x0c; // clear the EXIF and XMP flags
      width = 1 + chunk.readUIntLE(12, 3);
      height = 1 + chunk.readUIntLE(15, 3);
    } else if (type === 'VP8 ') {
      if (size < 10 || body[3] !== 0x9d || body[4] !== 0x01 || body[5] !== 0x2a) throw damaged();
      sawImage = true;
      if (!width) {
        width = body.readUInt16LE(6) & 0x3fff;
        height = body.readUInt16LE(8) & 0x3fff;
      }
    } else if (type === 'VP8L') {
      if (size < 5 || body[0] !== 0x2f) throw damaged();
      sawImage = true;
      if (!width) {
        const bits = body.readUInt32LE(1);
        width = 1 + (bits & 0x3fff);
        height = 1 + ((bits >>> 14) & 0x3fff);
      }
    }
    kept.push(chunk);
  }

  if (!sawImage || width === 0 || height === 0) throw damaged();
  const payload = Buffer.concat(kept);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(payload.length + 4, 4);
  header.write('WEBP', 8, 'latin1');
  return {
    bytes: Buffer.concat([header, payload]),
    width,
    height,
    orientation: 1,
    removed: { blocks, exif, gps: exif, trailingBytes: buf.length - declared },
  };
}

/**
 * Validate and clean one photo. Throws {@link ImageRejection} with a stable
 * code and a sentence the collector can act on.
 */
export function sanitizeImage(buf: Buffer, limits: ImageLimits): SanitizedImage {
  if (buf.length > limits.maxBytes) {
    throw new ImageRejection(
      'image_too_large',
      `Photo is ${megabytes(buf.length)} MB. The limit is ${megabytes(limits.maxBytes)} MB.`,
      413,
      { limit: 'bytes', maxBytes: limits.maxBytes, actualBytes: buf.length }
    );
  }
  const kind = detectKind(buf);
  if (kind === null) {
    throw new ImageRejection(
      'image_undecodable',
      'That file is not a photo this app can read. Send a JPEG, PNG or WebP.',
      400
    );
  }
  if (typeof kind === 'object') {
    throw new ImageRejection(
      'image_format_unsupported',
      `${kind.unsupported} photos cannot be read here. Take the photo with the in-page camera, or send a JPEG.`,
      415,
      { format: kind.unsupported }
    );
  }

  let parsed: Omit<SanitizedImage, 'sha256' | 'mime' | 'kind'>;
  try {
    parsed =
      kind === 'jpeg' ? sanitizeJpeg(buf) : kind === 'png' ? sanitizePng(buf) : sanitizeWebp(buf);
  } catch (error) {
    if (error instanceof ImageRejection) throw error;
    throw damaged(); // out-of-range reads on a truncated file
  }

  const pixels = parsed.width * parsed.height;
  if (pixels > limits.maxPixels) {
    throw new ImageRejection(
      'image_too_large',
      `Photo is ${parsed.width} x ${parsed.height} pixels. The limit is ${Math.floor(limits.maxPixels / 1_000_000)} megapixels.`,
      413,
      { limit: 'pixels', maxPixels: limits.maxPixels, actualPixels: pixels }
    );
  }
  const shortSide = Math.min(parsed.width, parsed.height);
  if (limits.minShortSide && shortSide < limits.minShortSide) {
    throw new ImageRejection(
      'image_too_small',
      `Photo is only ${parsed.width} x ${parsed.height} pixels, too small to read a card. Send the original photo, not a copy from a chat app.`,
      422,
      { minShortSide: limits.minShortSide, width: parsed.width, height: parsed.height }
    );
  }

  return {
    kind,
    mime: MIME[kind],
    ...parsed,
    sha256: createHash('sha256').update(parsed.bytes).digest('hex'),
  };
}
