import { Router, type Response } from 'express';
import { journal } from '@tcgtracker/shared';
import { authenticate, type AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';
import { FreezeInputError, systemClock, type ReplayClock } from '../services/replay/frozenStore';
import {
  JournalInputError,
  addEntry,
  deleteEntry,
  getEntry,
  listEntries,
  receiptForEntry,
} from '../services/journal/service';

/**
 * The decision journal. Every route needs a signed-in account and only ever
 * sees that account's entries.
 *
 *   POST   /api/journal/entries              add an entry (freezes the app's view in the same step)
 *   GET    /api/journal/entries              ?sort=recent|largest_errors|useful_warnings|failure_types&scores=1
 *   GET    /api/journal/entries/:id
 *   DELETE /api/journal/entries/:id
 *   GET    /api/journal/entries/:id/receipt  the anonymized research receipt (?download=1 to save)
 */

const entryId = (value: string): number | null => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export function createJournalRouter(clock: ReplayClock = systemClock): Router {
  const router = Router();
  router.use(authenticate);

  const fail = (res: Response, error: unknown, what: string): void => {
    if (error instanceof JournalInputError || error instanceof FreezeInputError) {
      res.status(400).json({ error: error.message });
      return;
    }
    logger.error(`${what} failed`, {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({ error: `${what} failed` });
  };

  router.post('/entries', async (req: AuthRequest, res: Response) => {
    try {
      const entry = await addEntry(req.user!.id, req.body ?? {}, clock);
      res.status(201).json({ entry });
    } catch (error) {
      fail(res, error, 'Adding the entry');
    }
  });

  router.get('/entries', async (req: AuthRequest, res: Response) => {
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'recent';
    if (journal.JOURNAL_SORTS.indexOf(sort as journal.JournalSort) < 0) {
      res.status(400).json({ error: `sort must be one of ${journal.JOURNAL_SORTS.join(', ')}.` });
      return;
    }
    try {
      const scores = req.query.scores === '1' || req.query.scores === 'true';
      res.json(
        await listEntries(req.user!.id, { sort: sort as journal.JournalSort, scores }, clock)
      );
    } catch (error) {
      fail(res, error, 'Reading the journal');
    }
  });

  router.get('/entries/:id', async (req: AuthRequest, res: Response) => {
    const id = entryId(req.params.id);
    try {
      const entry = id == null ? null : await getEntry(req.user!.id, id);
      if (!entry) {
        res.status(404).json({ error: 'No such journal entry.' });
        return;
      }
      res.json({ entry });
    } catch (error) {
      fail(res, error, 'Reading the entry');
    }
  });

  router.delete('/entries/:id', async (req: AuthRequest, res: Response) => {
    const id = entryId(req.params.id);
    try {
      if (id == null || !(await deleteEntry(req.user!.id, id))) {
        res.status(404).json({ error: 'No such journal entry.' });
        return;
      }
      res.status(204).end();
    } catch (error) {
      fail(res, error, 'Deleting the entry');
    }
  });

  router.get('/entries/:id/receipt', async (req: AuthRequest, res: Response) => {
    const id = entryId(req.params.id);
    try {
      const receipt = id == null ? null : await receiptForEntry(req.user!.id, id);
      if (!receipt) {
        res.status(404).json({ error: 'No such journal entry.' });
        return;
      }
      if (req.query.download === '1' || req.query.download === 'true') {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="research-receipt-${receipt.recordId}.json"`
        );
      }
      res.json({ receipt });
    } catch (error) {
      fail(res, error, 'Building the receipt');
    }
  });

  return router;
}

export default createJournalRouter();
