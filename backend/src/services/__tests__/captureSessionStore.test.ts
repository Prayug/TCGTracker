import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  CaptureError,
  createCaptureSessionStore,
  isCaptureSessionId,
} from '../captureSessionStore';
import { JPEG_FRONT_B64 } from '../../test/fixtures/visionImages';

const FRONT = `data:image/jpeg;base64,${JPEG_FRONT_B64}`;
const DEVICE = 'device-0123456789abcdef';

describe('captureSessionStore', () => {
  const dirs: string[] = [];
  const tempDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-store-'));
    dirs.push(dir);
    return dir;
  };
  afterAll(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('draws the id and both tokens from the injected random source', () => {
    const sizes: number[] = [];
    let counter = 0;
    const store = createCaptureSessionStore({
      dir: tempDir(),
      now: () => 1_000,
      randomBytes: (size) => {
        sizes.push(size);
        counter += 1;
        return Buffer.alloc(size, counter);
      },
    });
    const session = store.create({ purpose: 'grade' });
    // read token, upload token, then the session id: 32 + 32 + 16 bytes of entropy.
    expect(sizes).toEqual([32, 32, 16]);
    expect(isCaptureSessionId(session.id)).toBe(true);
    expect(session.id).toBe('03'.repeat(16));
    expect(session.sides).toEqual(['front', 'back']);
    expect(session.expiresAt).toBe(1_000 + 10 * 60 * 1000);
  });

  it('makes room for a new session by ending the oldest, photos included', () => {
    let now = 0;
    const store = createCaptureSessionStore({ dir: tempDir(), now: () => now, maxSessions: 2 });
    const first = store.create({ purpose: 'scan' });
    store.upload(first.id, 'front', FRONT, DEVICE);
    now += 1;
    const second = store.create({ purpose: 'scan' });
    now += 1;
    const third = store.create({ purpose: 'scan' });

    expect(() => store.view(first.id)).toThrow(CaptureError);
    expect(store.view(second.id).status).toBe('waiting');
    expect(store.view(third.id).status).toBe('waiting');
    expect(store.storedFiles().some((file) => file.startsWith(first.id))).toBe(false);
  });

  it('reports false when cancelling something that is not there', () => {
    const store = createCaptureSessionStore({ dir: tempDir() });
    expect(store.cancel('0'.repeat(32))).toBe(false);
    expect(store.cancel('not-an-id')).toBe(false);
  });
});
