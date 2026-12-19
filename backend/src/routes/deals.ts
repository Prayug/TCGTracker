import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticate, optionalAuth, AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';
import { fail, ok } from '../utils/apiResponse';
import {
  dismissDeal,
  getDeals,
  getDealsForCard,
  listSavedDeals,
  resolveGradedMarket,
  saveDeal,
  unsaveDeal,
  type DealGame,
  type DealQuery,
  type DealSort,
} from '../services/ebayDealService';
import { taxRatePpmFromPercent } from '../services/deals/dealMoney';
import {
  recordSavedDealBasis,
  withSavedDealBasis,
  type GradedMarketLookup,
} from '../services/deals/savedDealBasis';
import {
  INCORRECT_MATCH_REASONS,
  matchPrecisionReport,
  recordMatchFeedback,
} from '../services/deals/matchFeedback';

const router = Router();

/** Today's price for one company and grade of a print, as the deal feed prices slabs. */
const gradedMarketNow: GradedMarketLookup = async (cardId, variantKey, grader, grade) => {
  const quote = await resolveGradedMarket(
    { cardId, variantKey: variantKey ?? 'normal' } as Parameters<typeof resolveGradedMarket>[0],
    grader,
    grade
  );
  return quote?.value ?? null;
};

/** What the listing was compared with when saved; optional for older clients. */
const savedBasisSchema = z.object({
  condition: z.enum(['raw', 'graded']),
  grader: z.string().max(40).nullable(),
  grade: z.string().max(40).nullable(),
  variantKey: z.string().max(80).nullable(),
  cardName: z.string().max(200).nullable(),
  listingTitle: z.string().max(300).nullable(),
  shippingKnown: z.boolean().nullable(),
});

/**
 * A saved listing link ends up in an href, so it must be http(s): `url()` alone
 * also accepts `javascript:` and `data:` URLs.
 */
const listingUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Listing URL must be http or https');

const gameSchema = z.enum(['pokemon', 'onepiece']);
const sortSchema = z.enum(['best', 'discount_pct', 'savings', 'price', 'market', 'ending']);

const querySchema = z.object({
  game: gameSchema.optional(),
  type: z.enum(['all', 'raw', 'graded']).optional(),
  listingType: z.enum(['all', 'bin', 'auction']).optional(),
  minDiscount: z.coerce.number().min(0).max(100).optional(),
  minSavings: z.coerce.number().min(0).optional(),
  minMarketValue: z.coerce.number().min(0).optional(),
  gradingCompany: z.string().optional(),
  grade: z.string().optional(),
  set: z.string().optional(),
  rarity: z.string().optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  freeShipping: z.enum(['1', 'true', '0', 'false']).optional(),
  language: z.enum(['en', 'ja']).optional(),
  sort: sortSchema.optional(),
  cardId: z.string().optional(),
  desiredAuctionMargin: z.coerce.number().min(0).max(90).optional(),
  refresh: z.enum(['1', 'true', '0', 'false', 'full']).optional(),
  /** The reader's sales tax, as a percentage. Left out of totals when absent. */
  taxRate: z.coerce.number().min(0).max(25).optional(),
});

function parseQuery(req: AuthRequest): DealQuery {
  const parsed = querySchema.parse(req.query);
  return {
    game: (parsed.game || 'pokemon') as DealGame,
    cardId: parsed.cardId,
    condition: parsed.type || 'all',
    listingType: parsed.listingType || 'all',
    minDiscount: parsed.minDiscount,
    minSavings: parsed.minSavings,
    minMarketValue: parsed.minMarketValue,
    gradingCompany: parsed.gradingCompany,
    grade: parsed.grade,
    set: parsed.set,
    rarity: parsed.rarity,
    minPrice: parsed.minPrice,
    maxPrice: parsed.maxPrice,
    freeShipping: parsed.freeShipping === '1' || parsed.freeShipping === 'true',
    language: parsed.language,
    sort: (parsed.sort || 'best') as DealSort,
    desiredAuctionMargin: parsed.desiredAuctionMargin,
    refresh: parsed.refresh === '1' || parsed.refresh === 'true' || parsed.refresh === 'full',
    fullRescan: parsed.refresh === 'full',
    taxRatePpm: taxRatePpmFromPercent(parsed.taxRate),
  };
}

const asyncHandler =
  (fn: (req: AuthRequest, res: Response) => Promise<unknown>) =>
  (req: AuthRequest, res: Response) => {
    fn(req, res).catch((err: Error) => {
      // A malformed query or body is the caller's mistake, not a server fault.
      if (err instanceof z.ZodError) return fail(res, 'Invalid deals request', 400);
      logger.error('Deals route error', { error: err.message });
      // Internal messages (SQL, file paths) stay in the log.
      return fail(res, 'Deals are unavailable right now', 500);
    });
  };

