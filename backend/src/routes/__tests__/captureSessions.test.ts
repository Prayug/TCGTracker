import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { createCaptureSessionsRouter } from '../captureSessions';
import { CaptureSessionStore, createCaptureSessionStore } from '../../services/captureSessionStore';
import {
  JPEG_BACK_B64,
  JPEG_EXIF_GPS_B64,
  JPEG_FRONT_B64,
  JPEG_SMALL_B64,
} from '../../test/fixtures/visionImages';

const FRONT = `data:image/jpeg;base64,${JPEG_FRONT_B64}`;
const BACK = `data:image/jpeg;base64,${JPEG_BACK_B64}`;
const PHONE = 'phone-aaaaaaaaaaaaaaaa';
const OTHER_PHONE = 'phone-bbbbbbbbbbbbbbbb';
const MINUTE = 60_000;

interface Harness {
  app: express.Express;
  store: CaptureSessionStore;
  dir: string;
  advance: (ms: number) => void;
  photosOnDisk: () => string[];
}

function harness(
  overrides: Parameters<typeof createCaptureSessionStore>[0] | object = {}
): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-test-'));
  let now = Date.UTC(2026, 11, 18, 18, 0, 0);
  const store = createCaptureSessionStore({ dir, now: () => now, ...overrides });
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  app.use(
    '/api/capture-sessions',
    createCaptureSessionsRouter(() => store)
  );
  return {
    app,
    store,
    dir,
    advance: (ms) => {
      now += ms;
    },
    photosOnDisk: () => store.storedFiles().filter((file) => file.endsWith('.img')),
  };
}

async function open(h: Harness, body: object = { purpose: 'grade' }) {
  const res = await request(h.app).post('/api/capture-sessions').send(body);
  expect(res.status).toBe(201);
  return res.body.data as {
    id: string;
    readToken: string;
    uploadToken: string;
    capturePath: string;
    expiresAt: number;
  };
}

const send = (h: Harness, id: string, token: string, side: string, image: string, device = PHONE) =>
  request(h.app)
    .post(`/api/capture-sessions/${id}/image`)
    .set('X-Capture-Token', token)
    .set('X-Capture-Device', device)
    .send({ side, image });

const post = (h: Harness, id: string, action: string, token: string) =>
  request(h.app).post(`/api/capture-sessions/${id}/${action}`).set('X-Capture-Token', token);

const status = (h: Harness, id: string, token: string) =>
  request(h.app).get(`/api/capture-sessions/${id}`).set('X-Capture-Token', token);

