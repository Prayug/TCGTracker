import { decodeImagePayload, ImageRejection, sanitizeImage, toDataUrl } from '../imageSanitizer';
import {
  JPEG_EXIF_GPS_B64,
  JPEG_FRONT_B64,
  JPEG_PROGRESSIVE_B64,
  JPEG_SMALL_B64,
  PNG_TEXT_EXIF_B64,
  WEBP_EXIF_B64,
  WEBP_LOSSLESS_B64,
} from '../../../test/fixtures/visionImages';

const LIMITS = { maxBytes: 8 * 1024 * 1024, maxPixels: 24_000_000 };
const bytes = (b64: string): Buffer => Buffer.from(b64, 'base64');

function rejection(run: () => unknown): ImageRejection {
  try {
    run();
  } catch (error) {
    if (error instanceof ImageRejection) return error;
    throw error;
  }
  throw new Error('expected the image to be rejected');
}

describe('sanitizeImage', () => {
  it('removes EXIF, GPS, camera model, comments and trailing bytes from a JPEG', () => {
    const original = bytes(JPEG_EXIF_GPS_B64);
    expect(original.includes('Fixture Phone 1')).toBe(true);
    expect(original.includes('kitchen table')).toBe(true);

    const clean = sanitizeImage(original, LIMITS);

    expect(clean.kind).toBe('jpeg');
    expect([clean.width, clean.height]).toEqual([96, 64]);
    expect(clean.removed.exif).toBe(true);
    expect(clean.removed.gps).toBe(true);
    expect(clean.removed.trailingBytes).toBe('TRAILING-PRIVATE-DATA'.length);
    for (const secret of [
      'Fixture Phone 1',
      'Synthetic Camera',
      'kitchen table',
      'TRAILING-PRIVATE-DATA',
    ]) {
      expect(clean.bytes.includes(secret)).toBe(false);
    }
    expect(clean.bytes.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
  });

  it('keeps only the orientation so a sideways phone photo still displays upright', () => {
    const clean = sanitizeImage(bytes(JPEG_EXIF_GPS_B64), LIMITS);
    expect(clean.orientation).toBe(6);

    // Cleaning the cleaned file finds an EXIF block with the orientation and no GPS.
    const again = sanitizeImage(clean.bytes, LIMITS);
    expect(again.orientation).toBe(6);
    expect(again.removed.exif).toBe(true);
    expect(again.removed.gps).toBe(false);
    expect(again.bytes.equals(clean.bytes)).toBe(true);
    expect(again.sha256).toBe(clean.sha256);
  });

  it('copies the compressed image data unchanged', () => {
    const original = bytes(JPEG_FRONT_B64);
    const clean = sanitizeImage(original, LIMITS);
    // No metadata in this fixture beyond the JFIF header, so nothing changes at all.
    expect(clean.bytes.equals(original)).toBe(true);
    expect([clean.width, clean.height]).toEqual([640, 896]);
    expect(clean.orientation).toBe(1);
  });

  it('walks every scan of a progressive JPEG', () => {
    const clean = sanitizeImage(bytes(JPEG_PROGRESSIVE_B64), LIMITS);
    expect([clean.width, clean.height]).toEqual([96, 64]);
    expect(clean.orientation).toBe(3);
    expect(clean.bytes.includes('Fixture Phone 1')).toBe(false);
  });

  it('removes text and EXIF chunks from a PNG', () => {
    const original = bytes(PNG_TEXT_EXIF_B64);
    expect(original.includes('Example Street')).toBe(true);
    const clean = sanitizeImage(original, LIMITS);
    expect(clean.kind).toBe('png');
    expect([clean.width, clean.height]).toEqual([64, 48]);
    expect(clean.bytes.includes('Example Street')).toBe(false);
    expect(clean.bytes.includes('eXIf')).toBe(false);
    expect(clean.removed.blocks).toBeGreaterThanOrEqual(2);
  });

  it('removes the EXIF chunk from a WebP and clears its flag', () => {
    const original = bytes(WEBP_EXIF_B64);
    expect(original.includes('EXIF')).toBe(true);
    const clean = sanitizeImage(original, LIMITS);
    expect(clean.kind).toBe('webp');
    expect([clean.width, clean.height]).toEqual([64, 48]);
    expect(clean.bytes.includes('EXIF')).toBe(false);
    expect(clean.bytes.includes('Fixture Phone 1')).toBe(false);
    expect(clean.bytes.readUInt32LE(4)).toBe(clean.bytes.length - 8);
    const vp8x = clean.bytes.indexOf('VP8X');
    expect(clean.bytes[vp8x + 8] & 0x0c).toBe(0);
  });

  it('reads the size of a lossless WebP', () => {
    const clean = sanitizeImage(bytes(WEBP_LOSSLESS_B64), LIMITS);
    expect([clean.width, clean.height]).toEqual([64, 48]);
  });

  it('refuses a photo cut off in transit instead of storing half an image', () => {
    const original = bytes(JPEG_FRONT_B64);
    for (const cut of [original.length - 2, Math.floor(original.length / 2), 40]) {
      const error = rejection(() => sanitizeImage(original.subarray(0, cut), LIMITS));
      expect(error.code).toBe('image_undecodable');
      expect(error.status).toBe(400);
    }
    const png = bytes(PNG_TEXT_EXIF_B64);
    expect(rejection(() => sanitizeImage(png.subarray(0, png.length - 6), LIMITS)).code).toBe(
      'image_undecodable'
    );
  });

  it('refuses by decoded dimensions before anything decodes the pixels', () => {
    const error = rejection(() =>
      sanitizeImage(bytes(JPEG_FRONT_B64), { maxBytes: LIMITS.maxBytes, maxPixels: 500_000 })
    );
    expect(error.code).toBe('image_too_large');
    expect(error.status).toBe(413);
    expect(error.detail).toMatchObject({
      limit: 'pixels',
      maxPixels: 500_000,
      actualPixels: 573_440,
    });
  });

  it('refuses by byte size', () => {
    const error = rejection(() =>
      sanitizeImage(bytes(JPEG_FRONT_B64), { maxBytes: 4_000, maxPixels: LIMITS.maxPixels })
    );
    expect(error.code).toBe('image_too_large');
    expect(error.detail).toMatchObject({ limit: 'bytes', maxBytes: 4_000 });
  });

  it('refuses a thumbnail-sized copy when a minimum size is required', () => {
    const error = rejection(() =>
      sanitizeImage(bytes(JPEG_SMALL_B64), { ...LIMITS, minShortSide: 600 })
    );
    expect(error.code).toBe('image_too_small');
    expect(error.message).toContain('200 x 280');
  });

  it('names the format when it is a real image this API does not read', () => {
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypheic', 'latin1'),
      Buffer.alloc(32),
    ]);
    const error = rejection(() => sanitizeImage(heic, LIMITS));
    expect(error.code).toBe('image_format_unsupported');
    expect(error.status).toBe(415);
    expect(error.detail).toEqual({ format: 'HEIC' });
  });

  it('refuses bytes that are not an image', () => {
    expect(
      rejection(() => sanitizeImage(Buffer.from('<html>not a photo</html>'), LIMITS)).code
    ).toBe('image_undecodable');
  });
});

describe('decodeImagePayload', () => {
  it('accepts a data URL and bare base64', () => {
    const viaUrl = decodeImagePayload(`data:image/jpeg;base64,${JPEG_SMALL_B64}`, LIMITS.maxBytes);
    const bare = decodeImagePayload(JPEG_SMALL_B64, LIMITS.maxBytes);
    expect(viaUrl.equals(bare)).toBe(true);
    expect(toDataUrl(sanitizeImage(viaUrl, LIMITS)).startsWith('data:image/jpeg;base64,')).toBe(
      true
    );
  });

  it('refuses an oversized payload from its length, before decoding it', () => {
    const error = rejection(() =>
      decodeImagePayload(`data:image/jpeg;base64,${'A'.repeat(4000)}`, 1000)
    );
    expect(error.code).toBe('image_too_large');
  });

  it('refuses a missing image and a non-image data URL', () => {
    expect(rejection(() => decodeImagePayload('', 1000)).code).toBe('image_missing');
    expect(rejection(() => decodeImagePayload(undefined, 1000)).code).toBe('image_missing');
    expect(
      rejection(() => decodeImagePayload('data:text/html;base64,PGh0bWw+PC9odG1sPg==', 1000)).code
    ).toBe('image_undecodable');
  });
});
