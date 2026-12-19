import { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  CaptureError,
  CaptureRole,
  CaptureSessionStore,
  getCaptureSessionStore,
  isCaptureSessionId,
} from '../services/captureSessionStore';
import { ImageRejection } from '../services/vision/imageSanitizer';
import { getLanIpv4Addresses } from '../utils/lanAddresses';
import { logger } from '../utils/logger';

const createSchema = z.object({
  // `mode` is the name older pages send for the same thing.
  purpose: z.enum(['scan', 'grade']).optional(),
  mode: z.enum(['scan', 'grade']).optional(),
  sides: z
    .array(z.enum(['front', 'back']))
    .min(1)
    .max(2)
    .optional(),
  game: z.enum(['pokemon', 'onepiece']).optional(),
});

const uploadSchema = z.object({
  side: z.enum(['front', 'back']),
  image: z.string().min(1),
});

const DEVICE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

function sendError(res: Response, error: unknown): Response {
  if (error instanceof CaptureError || error instanceof ImageRejection) {
    return res.status(error.status).json({
      success: false,
      code: error.code,
      error: error.message,
      detail: error.detail,
    });
  }
  logger.error('Capture session request failed', { error: (error as Error)?.message });
  return res.status(500).json({
    success: false,
    code: 'internal_error',
    error: 'Something went wrong on the server. Try again.',
  });
}

function isLoopbackRequest(req: Request): boolean {
  const host = (req.hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * Routes for the phone-to-desktop photo hand-off. The token goes in the
 * `X-Capture-Token` header: the upload token from the QR link, or the read
 * token held by the desktop tab that opened the session.
 */
export function createCaptureSessionsRouter(
  getStore: () => CaptureSessionStore = getCaptureSessionStore
): Router {
  const router = Router();

  const guard =
    (allowed: CaptureRole[], handler: (req: Request, res: Response, role: CaptureRole) => void) =>
    (req: Request, res: Response) => {
      try {
        const { id } = req.params;
        if (!isCaptureSessionId(id)) {
          throw new CaptureError(
            'capture_session_not_found',
            'This capture link is not valid. Show a new code on your computer.',
            404
          );
        }
        const role = getStore().authorize(id, req.get('x-capture-token') || undefined);
        if (!allowed.includes(role)) {
          throw new CaptureError(
            'capture_token_invalid',
            role === 'upload'
              ? 'The phone link can send photos but cannot read them back.'
              : 'Photos are sent from the phone link, not from this page.',
            403
          );
        }
        // Tokens and photos must never be cached by anything in between.
        res.setHeader('Cache-Control', 'no-store');
        handler(req, res, role);
      } catch (error) {
        sendError(res, error);
      }
    };

  // LAN addresses help a phone reach a dev server on the same Wi-Fi. They are
  // only disclosed to a page that is itself being served from this machine.
  router.get('/network', (req, res) => {
    const lanHosts = isLoopbackRequest(req) ? getLanIpv4Addresses() : [];
    res.json({ success: true, data: { lanHosts, primaryHost: lanHosts[0] ?? null } });
  });

  router.post('/', (req, res) => {
    try {
      const parsed = createSchema.safeParse(req.body ?? {});
      const purpose = parsed.success ? (parsed.data.purpose ?? parsed.data.mode) : undefined;
      if (!parsed.success || !purpose) {
        return res.status(400).json({
          success: false,
          code: 'invalid_request',
          error: 'Say whether these photos are to scan or to grade a card.',
        });
      }
      const store = getStore();
      const session = store.create({ purpose, sides: parsed.data.sides, game: parsed.data.game });
      const lanHosts = isLoopbackRequest(req) ? getLanIpv4Addresses() : [];
      res.setHeader('Cache-Control', 'no-store');
      return res.status(201).json({
        success: true,
        data: {
          ...session,
          // The upload token rides in the fragment so it never reaches a server log.
          capturePath: `/capture/${session.id}#${session.uploadToken}`,
          ttlSeconds: Math.round(store.options.ttlMs / 1000),
          limits: store.options.limits,
          lanHosts,
          primaryLanHost: lanHosts[0] ?? null,
        },
      });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.get(
    '/:id',
    guard(['read', 'upload'], (req, res, role) => {
      res.json({ success: true, data: { ...getStore().view(req.params.id), role } });
    })
  );

  router.post(
    '/:id/image',
    guard(['upload'], (req, res) => {
      const parsed = uploadSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new CaptureError('image_missing', 'No photo was sent.', 400);
      }
      const device = req.get('x-capture-device') || '';
      if (!DEVICE_PATTERN.test(device)) {
        throw new CaptureError(
          'capture_token_required',
          'This capture page is out of date. Reload it and try again.',
          400
        );
      }
      const session = getStore().upload(req.params.id, parsed.data.side, parsed.data.image, device);
      res.json({ success: true, data: session });
    })
  );

  router.post(
    '/:id/swap',
    guard(['read', 'upload'], (req, res) => {
      res.json({ success: true, data: getStore().swapSides(req.params.id) });
    })
  );

  router.post(
    '/:id/complete',
    guard(['upload'], (req, res) => {
      res.json({ success: true, data: getStore().complete(req.params.id) });
    })
  );

  // Collecting is the only way a photo leaves the server, and only the tab that
  // opened the session can do it.
  router.post(
    '/:id/collect',
    guard(['read'], (req, res) => {
      res.json({ success: true, data: getStore().collect(req.params.id) });
    })
  );

  router.post(
    '/:id/revoke-link',
    guard(['read'], (req, res) => {
      const { uploadToken, session } = getStore().revokeUploadLink(req.params.id);
      res.json({
        success: true,
        data: { ...session, uploadToken, capturePath: `/capture/${session.id}#${uploadToken}` },
      });
    })
  );

  router.delete(
    '/:id',
    guard(['read'], (req, res) => {
      res.json({ success: true, data: { cancelled: getStore().cancel(req.params.id) } });
    })
  );

  return router;
}

export default createCaptureSessionsRouter();
