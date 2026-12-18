import { afterEach, describe, expect, it, vi } from 'vitest';
import { compressImage, dataUrlToBlob } from '../imageCompress';

// The app's Content-Security-Policy has no data: in connect-src, so fetch(dataUrl)
// fails in a real browser. Phone captures arrive as data URLs and must still load.
describe('photos given as data URLs', () => {
  afterEach(() => vi.restoreAllMocks());

  it('decodes a base64 data URL to a blob with its type, without fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const blob = dataUrlToBlob('data:image/png;base64,iVBORw0KGgo=');
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(8);
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
    const bytes = new Uint8Array(buffer);
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects text that is not a photo data URL', () => {
    expect(() => dataUrlToBlob('data:text/plain,hello')).toThrow(/not a photo/);
    expect(() => dataUrlToBlob('data:image/png;base64')).toThrow(/not a photo/);
  });

  it('never fetches a data URL when compressing one', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('Refused to connect: Content Security Policy'));
    // jsdom cannot decode the image; what matters is that fetch is not the path.
    await compressImage('data:image/png;base64,iVBORw0KGgo=').catch(() => undefined);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
