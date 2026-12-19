import { Router, Response } from 'express';
import { z } from 'zod';
import { AlertInputError, AlertService } from '../services/alertService';
import { authenticate, AuthRequest } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { isIsolatedEnv } from '../isolated/isolation';
import { logger } from '../utils/logger';

const cents = z.number().int().nonnegative();
const ppm = z.number().int().nonnegative();

const createAlertSchema = z.object({
  body: z.object({
    cardId: z.string().min(1).max(200),
    cardName: z.string().min(1).max(300),
    game: z.enum(['pokemon', 'onepiece']).optional(),
    finish: z.string().max(80).nullable().optional(),
    kind: z
      .enum(['above', 'below', 'percent_change', 'landed_ask', 'psa_premium', 'saved_search'])
      .optional(),
    // Legacy clients: a dollar target with a condition and an alert type.
    targetPrice: z.number().nonnegative().optional(),
    condition: z.enum(['above', 'below']).optional(),
    alertType: z
      .enum([
        'price_threshold',
        'percent_change',
        'volume_drop',
        'category_change',
        'graded_premium',
        'landed_ask',
        'saved_search',
      ])
      .optional(),
    thresholdPct: z.number().optional(),
    thresholdCents: cents.optional(),
    thresholdPpm: ppm.optional(),
    direction: z.enum(['up', 'down', 'either']).optional(),
    shippingCents: cents.optional(),
    taxPpm: ppm.optional(),
    query: z.string().max(120).optional(),
    setId: z.string().max(80).optional(),
    cooldownMinutes: z.number().int().nonnegative().optional(),
    baselinePrice: z.number().optional(),
    metadata: z.record(z.unknown()).optional(),
  }),
});

const updateAlertSchema = z.object({
  body: z.object({
    targetPrice: z.number().nonnegative().optional(),
    thresholdCents: cents.optional(),
    thresholdPct: z.number().optional(),
    thresholdPpm: ppm.optional(),
    direction: z.enum(['up', 'down', 'either']).optional(),
    shippingCents: cents.optional(),
    taxPpm: ppm.optional(),
    cooldownMinutes: z.number().int().nonnegative().optional(),
  }),
});

const toggleAlertSchema = z.object({
  body: z.object({ isActive: z.boolean() }),
});

const markReadSchema = z.object({
  body: z
    .object({ eventId: z.number().int().positive().optional(), all: z.boolean().optional() })
    .refine((body) => body.eventId != null || body.all === true, {
      message: 'Send an eventId or all: true',
    }),
});

const preferencesSchema = z.object({
  body: z.object({ emailEnabled: z.boolean() }),
});

function idParam(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function fail(res: Response, error: unknown): void {
  if (error instanceof AlertInputError) {
    res.status(400).json({ error: error.message });
    return;
  }
  logger.error('Alerts route error', { error: (error as Error).message });
  res.status(500).json({ error: 'An internal error occurred' });
}

export interface AlertsRouterOptions {
  /**
   * Allows `POST /api/alerts/evaluate` (one evaluation pass over the caller's
   * own alerts). On by default only in isolated mode, where no scheduled job
   * runs; production evaluates after each price job.
   */
  allowExplicitRun?: boolean;
}

export const createAlertsRouter = (
  alertService: AlertService,
  options: AlertsRouterOptions = {}
) => {
  const router = Router();
  const allowExplicitRun = options.allowExplicitRun ?? isIsolatedEnv();

  /** Every alert of the signed-in account with its rule, price basis and last evaluation. */
  router.get('/', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      res.json({ alerts: await alertService.getAlertsByUser(req.user!.id) });
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * Creates an alert on one exact print. Sending the same rule again returns
   * the stored alert with 200 instead of creating a second one, resuming it
   * (`resumed: true`) if it was paused.
   */
  router.post(
    '/',
    authenticate,
    validate(createAlertSchema),
    async (req: AuthRequest, res: Response) => {
      try {
        const { alert, created, resumed } = await alertService.createAlert(req.user!.id, req.body);
        res.status(created ? 201 : 200).json({ alert, created, resumed });
      } catch (error) {
        fail(res, error);
      }
    }
  );

  /** The inbox behind the bell: one line per alert with unread crossings folded in. */
  router.get('/inbox', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      res.json(await alertService.getInbox(req.user!.id));
    } catch (error) {
      fail(res, error);
    }
  });

  router.post(
    '/inbox/read',
    authenticate,
    validate(markReadSchema),
    async (req: AuthRequest, res: Response) => {
      try {
        const marked = await alertService.markRead(req.user!.id, req.body);
        res.json({ marked, inbox: await alertService.getInbox(req.user!.id) });
      } catch (error) {
        fail(res, error);
      }
    }
  );

  /** Email is opt-in; in-app delivery is always on. */
  router.get('/preferences', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      res.json(await alertService.getPreferences(req.user!.id));
    } catch (error) {
      fail(res, error);
    }
  });

  router.put(
    '/preferences',
    authenticate,
    validate(preferencesSchema),
    async (req: AuthRequest, res: Response) => {
      try {
        res.json(await alertService.setPreferences(req.user!.id, req.body));
      } catch (error) {
        fail(res, error);
      }
    }
  );

  /** The delivery ledger: every in-app and email delivery with attempts and errors. */
  router.get('/deliveries', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      res.json({ deliveries: await alertService.getDeliveries(req.user!.id) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/evaluate', authenticate, async (req: AuthRequest, res: Response) => {
    if (!allowExplicitRun) {
      res.status(404).json({ error: 'Alerts are evaluated after each price update.' });
      return;
    }
    try {
      res.json(await alertService.evaluate({ userId: req.user!.id }));
    } catch (error) {
      fail(res, error);
    }
  });

  router.patch(
    '/:id',
    authenticate,
    validate(updateAlertSchema),
    async (req: AuthRequest, res: Response) => {
      const alertId = idParam(req.params.id);
      if (alertId == null) {
        res.status(400).json({ error: 'Invalid alert id' });
        return;
      }
      try {
        const alert = await alertService.updateAlert(req.user!.id, alertId, req.body);
        if (!alert) {
          res.status(404).json({ error: 'Alert not found' });
          return;
        }
        res.json({ alert });
      } catch (error) {
        fail(res, error);
      }
    }
  );

  router.delete('/:id', authenticate, async (req: AuthRequest, res: Response) => {
    const alertId = idParam(req.params.id);
    if (alertId == null) {
      res.status(400).json({ error: 'Invalid alert id' });
      return;
    }
    try {
      const removed = await alertService.deleteAlert(alertId, req.user!.id);
      if (!removed) {
        res.status(404).json({ error: 'Alert not found' });
        return;
      }
      res.json({ message: 'Alert deleted successfully' });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Pauses or resumes. A resumed alert starts again from the current observation. */
  router.put(
    '/:id/toggle',
    authenticate,
    validate(toggleAlertSchema),
    async (req: AuthRequest, res: Response) => {
      const alertId = idParam(req.params.id);
      if (alertId == null) {
        res.status(400).json({ error: 'Invalid alert id' });
        return;
      }
      try {
        const updated = await alertService.toggleAlert(alertId, req.user!.id, req.body.isActive);
        if (!updated) {
          res.status(404).json({ error: 'Alert not found' });
          return;
        }
        res.json({ message: 'Alert status updated successfully' });
      } catch (error) {
        fail(res, error);
      }
    }
  );

  return router;
};
