import { Router, Response } from 'express';
import { z } from 'zod';
import type { show } from '@tcgtracker/shared';
import { authenticate, AuthRequest } from '../middleware/auth';
import { ok, fail } from '../utils/apiResponse';
import { getDb } from '../db/database';
import type { PortfolioService } from '../services/portfolioService';
import type { BinderService } from '../services/binderService';
import type { WatchlistService } from '../services/watchlistService';
import { VaultBusyError } from '../services/portfolioService';
import { binderPockets, vaultLedger, watchlistWants } from '../services/showMode/ports';
import {
  SHOW_SHARE_DEFAULT_MINUTES,
  SHOW_SHARE_MAX_MINUTES,
  ShowError,
  ShowModeService,
} from '../services/showMode/service';

const MAX_CENTS = 100_000_000_000;
const cents = z.number().int().min(0).max(MAX_CENTS);
const ppm = z.number().int().min(0).max(1_000_000);
const quantity = z.number().int().min(1).max(100_000);
const id = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);
const blob = z
  .record(z.unknown())
  .refine((value) => JSON.stringify(value).length <= 200_000, 'is too large');

const saleTermsSchema = z
  .object({
    marketplaceFeePpm: ppm,
    paymentFeePpm: ppm,
    fixedFeeCents: cents,
    sellerShippingCents: cents,
  })
  .strict();

/** The shared cost engine's assumptions, checked field by field: they feed money maths. */
const assumptionsSchema = z
  .object({
    rawSale: saleTermsSchema,
    slabSale: saleTermsSchema,
    rawPurchaseShippingCents: cents,
    slabPurchaseShippingCents: cents,
    grading: z
      .object({
        shipToGraderCents: cents,
        returnShippingCents: cents,
        insurance: z.object({ aboveCents: cents, ratePpm: ppm }).strict().nullable(),
      })
      .strict(),
    provenance: z
      .object({
        status: z.enum(['verified', 'editable-estimate']),
        source: z.string().max(2000),
        sourceUrl: z.string().max(500).nullable(),
        asOf: z.string().max(40),
        verifiedOn: z.string().max(40).nullable(),
      })
      .strict(),
  })
  .strict();

const sessionSchema = z.object({
  name: z.string().trim().min(1).max(120),
  game: z.enum(['pokemon', 'onepiece']).nullish(),
  budgetCents: cents,
  settings: z
    .object({
      mode: z.enum(['collecting', 'resale', 'grading']),
      collectingCeilingPpm: ppm,
      resaleTargetProfitPpm: ppm,
      gradingTargetProfitPpm: ppm,
      offerCeilingCents: cents.nullable(),
      assumptions: assumptionsSchema,
      concentrationWarnBps: z.number().int().min(0).max(10_000),
      unpricedWarnBps: z.number().int().min(0).max(10_000),
    })
    .partial()
    .strict()
    .nullish(),
  prep: blob.nullish(),
});

const referenceSchema = z.object({
  // A reference is a positive amount or it is unknown. Zero is never a price.
  unitCents: z.number().int().min(1).max(MAX_CENTS).nullable(),
  receipt: z
    .object({
      traceRef: z.string().max(500),
      purpose: z.string().max(40),
      line: z.string().max(500),
      day: z.string().max(40).nullable(),
      stale: z.boolean(),
    })
    .nullable(),
  unknownReason: z.string().max(500).nullable(),
});

const stackItemSchema = z
  .object({
    game: z.enum(['pokemon', 'onepiece']),
    cardId: z.string().trim().min(1).max(200),
    cardName: z.string().trim().min(1).max(500),
    variant: z.string().max(100).nullish(),
    condition: z.string().trim().min(1).max(60),
    quantity,
    askCents: cents.nullish(),
    reference: referenceSchema,
    unknownTreatment: z
      .union([
        z.object({ kind: z.literal('own-value'), unitCents: cents }).strict(),
        z.object({ kind: z.literal('leave-out') }).strict(),
      ])
      .nullish(),
    grading: z
      .object({
        grader: z.string().min(1).max(40),
        outcomes: z
          .array(
            z.object({
              key: z.string().min(1).max(40),
              label: z.string().max(80),
              salePriceCents: cents.nullable(),
              kind: z.enum(['graded', 'no-grade']).optional(),
              feeRefundCents: cents.optional(),
              probabilityPpm: ppm.nullish(),
            })
          )
          .max(20),
      })
      .nullish(),
    source: z.enum(['scan', 'search', 'kit']).optional(),
    card: blob.nullish(),
  })
  .refine((item) => item.reference.unitCents == null || item.unknownTreatment == null, {
    message: 'only a card with no reference value takes an unknown treatment',
    path: ['unknownTreatment'],
  });