router.get(
  '/saved',
  authenticate,
  asyncHandler(async (req, res) => {
    const game = typeof req.query.game === 'string' ? req.query.game : undefined;
    if (game && game !== 'pokemon' && game !== 'onepiece') {
      return fail(res, 'Invalid game', 400);
    }
    const rows = await listSavedDeals(req.user!.id, game as DealGame | undefined);
    const deals = await withSavedDealBasis(req.user!.id, rows, gradedMarketNow);
    return ok(res, { deals });
  })
);

router.get(
  '/card/:cardId',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const query = parseQuery(req);
    const result = await getDealsForCard(req.params.cardId, query);
    return ok(res, result);
  })
);

router.post(
  '/:listingId/save',
  authenticate,
  asyncHandler(async (req, res) => {
    const listingId = decodeURIComponent(req.params.listingId);
    const body = z
      .object({
        game: gameSchema,
        cardId: z.string().min(1),
        uniqueIdentifier: z.string().min(1),
        listingUrl: listingUrlSchema,
        listingPrice: z.number().nonnegative(),
        shippingPrice: z.number().nonnegative(),
        marketPriceSnapshot: z.number().positive(),
        discountPercentSnapshot: z.number(),
        matchConfidence: z.number().min(0).max(1),
        listingEndTime: z.string().nullable().optional(),
        basis: savedBasisSchema.optional(),
      })
      .parse(req.body);
    const { basis, ...snapshot } = body;
    const saved = await saveDeal(req.user!.id, listingId, snapshot);
    if (basis) await recordSavedDealBasis(req.user!.id, listingId, basis);
    const [deal] = await withSavedDealBasis(req.user!.id, [saved], gradedMarketNow);
    return ok(res, { deal }, 201);
  })
);

router.delete(
  '/:listingId/save',
  authenticate,
  asyncHandler(async (req, res) => {
    const listingId = decodeURIComponent(req.params.listingId);
    const removed = await unsaveDeal(req.user!.id, listingId);
    if (!removed) return fail(res, 'Saved deal not found', 404);
    return ok(res, { deleted: true });
  })
);

router.post(
  '/:listingId/dismiss',
  authenticate,
  asyncHandler(async (req, res) => {
    const listingId = decodeURIComponent(req.params.listingId);
    const game = gameSchema.parse(req.body?.game || req.query.game || 'pokemon');
    await dismissDeal(req.user!.id, listingId, game);
    return ok(res, { dismissed: true });
  })
);

const feedbackSchema = z
  .object({
    game: gameSchema,
    verdict: z.enum(['correct', 'incorrect']),
    reason: z.enum(INCORRECT_MATCH_REASONS).nullable().optional(),
    listingTitle: z.string().min(1).max(400),
    itemCountry: z.string().max(8).nullable().optional(),
    cardId: z.string().min(1),
    uniqueIdentifier: z.string().min(1),
    cardName: z.string().min(1),
    setId: z.string(),
    setName: z.string(),
    cardNumber: z.string().nullable().optional(),
    variantKey: z.string().nullable().optional(),
    grader: z.string().nullable().optional(),
    grade: z.string().nullable().optional(),
    matchConfidence: z.number().min(0).max(1).nullable().optional(),
    feed: z.enum(['deal', 'review']).nullable().optional(),
  })
  .refine((body) => body.verdict === 'correct' || Boolean(body.reason), {
    message: 'A rejected match needs a reason',
  });

/** One tap: this match is right, or it is wrong for this reason. */
router.post(
  '/:listingId/feedback',
  authenticate,
  asyncHandler(async (req, res) => {
    const listingId = decodeURIComponent(req.params.listingId);
    const parsed = feedbackSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 'Invalid match feedback', 400);
    const body = parsed.data;
    await recordMatchFeedback({
      userId: req.user!.id,
      game: body.game,
      listingId,
      verdict: body.verdict,
      reason: body.reason ?? null,
      listingTitle: body.listingTitle,
      itemCountry: body.itemCountry ?? null,
      card: {
        cardId: body.cardId,
        cardName: body.cardName,
        setId: body.setId,
        setName: body.setName,
        cardNumber: body.cardNumber ?? null,
        variantKey: body.variantKey ?? null,
        uniqueIdentifier: body.uniqueIdentifier,
      },
      grade: body.grader && body.grade ? `${body.grader.toLowerCase()}:${body.grade}` : 'raw',
      matchConfidence: body.matchConfidence ?? null,
      feed: body.feed ?? null,
    });
    // A match this reader called wrong leaves their feed.
    if (body.verdict === 'incorrect') await dismissDeal(req.user!.id, listingId, body.game);
    return ok(res, { recorded: true, dismissed: body.verdict === 'incorrect' }, 201);
  })
);

/**
 * Per-class precision and recall: the synthetic set for everyone, plus the
 * matches people reviewed (aggregate counts) for signed-in readers.
 */
router.get(
  '/match-precision',
  optionalAuth,
  asyncHandler(async (req, res) => {
    return ok(res, await matchPrecisionReport({ includeReviewed: Boolean(req.user) }));
  })
);

router.get(
  '/',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return fail(res, 'Invalid deals query', 400);
    const query = parseQuery(req);
    const result = await getDeals(query, req.user?.id);
    return ok(res, result);
  })
);

export default router;
