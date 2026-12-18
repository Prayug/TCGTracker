import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  CaptureError,
  captureStorageStatus,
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

  it('without a usable photo folder it still answers, reports it and refuses to pair', () => {
    // A file where the folder should be: no folder can be made, even as root.
    const blocker = path.join(tempDir(), 'not-a-folder');
    fs.writeFileSync(blocker, '');
    const store = createCaptureSessionStore({
      dir: path.join(blocker, 'photos'),
      now: () => 1_000,
    });
    expect(captureStorageStatus(store)).toEqual({
      ready: false,
      reason: 'The server cannot store temporary photos right now.',
    });
    let thrown: unknown;
    try {
      store.create({ purpose: 'grade' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CaptureError);
    expect(thrown).toMatchObject({ code: 'capture_storage_failed', status: 503, detail: {} });
    // Nothing that names a server path reaches the phone.
    expect(
      JSON.stringify({ ...(thrown as CaptureError), message: (thrown as Error).message })
    ).not.toContain(blocker);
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