const offerSchema = z.object({
  itemIds: z.array(id).min(1).max(500),
  cashCents: cents,
  tradeLines: z
    .array(z.object({ lotId: z.string().min(1).max(200), quantity, creditCents: cents }).strict())
    .max(200)
    .optional(),
  tradePercentPpm: ppm.nullish(),
  note: z.string().max(2000).nullish(),
});

const choiceSchema = z.union([
  z.object({ kind: z.literal('manual'), totalCents: cents }).strict(),
  z.object({ kind: z.literal('own-weight'), unitCents: cents }).strict(),
  z.object({ kind: z.literal('equal-share') }).strict(),
]);

const acceptInputSchema = z.object({
  choices: z.record(choiceSchema).optional(),
  pockets: z
    .record(
      z.object({ binderId: z.number().int().positive(), slotId: z.number().int().positive() })
    )
    .optional(),
  acquiredAt: z
    .string()
    .max(40)
    .refine((value) => Number.isFinite(Date.parse(value)), 'must be an ISO date or date-time')
    .nullish(),
  acceptOverBudget: z.boolean().optional(),
});

const acceptSchema = acceptInputSchema.extend({
  // Anything but an explicit `true` is refused: a quote never becomes a purchase by accident.
  confirm: z.unknown().optional(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,100}$/),
});

