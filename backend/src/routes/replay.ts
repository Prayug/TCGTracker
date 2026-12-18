import { Router, type Request, type Response } from 'express';
import { journal } from '@tcgtracker/shared';
import { authenticate } from '../middleware/auth';
import { logger } from '../utils/logger';
import {
  FreezeInputError,
  checkIntegrity,
  freezeRecord,
  getFrozenRecord,
  systemClock,
  type ReplayClock,
} from '../services/replay/frozenStore';
import {
  ReplayInputError,
  isReplayHorizon,
  outcomeForDay,
  outcomeForRecord,
  replayAsOf,
} from '../services/replay/service';

/**
 * Market replay.
 *
 *   POST /api/replay/freeze                  store what the app says about a print now
 *   GET  /api/replay/records/:id             a frozen record, with an integrity check
 *   GET  /api/replay/records/:id/receipt     its anonymized research receipt
 *   GET  /api/replay/records/:id/outcome     what happened next (needs reveal=1)
 *   GET  /api/replay/as-of                   what was knowable on a past day
 *   GET  /api/replay/outcome                 what happened after that day (needs reveal=1)
 *
 * A frozen record holds market data and the app's own output, never anything
 * about an account, and its id is the hash of its bytes, so reading one needs
 * no sign-in. Freezing writes a row and does need one.
 */

const MAX_ID_LENGTH = 200;

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

type ParsedPrint =
  | { ok: true; print: journal.PrintRef; horizonDays: number }
  | { ok: false; error: string };

function parsePrint(source: Record<string, unknown>): ParsedPrint {
  const cardId = text(source.cardId);
  if (!cardId || cardId.length > MAX_ID_LENGTH) return { ok: false, error: 'cardId is required.' };
  const game = text(source.game) ?? 'pokemon';
  if (game !== 'pokemon' && game !== 'onepiece') {
    return { ok: false, error: 'game must be pokemon or onepiece.' };
  }
  const horizonDays =
    source.horizon == null && source.horizonDays == null
      ? 30
      : Number(source.horizon ?? source.horizonDays);
  if (!isReplayHorizon(horizonDays)) {
    return { ok: false, error: `horizon must be one of ${journal.REPLAY_HORIZONS.join(', ')}.` };
  }
  return { ok: true, print: { game, cardId, finish: text(source.finish) }, horizonDays };
}

const wantsReveal = (value: unknown): boolean => value === '1' || value === 'true';

export function createReplayRouter(clock: ReplayClock = systemClock): Router {
  const router = Router();

  const fail = (res: Response, error: unknown, what: string): void => {
    if (error instanceof ReplayInputError || error instanceof FreezeInputError) {
      res.status(400).json({ error: error.message });
      return;
    }
    logger.error(`${what} failed`, {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({ error: `${what} failed` });
  };

  router.post('/freeze', authenticate, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const parsed = parsePrint(body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const source = text(body.source) ?? 'research';
    if (journal.FREEZE_SOURCES.indexOf(source as journal.FreezeSource) < 0) {
      res
        .status(400)
        .json({ error: `source must be one of ${journal.FREEZE_SOURCES.join(', ')}.` });
      return;
    }
    try {
      const record = await freezeRecord(
        {
          source: source as journal.FreezeSource,
          print: parsed.print,
          horizonDays: parsed.horizonDays,
          said: body.said,
        },
        clock
      );
      if (!record) {
        res.status(404).json({ error: 'That card is not in the catalog.' });
        return;
      }
      res.status(201).json({ record });
    } catch (error) {
      fail(res, error, 'Freezing the record');
    }
  });

  router.get('/records/:id', async (req: Request, res: Response) => {
    try {
      const record = await getFrozenRecord(req.params.id);
      if (!record) {
        res.status(404).json({ error: 'No such frozen record.' });
        return;
      }
      res.json({
        kind: 'made_at_the_time',
        record,
        integrity: await checkIntegrity(record),
      });
    } catch (error) {
      fail(res, error, 'Reading the record');
    }
  });

  router.get('/records/:id/receipt', async (req: Request, res: Response) => {
    try {
      const record = await getFrozenRecord(req.params.id);
      if (!record) {
        res.status(404).json({ error: 'No such frozen record.' });
        return;
      }
      if (wantsReveal(req.query.download)) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="research-receipt-${record.id}.json"`
        );
      }
      res.json({ receipt: journal.buildResearchReceipt(record) });
    } catch (error) {
      fail(res, error, 'Building the receipt');
    }
  });

  router.get('/records/:id/outcome', async (req: Request, res: Response) => {
    try {
      const outcome = await outcomeForRecord(req.params.id, wantsReveal(req.query.reveal), clock);
      if (!outcome) {
        res.status(404).json({ error: 'No such frozen record.' });
        return;
      }
      res.json({ outcome });
    } catch (error) {
      fail(res, error, 'Reading the outcome');
    }
  });

  router.get('/as-of', async (req: Request, res: Response) => {
    const parsed = parsePrint(req.query as Record<string, unknown>);
    const date = text(req.query.date);
    if (!parsed.ok || !date) {
      res.status(400).json({ error: parsed.ok ? 'date is required.' : parsed.error });
      return;
    }
    try {
      const replay = await replayAsOf(parsed.print, date, parsed.horizonDays, clock);
      if (!replay) {
        res.status(404).json({ error: 'That card is not in the catalog.' });
        return;
      }
      res.json(replay);
    } catch (error) {
      fail(res, error, 'The replay');
    }
  });

  router.get('/outcome', async (req: Request, res: Response) => {
    const parsed = parsePrint(req.query as Record<string, unknown>);
    const date = text(req.query.date);
    if (!parsed.ok || !date) {
      res.status(400).json({ error: parsed.ok ? 'date is required.' : parsed.error });
      return;
    }
    try {
      const outcome = await outcomeForDay(
        parsed.print,
        date,
        parsed.horizonDays,
        wantsReveal(req.query.reveal),
        clock
      );
      if (!outcome) {
        res.status(404).json({ error: 'That card is not in the catalog.' });
        return;
      }
      res.json({ outcome });
    } catch (error) {
      fail(res, error, 'Reading the outcome');
    }
  });

  return router;
}

export default createReplayRouter();
