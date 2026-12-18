import { Router, type Request, type Response } from 'express';
import { pricing } from '@tcgtracker/shared';
import { authenticate, type AuthRequest } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { logger } from '../utils/logger';
import {
  getCardQuote,
  getCardQuotes,
  isCurrencyCode,
  isQuotePurpose,
  isRawCondition,
  summarize,
  type CardQuoteQuery,
  type QuoteClock,
} from '../pricing/quoteService';
import { listQuarantine, quarantineMapping, releaseMapping } from '../pricing/mappingQuarantine';

/**
 * Resolved quotes with their receipts.
 *
 *   GET  /api/quotes/policies
 *   GET  /api/quotes/card/:cardId        one quote and its full receipt
 *   GET  /api/quotes/compare/:cardId     two purposes for one print, reconciled
 *   GET  /api/quotes/batch?ids=a,b,c     compact quotes for a list
 *   POST /api/quotes/batch               the same, with per-item finish and purpose
 *   GET  /api/quotes/quarantine          provider joins under review
 */

const MAX_BATCH = 100;
const MAX_ID_LENGTH = 200;

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

type Parsed = { ok: true; query: CardQuoteQuery } | { ok: false; error: string };

function parseQuery(cardId: unknown, source: Record<string, unknown>): Parsed {
  const id = text(cardId);
  if (!id || id.length > MAX_ID_LENGTH) return { ok: false, error: 'cardId is required.' };
  const game = text(source.game) ?? 'pokemon';
  if (game !== 'pokemon' && game !== 'onepiece') {
    return { ok: false, error: 'game must be pokemon or onepiece.' };
  }
  const purpose = text(source.purpose) ?? 'market_mark';
  if (!isQuotePurpose(purpose)) {
    return { ok: false, error: `purpose must be one of ${pricing.QUOTE_PURPOSES.join(', ')}.` };
  }
  const condition = text(source.condition);
  if (condition && !isRawCondition(condition)) {
    return { ok: false, error: 'condition is not a known raw condition.' };
  }
  const currency = text(source.currency);
  if (currency && !isCurrencyCode(currency.toUpperCase())) {
    return { ok: false, error: 'currency is not supported.' };
  }
  const grader = text(source.grader);
  const grade = text(source.grade);
  if ((grader && !grade) || (grade && !grader)) {
    return { ok: false, error: 'grader and grade must be given together.' };
  }
  const cutoff = text(source.cutoff);
  if (cutoff && pricing.marketDayOfInstant(cutoff) == null) {
    return { ok: false, error: 'cutoff must be an ISO instant or a YYYY-MM-DD day.' };
  }
  return {
    ok: true,
    query: {
      game,
      cardId: id,
      finish: text(source.finish),
      purpose,
      condition: condition && isRawCondition(condition) ? condition : undefined,
      grader,
      grade,
      cutoff,
      currency:
        currency && isCurrencyCode(currency.toUpperCase())
          ? (currency.toUpperCase() as pricing.CurrencyCode)
          : undefined,
    },
  };
}