describe('capture session routes', () => {
  const harnesses: Harness[] = [];
  const make = (overrides: object = {}): Harness => {
    const h = harness(overrides);
    harnesses.push(h);
    return h;
  };
  afterAll(() => {
    for (const h of harnesses) fs.rmSync(h.dir, { recursive: true, force: true });
  });

  describe('identifiers and permissions', () => {
    it('issues a 128-bit session id and two separate 256-bit tokens', async () => {
      const h = make();
      const a = await open(h);
      const b = await open(h);
      expect(a.id).toMatch(/^[0-9a-f]{32}$/);
      expect(Buffer.from(a.readToken, 'base64url')).toHaveLength(32);
      expect(Buffer.from(a.uploadToken, 'base64url')).toHaveLength(32);
      expect(
        new Set([a.id, b.id, a.readToken, a.uploadToken, b.readToken, b.uploadToken]).size
      ).toBe(6);
      // The phone link carries the upload token in the fragment, never the read token.
      expect(a.capturePath).toBe(`/capture/${a.id}#${a.uploadToken}`);
      expect(a.capturePath).not.toContain(a.readToken);
    });

    it('keeps only token hashes on disk', async () => {
      const h = make();
      const s = await open(h);
      const meta = fs.readFileSync(path.join(h.dir, `${s.id}.json`), 'utf8');
      expect(meta).not.toContain(s.readToken);
      expect(meta).not.toContain(s.uploadToken);
    });

    it('refuses every request without a token, and an unknown id', async () => {
      const h = make();
      const s = await open(h);
      const noToken = await request(h.app).get(`/api/capture-sessions/${s.id}`);
      expect(noToken.status).toBe(401);
      expect(noToken.body.code).toBe('capture_token_required');

      const wrongToken = await status(h, s.id, 'not-the-token');
      expect(wrongToken.status).toBe(403);

      const unknown = await status(h, 'f'.repeat(32), s.readToken);
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('capture_session_not_found');

      const malformed = await status(h, '../etc/passwd', s.readToken);
      expect(malformed.status).toBe(404);
    });

    it('lets the phone link upload but never read a photo back', async () => {
      const h = make();
      const s = await open(h, { purpose: 'scan' });
      expect((await send(h, s.id, s.uploadToken, 'front', FRONT)).status).toBe(200);

      const peek = await status(h, s.id, s.uploadToken);
      expect(peek.status).toBe(200);
      expect(JSON.stringify(peek.body)).not.toContain('base64');
      expect(peek.body.data.photos.front).toEqual({
        width: 640,
        height: 896,
        bytes: expect.any(Number),
      });

      const collectWithUpload = await post(h, s.id, 'collect', s.uploadToken);
      expect(collectWithUpload.status).toBe(403);
      expect(collectWithUpload.body.code).toBe('capture_token_invalid');

      const cancelWithUpload = await request(h.app)
        .delete(`/api/capture-sessions/${s.id}`)
        .set('X-Capture-Token', s.uploadToken);
      expect(cancelWithUpload.status).toBe(403);
    });

    it('does not let the desktop key upload', async () => {
      const h = make();
      const s = await open(h);
      const res = await send(h, s.id, s.readToken, 'front', FRONT);
      expect(res.status).toBe(403);
      expect(h.photosOnDisk()).toEqual([]);
    });
  });

  describe('a normal hand-off', () => {
    it('collects front and back, then deletes them after the grace period', async () => {
      const h = make();
      const s = await open(h);

      expect((await send(h, s.id, s.uploadToken, 'front', FRONT)).body.data.status).toBe('partial');
      const afterBack = await send(h, s.id, s.uploadToken, 'back', BACK);
      expect(afterBack.body.data).toMatchObject({
        status: 'partial',
        hasFront: true,
        hasBack: true,
      });

      const early = await post(h, s.id, 'collect', s.readToken);
      expect(early.status).toBe(409);
      expect(early.body.code).toBe('capture_not_ready');

      expect((await post(h, s.id, 'complete', s.uploadToken)).body.data.status).toBe('ready');

      const collected = await post(h, s.id, 'collect', s.readToken);
      expect(collected.status).toBe(200);
      expect(collected.body.data.frontImage).toBe(FRONT);
      expect(collected.body.data.backImage).toBe(BACK);
      expect(collected.headers['cache-control']).toBe('no-store');

      // A dropped response can be asked for again for one minute...
      h.advance(30_000);
      const again = await post(h, s.id, 'collect', s.readToken);
      expect(again.body.data.frontImage).toBe(FRONT);
      expect(h.photosOnDisk()).toHaveLength(2);

      // ...then the photos are gone for good.
      h.advance(31_000);
      h.store.sweep();
      expect(h.store.storedFiles()).toEqual([]);
      const late = await post(h, s.id, 'collect', s.readToken);
      expect(late.status).toBe(410);
      expect(late.body.code).toBe('capture_session_closed');
    });

    it('finishes a single-photo session as soon as the photo lands', async () => {
      const h = make();
      const s = await open(h, { purpose: 'scan' });
      const res = await send(h, s.id, s.uploadToken, 'front', FRONT);
      expect(res.body.data.status).toBe('ready');
      expect((await send(h, s.id, s.uploadToken, 'front', BACK)).body.code).toBe(
        'capture_session_closed'
      );
    });

    it('lets the phone send the front only when the back is skipped', async () => {
      const h = make();
      const s = await open(h);
      await send(h, s.id, s.uploadToken, 'front', FRONT);
      expect((await post(h, s.id, 'complete', s.uploadToken)).status).toBe(200);
      const collected = await post(h, s.id, 'collect', s.readToken);
      expect(collected.body.data.frontImage).toBe(FRONT);
      expect(collected.body.data.backImage).toBeNull();
    });

    it('supports a back-only retake without asking for the front again', async () => {
      const h = make();
      const s = await open(h, { purpose: 'grade', sides: ['back'] });
      const wrongSide = await send(h, s.id, s.uploadToken, 'front', FRONT);
      expect(wrongSide.status).toBe(400);
      expect(wrongSide.body.code).toBe('capture_side_not_expected');
      expect((await send(h, s.id, s.uploadToken, 'back', BACK)).body.data.status).toBe('ready');
      const collected = await post(h, s.id, 'collect', s.readToken);
      expect(collected.body.data).toMatchObject({ frontImage: null, backImage: BACK });
    });
  });

  describe('what is stored', () => {
    it('strips EXIF, GPS and camera details before the photo reaches disk', async () => {
      const h = make({ minShortSide: { scan: 32, grade: 32 } });
      const s = await open(h, { purpose: 'scan' });
      const res = await send(
        h,
        s.id,
        s.uploadToken,
        'front',
        `data:image/jpeg;base64,${JPEG_EXIF_GPS_B64}`
      );
      expect(res.status).toBe(200);

      const stored = fs.readFileSync(path.join(h.dir, `${s.id}.front.img`));
      for (const secret of ['Fixture Phone 1', 'Synthetic Camera', 'kitchen table', 'TRAILING']) {
        expect(stored.includes(secret)).toBe(false);
      }
      const collected = await post(h, s.id, 'collect', s.readToken);
      const returned = Buffer.from(collected.body.data.frontImage.split(',')[1], 'base64');
      expect(returned.includes('Fixture Phone 1')).toBe(false);
      expect(returned.equals(stored)).toBe(true);
    });

    it('caps bytes and decoded dimensions, and refuses a thumbnail-sized copy', async () => {
      const tooManyPixels = make({ limits: { maxBytes: 8_000_000, maxPixels: 500_000 } });
      const a = await open(tooManyPixels);
      const pixels = await send(tooManyPixels, a.id, a.uploadToken, 'front', FRONT);
      expect(pixels.status).toBe(413);
      expect(pixels.body).toMatchObject({ code: 'image_too_large', detail: { limit: 'pixels' } });

      const tooManyBytes = make({ limits: { maxBytes: 4_000, maxPixels: 24_000_000 } });
      const b = await open(tooManyBytes);
      const bytes = await send(tooManyBytes, b.id, b.uploadToken, 'front', FRONT);
      expect(bytes.status).toBe(413);
      expect(bytes.body.detail.limit).toBe('bytes');

      const h = make();
      const c = await open(h);
      const small = await send(
        h,
        c.id,
        c.uploadToken,
        'front',
        `data:image/jpeg;base64,${JPEG_SMALL_B64}`
      );
      expect(small.status).toBe(422);
      expect(small.body.code).toBe('image_too_small');
      expect(h.photosOnDisk()).toEqual([]);
    });

    it('accepts front and back at different sizes (one resized by the phone)', async () => {
      const h = make({ minShortSide: { scan: 32, grade: 32 } });
      const s = await open(h);
      await send(h, s.id, s.uploadToken, 'front', FRONT);
      const res = await send(
        h,
        s.id,
        s.uploadToken,
        'back',
        `data:image/jpeg;base64,${JPEG_SMALL_B64}`
      );
      expect(res.status).toBe(200);
      expect(res.body.data.photos).toMatchObject({
        front: { width: 640, height: 896 },
        back: { width: 200, height: 280 },
      });
    });
  });

  describe('things that go wrong', () => {
    it('refuses half a photo from an interrupted upload and accepts the resend', async () => {
      const h = make();
      const s = await open(h);
      const half = FRONT.slice(0, Math.floor(FRONT.length / 2));
      const broken = await send(h, s.id, s.uploadToken, 'front', half);
      expect(broken.status).toBe(400);
      expect(broken.body.code).toBe('image_undecodable');
      expect(h.photosOnDisk()).toEqual([]);

      expect((await send(h, s.id, s.uploadToken, 'front', FRONT)).status).toBe(200);
      // The retry of an upload whose response was lost changes nothing.
      const resend = await send(h, s.id, s.uploadToken, 'front', FRONT);
      expect(resend.status).toBe(200);
      expect(h.photosOnDisk()).toEqual([`${s.id}.front.img`]);
    });

    it('refuses the same photo sent as both sides', async () => {
      const h = make();
      const s = await open(h);
      await send(h, s.id, s.uploadToken, 'front', FRONT);
      const dup = await send(h, s.id, s.uploadToken, 'back', FRONT);
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('capture_duplicate_image');
      expect(dup.body.error).toContain('Flip the card over');
      expect(h.photosOnDisk()).toEqual([`${s.id}.front.img`]);
    });

    it('asks for the front before the back', async () => {
      const h = make();
      const s = await open(h);
      const res = await send(h, s.id, s.uploadToken, 'back', BACK);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('capture_front_required');
    });

    it('swaps front and back when they were shot in the wrong order', async () => {
      const h = make();
      const s = await open(h);
      const nothingYet = await post(h, s.id, 'swap', s.uploadToken);
      expect(nothingYet.body.code).toBe('capture_nothing_to_swap');

      await send(h, s.id, s.uploadToken, 'front', BACK);
      await send(h, s.id, s.uploadToken, 'back', FRONT);
      expect((await post(h, s.id, 'swap', s.uploadToken)).status).toBe(200);
      await post(h, s.id, 'complete', s.uploadToken);
      const collected = await post(h, s.id, 'collect', s.readToken);
      expect(collected.body.data.frontImage).toBe(FRONT);
      expect(collected.body.data.backImage).toBe(BACK);
    });

    it('turns away a second phone once the first has started sending', async () => {
      const h = make();
      const s = await open(h);
      // Opening the link on a second phone is harmless until someone uploads.
      expect((await status(h, s.id, s.uploadToken)).body.data.claimed).toBe(false);
      await send(h, s.id, s.uploadToken, 'front', FRONT, PHONE);

      const second = await send(h, s.id, s.uploadToken, 'back', BACK, OTHER_PHONE);
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('capture_session_in_use');
      expect((await send(h, s.id, s.uploadToken, 'back', BACK, PHONE)).status).toBe(200);
    });

    it('requires a device id on uploads', async () => {
      const h = make();
      const s = await open(h);
      const res = await request(h.app)
        .post(`/api/capture-sessions/${s.id}/image`)
        .set('X-Capture-Token', s.uploadToken)
        .send({ side: 'front', image: FRONT });
      expect(res.status).toBe(400);
    });
  });

  describe('revoking, cancelling and expiry', () => {
    it('revokes the QR link: the old link dies, its photos are deleted, a new link works', async () => {
      const h = make();
      const s = await open(h);
      await send(h, s.id, s.uploadToken, 'front', FRONT);
      expect(h.photosOnDisk()).toHaveLength(1);

      const phoneCannotRevoke = await post(h, s.id, 'revoke-link', s.uploadToken);
      expect(phoneCannotRevoke.status).toBe(403);

      const revoked = await post(h, s.id, 'revoke-link', s.readToken);
      expect(revoked.status).toBe(200);
      const fresh = revoked.body.data.uploadToken as string;
      expect(fresh).not.toBe(s.uploadToken);
      expect(revoked.body.data).toMatchObject({
        status: 'waiting',
        hasFront: false,
        claimed: false,
      });
      expect(h.photosOnDisk()).toEqual([]);

      const old = await send(h, s.id, s.uploadToken, 'front', FRONT);
      expect(old.status).toBe(403);
      expect(old.body.code).toBe('capture_link_revoked');
      // A different phone can take over through the new link.
      expect((await send(h, s.id, fresh, 'front', FRONT, OTHER_PHONE)).status).toBe(200);
    });

    it('deletes photos the moment the desktop cancels', async () => {
      const h = make();
      const s = await open(h);
      await send(h, s.id, s.uploadToken, 'front', FRONT);
      const cancelled = await request(h.app)
        .delete(`/api/capture-sessions/${s.id}`)
        .set('X-Capture-Token', s.readToken);
      expect(cancelled.body.data.cancelled).toBe(true);
      expect(h.store.storedFiles()).toEqual([]);

      const after = await send(h, s.id, s.uploadToken, 'back', BACK);
      expect(after.status).toBe(410);
      expect(after.body.code).toBe('capture_session_cancelled');
    });

    it('expires after ten minutes and deletes an abandoned front photo', async () => {
      const h = make();
      const s = await open(h);
      expect(s.expiresAt - Date.UTC(2026, 11, 18, 18, 0, 0)).toBe(10 * MINUTE);
      await send(h, s.id, s.uploadToken, 'front', FRONT);

      h.advance(10 * MINUTE - 1);
      expect((await status(h, s.id, s.uploadToken)).status).toBe(200);
      expect(h.photosOnDisk()).toHaveLength(1);

      h.advance(1);
      // No request needed: the periodic sweep alone removes abandoned photos.
      expect(h.store.sweep()).toBe(1);
      expect(h.store.storedFiles()).toEqual([]);

      const phone = await send(h, s.id, s.uploadToken, 'back', BACK);
      expect(phone.status).toBe(410);
      expect(phone.body.code).toBe('capture_session_expired');
      const desktop = await post(h, s.id, 'collect', s.readToken);
      expect(desktop.status).toBe(410);

      // The reason is remembered for an hour, then the id is simply unknown.
      h.advance(61 * MINUTE);
      expect((await status(h, s.id, s.uploadToken)).body.code).toBe('capture_session_not_found');
    });

    it('survives an API restart without losing an in-progress session, and clears orphans', async () => {
      const h = make();
      const s = await open(h);
      await send(h, s.id, s.uploadToken, 'front', FRONT);
      fs.writeFileSync(path.join(h.dir, `${'a'.repeat(32)}.front.img`), 'orphan');

      const restarted = createCaptureSessionStore({
        dir: h.dir,
        now: () => Date.UTC(2026, 11, 18, 18, 1, 0),
      });
      expect(restarted.view(s.id)).toMatchObject({ status: 'partial', hasFront: true });
      expect(restarted.authorize(s.id, s.readToken)).toBe('read');
      expect(restarted.storedFiles()).toEqual([`${s.id}.front.img`, `${s.id}.json`]);

      const muchLater = createCaptureSessionStore({
        dir: h.dir,
        now: () => Date.UTC(2026, 11, 18, 19, 0, 0),
      });
      expect(muchLater.storedFiles()).toEqual([]);
    });
  });

  describe('network hints', () => {
    it('does not disclose LAN addresses to a page served from another host', async () => {
      const h = make();
      const res = await request(h.app)
        .get('/api/capture-sessions/network')
        .set('Host', 'tcg.example.com');
      expect(res.body.data).toEqual({ lanHosts: [], primaryHost: null });
      const created = await request(h.app)
        .post('/api/capture-sessions')
        .set('Host', 'tcg.example.com')
        .send({ purpose: 'scan' });
      expect(created.body.data.lanHosts).toEqual([]);
    });
  });
});