function handle(res: Response, error: unknown) {
  if (error instanceof ShowError) {
    return fail(res, error.message, error.status, { code: error.code, ...error.extra });
  }
  if (error instanceof z.ZodError) {
    return fail(res, 'Invalid request', 400, {
      code: 'invalid_request' satisfies show.ShowApiErrorCode,
      issues: error.errors.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  if (error instanceof VaultBusyError) {
    res.setHeader('Retry-After', '1');
    return fail(res, error.message, 503, { code: 'busy' satisfies show.ShowApiErrorCode });
  }
  if (error instanceof RangeError) {
    return fail(res, error.message, 400, {
      code: 'invalid_request' satisfies show.ShowApiErrorCode,
    });
  }
  const message = (error as { message?: unknown } | null)?.message;
  return fail(res, typeof message === 'string' ? message : 'Unexpected error', 500, {
    code: 'internal_error' satisfies show.ShowApiErrorCode,
  });
}

export interface ShowModeRouterServices {
  portfolioService: PortfolioService;
  binderService: BinderService;
  watchlistService: WatchlistService;
}

/** The service wired to the app's own database and the vault, binder and wishlist services. */
export function createShowModeService(services: ShowModeRouterServices): ShowModeService {
  const db = getDb();
  return new ShowModeService(db, {
    vault: services.portfolioService,
    ledger: vaultLedger(db),
    wants: watchlistWants(services.watchlistService),
    pockets: binderPockets(services.binderService),
  });
}

export function createShowModeRouter(source: ShowModeService | ShowModeRouterServices): Router {
  const router = Router();
  let built: ShowModeService | null = source instanceof ShowModeService ? source : null;
  // Built on first use, after the app has opened its database.
  const service = (): ShowModeService => {
    if (!built) built = createShowModeService(source as ShowModeRouterServices);
    return built;
  };
  const route =
    (fn: (req: AuthRequest, userId: number) => Promise<unknown>) =>
    async (req: AuthRequest, res: Response) => {
      try {
        const data = await fn(req, req.user!.id);
        return ok(res, data);
      } catch (error) {
        return handle(res, error);
      }
    };
  const ids = (req: AuthRequest, ...names: string[]): string[] =>
    names.map((name) => id.parse(req.params[name]));

  // The seller's screen. No sign-in, and nothing but the stored projection.
  router.get('/offer/:token', async (req, res: Response) => {
    try {
      const token = String(req.params.token ?? '');
      const offer = /^[A-Za-z0-9_-]{20,200}$/.test(token)
        ? await service().getSellerOffer(token)
        : null;
      res.setHeader('Cache-Control', 'no-store');
      // One answer for unknown, expired and revoked links.
      if (!offer) return fail(res, 'This offer link is not available.', 404, { code: 'not_found' });
      return ok(res, offer);
    } catch (error) {
      return handle(res, error);
    }
  });

  router.use(authenticate);

  router.get(
    '/sessions',
    route((_req, userId) => service().listSessions(userId))
  );
  router.put(
    '/sessions/:sessionId',
    route((req, userId) => {
      const [sessionId] = ids(req, 'sessionId');
      return service().putSession(userId, sessionId, sessionSchema.parse(req.body));
    })
  );
  router.get(
    '/sessions/:sessionId',
    route((req, userId) => service().getSessionState(userId, ids(req, 'sessionId')[0]))
  );
  router.post(
    '/sessions/:sessionId/close',
    route((req, userId) => service().closeSession(userId, ids(req, 'sessionId')[0]))
  );
  router.get(
    '/sessions/:sessionId/summary',
    route((req, userId) => service().getSummary(userId, ids(req, 'sessionId')[0]))
  );

  router.put(
    '/sessions/:sessionId/stack/:itemId',
    route((req, userId) => {
      const [sessionId, itemId] = ids(req, 'sessionId', 'itemId');
      const input = stackItemSchema.parse(req.body) as show.ShowStackItemInput;
      return service().putStackItem(userId, sessionId, itemId, input);
    })
  );
  router.delete(
    '/sessions/:sessionId/stack/:itemId',
    route((req, userId) => {
      const [sessionId, itemId] = ids(req, 'sessionId', 'itemId');
      return service().removeStackItem(userId, sessionId, itemId);
    })
  );

  router.put(
    '/sessions/:sessionId/offers/:offerId',
    route((req, userId) => {
      const [sessionId, offerId] = ids(req, 'sessionId', 'offerId');
      return service().putOffer(userId, sessionId, offerId, offerSchema.parse(req.body));
    })
  );
  router.post(
    '/sessions/:sessionId/offers/:offerId/decline',
    route((req, userId) => {
      const [sessionId, offerId] = ids(req, 'sessionId', 'offerId');
      const { reason } = z.object({ reason: z.string().max(500).nullish() }).parse(req.body ?? {});
      return service().declineOffer(userId, sessionId, offerId, reason ?? null);
    })
  );
  router.post(
    '/sessions/:sessionId/offers/:offerId/share',
    route((req, userId) => {
      const [sessionId, offerId] = ids(req, 'sessionId', 'offerId');
      const { ttlMinutes } = z
        .object({ ttlMinutes: z.number().int().min(1).max(SHOW_SHARE_MAX_MINUTES).optional() })
        .parse(req.body ?? {});
      return service().shareOffer(
        userId,
        sessionId,
        offerId,
        ttlMinutes ?? SHOW_SHARE_DEFAULT_MINUTES
      );
    })
  );
  router.delete(
    '/sessions/:sessionId/offers/:offerId/share',
    route(async (req, userId) => {
      const [sessionId, offerId] = ids(req, 'sessionId', 'offerId');
      return { revoked: await service().revokeShares(userId, sessionId, offerId) };
    })
  );
  router.post(
    '/sessions/:sessionId/offers/:offerId/preview',
    route((req, userId) => {
      const [sessionId, offerId] = ids(req, 'sessionId', 'offerId');
      const input = acceptInputSchema.parse(req.body ?? {}) as show.ShowAcceptInput;
      return service().previewAcceptance(userId, sessionId, offerId, input);
    })
  );
  router.post(
    '/sessions/:sessionId/offers/:offerId/accept',
    route((req, userId) => {
      const [sessionId, offerId] = ids(req, 'sessionId', 'offerId');
      const request = acceptSchema.parse(req.body ?? {}) as show.ShowAcceptRequest;
      return service().acceptOffer(userId, sessionId, offerId, request);
    })
  );
  router.post(
    '/transactions/:transactionId/undo',
    route((req, userId) => service().undoTransaction(userId, ids(req, 'transactionId')[0]))
  );

  return router;
}