export function createQuotesRouter(clock: QuoteClock = { now: () => new Date() }): Router {
  const router = Router();

  router.get('/policies', (_req: Request, res: Response) => {
    res.json({
      policyVersion: pricing.QUOTE_POLICY_VERSION,
      policies: pricing.QUOTE_PURPOSES.map((purpose) => {
        const policy = pricing.QUOTE_POLICIES[purpose];
        return {
          purpose,
          label: policy.label,
          summary: policy.summary,
          rawKinds: policy.rawKinds,
          slabKinds: policy.slabKinds,
          marketplaces: policy.marketplaces,
          feedClasses: policy.feedClasses,
          mixedConditionKinds: policy.mixedConditionKinds,
          allowCarriedForward: policy.allowCarriedForward,
          maxAgeDays: policy.maxAgeDays,
          minSampleCount: policy.minSampleCount,
          pointInTime: policy.pointInTime,
        };
      }),
    });
  });

  router.get('/card/:cardId', async (req: Request, res: Response) => {
    const parsed = parseQuery(req.params.cardId, req.query as Record<string, unknown>);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      const result = await getCardQuote(parsed.query, clock);
      if (!result) {
        res.status(404).json({ error: 'Card not found.', cardId: parsed.query.cardId });
        return;
      }
      res.json({ data: result });
    } catch (error) {
      logger.error('Quote resolution failed', { error: (error as Error).message });
      res.status(500).json({ error: 'Could not resolve a quote.' });
    }
  });

  router.get('/compare/:cardId', async (req: Request, res: Response) => {
    const source = req.query as Record<string, unknown>;
    const first = parseQuery(req.params.cardId, { ...source, purpose: source.a ?? 'market_mark' });
    const second = parseQuery(req.params.cardId, { ...source, purpose: source.b ?? 'sold_guide' });
    if (!first.ok || !second.ok) {
      res.status(400).json({ error: !first.ok ? first.error : !second.ok ? second.error : '' });
      return;
    }
    try {
      const [a, b] = await getCardQuotes([first.query, second.query], clock, first.query.cutoff);
      if (!a || !b) {
        res.status(404).json({ error: 'Card not found.', cardId: first.query.cardId });
        return;
      }
      res.json({ data: { a, b, comparison: pricing.compareQuotes(a.quote, b.quote) } });
    } catch (error) {
      logger.error('Quote comparison failed', { error: (error as Error).message });
      res.status(500).json({ error: 'Could not compare quotes.' });
    }
  });

  const respondBatch = async (
    res: Response,
    items: Array<{ cardId: unknown; source: Record<string, unknown> }>,
    cutoff: string | null,
    detail: boolean
  ): Promise<void> => {
    if (items.length === 0 || items.length > MAX_BATCH) {
      res.status(400).json({ error: `Between 1 and ${MAX_BATCH} cards per request.` });
      return;
    }
    const parsed = items.map((item) => parseQuery(item.cardId, item.source));
    const queries: CardQuoteQuery[] = [];
    for (const entry of parsed) if (entry.ok) queries.push(entry.query);
    try {
      const results = await getCardQuotes(queries, clock, cutoff);
      let cursor = 0;
      const data = parsed.map((entry, index) => {
        if (!entry.ok) {
          return { cardId: text(items[index].cardId), found: false, error: entry.error };
        }
        const result = results[cursor++];
        if (!result) return { cardId: entry.query.cardId, found: false, error: 'Card not found.' };
        return detail
          ? { cardId: result.cardId, found: true, quote: summarize(result), receipt: result.receipt }
          : { cardId: result.cardId, found: true, quote: summarize(result) };
      });
      res.json({ policyVersion: pricing.QUOTE_POLICY_VERSION, count: data.length, data });
    } catch (error) {
      logger.error('Batch quote resolution failed', { error: (error as Error).message });
      res.status(500).json({ error: 'Could not resolve quotes.' });
    }
  };

  router.get('/batch', async (req: Request, res: Response) => {
    const source = req.query as Record<string, unknown>;
    const ids = (text(source.ids) ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    await respondBatch(
      res,
      ids.map((cardId) => ({ cardId, source })),
      text(source.cutoff),
      source.detail === '1' || source.detail === 'true'
    );
  });

  router.post('/batch', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { items?: unknown; cutoff?: unknown; detail?: unknown };
    const items = Array.isArray(body.items) ? body.items : [];
    await respondBatch(
      res,
      items.map((item) => {
        const source = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return { cardId: source.cardId, source };
      }),
      text(body.cutoff),
      body.detail === true
    );
  });

  router.get('/quarantine', async (req: Request, res: Response) => {
    const status = text(req.query.status);
    try {
      const entries = await listQuarantine(
        status === 'quarantined' || status === 'released' ? status : undefined
      );
      res.json({ data: entries });
    } catch (error) {
      logger.error('Quarantine list failed', { error: (error as Error).message });
      res.status(500).json({ error: 'Could not read the review queue.' });
    }
  });

  router.post('/quarantine', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uniqueIdentifier = text(body.uniqueIdentifier);
    const reason = text(body.reason);
    if (!uniqueIdentifier || !reason) {
      res.status(400).json({ error: 'uniqueIdentifier and reason are required.' });
      return;
    }
    try {
      const entry = await quarantineMapping({
        uniqueIdentifier,
        cardId: text(body.cardId),
        provider: text(body.provider),
        providerProductId: text(body.providerProductId),
        reason,
        evidence: body.evidence,
        actor: `user:${req.user?.id ?? 'unknown'}`,
        at: clock.now().toISOString(),
      });
      res.status(201).json({ data: entry });
    } catch (error) {
      logger.error('Quarantine write failed', { error: (error as Error).message });
      res.status(500).json({ error: 'Could not quarantine the mapping.' });
    }
  });

  router.post(
    '/quarantine/:id/release',
    authenticate,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid id.' });
        return;
      }
      try {
        const entry = await releaseMapping(id, {
          actor: `user:${req.user?.id ?? 'unknown'}`,
          note: text((req.body ?? {}).note),
          at: clock.now().toISOString(),
        });
        if (!entry) {
          res.status(404).json({ error: 'No such entry.' });
          return;
        }
        res.json({ data: entry });
      } catch (error) {
        logger.error('Quarantine release failed', { error: (error as Error).message });
        res.status(500).json({ error: 'Could not release the mapping.' });
      }
    }
  );

  return router;
}

export default createQuotesRouter();
