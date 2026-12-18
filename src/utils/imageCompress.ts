/**
 * Downscale and re-encode a photo in the browser before it is sent.
 *
 * Drawing to a canvas also drops EXIF, GPS and other metadata on the way out
 * (the API strips it again on arrival). Phone photos carry their rotation in
 * EXIF, so decoding has to honour it or portrait shots arrive sideways.
 */

export interface CompressOptions {
  /** Longest side of the output, in pixels. */
  maxSide?: number;
  quality?: number;
}

export interface CompressedImage {
  dataUrl: string;
  width: number;
  height: number;
}

type Drawable = { source: CanvasImageSource; width: number; height: number; release: () => void };

async function decode(blob: Blob): Promise<Drawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // Fall through: some browsers reject the options bag or the format here.
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('This file could not be read as a photo.'));
      el.src = url;
    });
    // <img> applies EXIF orientation by default in current browsers.
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => undefined,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The output size for a source size, keeping the aspect ratio and never enlarging. */
export function fitWithin(
  width: number,
  height: number,
  maxSide: number
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * A photo data URL as a Blob. Decoded here rather than with fetch(), which the
 * app's Content-Security-Policy refuses for data: URLs (no data: in connect-src).
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:image/') || comma < 0) {
    throw new Error('This file is not a photo.');
  }
  const header = dataUrl.slice(5, comma);
  const mime = header.split(';')[0];
  const body = dataUrl.slice(comma + 1);
  if (!/;base64$/i.test(header)) return new Blob([decodeURIComponent(body)], { type: mime });
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export async function compressImage(
  input: Blob | string,
  options: CompressOptions = {}
): Promise<CompressedImage> {
  const maxSide = options.maxSide ?? 1600;
  const quality = options.quality ?? 0.85;

  let blob: Blob;
  if (typeof input === 'string') {
    blob = dataUrlToBlob(input);
  } else {
    blob = input;
  }

  const drawable = await decode(blob);
  try {
    if (!drawable.width || !drawable.height) {
      throw new Error('This file could not be read as a photo.');
    }
    const { width, height } = fitWithin(drawable.width, drawable.height, maxSide);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot prepare photos. Try another browser.');
    ctx.drawImage(drawable.source, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    // A real JPEG data URL is well above this; a blank canvas is not.
    if (dataUrl.length < 256) throw new Error('That photo came out empty. Retake it.');
    return { dataUrl, width, height };
  } finally {
    drawable.release();
  }
}

/** Downscale + re-encode a data URL so phone captures stay valid and under API limits. */
export async function compressImageDataUrl(
  dataUrl: string,
  options: CompressOptions = {}
): Promise<string> {
  return (await compressImage(dataUrl, options)).dataUrl;
}
