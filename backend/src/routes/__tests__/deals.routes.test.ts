import express from 'express';
import request from 'supertest';

/**
 * The deals router's boundaries: a malformed query or body is a 400 with no
 * internal detail, a server fault never echoes its message, the precision
 * report is open to guests (synthetic set only) and adds reviewed matches for
 * a signed-in reader, and a rejected match needs a one-tap reason. No eBay
 * call is possible here: the deal service is mocked.
 */

const mockGetDeals = jest.fn();
const mockGetDealsForCard = jest.fn();
const mockReport = jest.fn();
const mockRecord = jest.fn();
const mockDismiss = jest.fn();
const mockSaveDeal = jest.fn();

jest.mock('../../services/ebayDealService', () => ({
  getDeals: (...args: unknown[]) => mockGetDeals(...args),
  getDealsForCard: (...args: unknown[]) => mockGetDealsForCard(...args),
  dismissDeal: (...args: unknown[]) => mockDismiss(...args),
  listSavedDeals: jest.fn(async () => []),
  saveDeal: (...args: unknown[]) => mockSaveDeal(...args),
  unsaveDeal: jest.fn(),
}));
// A saved row comes back as stored; no database here.
jest.mock('../../services/deals/savedDealBasis', () => ({
  recordSavedDealBasis: jest.fn(async () => undefined),
  withSavedDealBasis: jest.fn(async (_userId: number, rows: unknown[]) => rows),
}));
jest.mock('../../services/deals/matchFeedback', () => ({
  INCORRECT_MATCH_REASONS: [
    'wrong_card',
    'wrong_set',
    'wrong_print',
    'wrong_finish',
    'wrong_language',
    'wrong_grade',
    'not_single',
    'proxy_custom',
    'sealed_or_accessory',
    'damaged',
    'other',
  ],
  matchPrecisionReport: (...args: unknown[]) => mockReport(...args),
  recordMatchFeedback: (...args: unknown[]) => mockRecord(...args),
}));
// A request carrying `x-test-user` is signed in as that user id.
jest.mock('../../middleware/auth', () => {
  type Req = { headers: Record<string, string | undefined>; user?: { id: number } };
  const read = (req: Req) =>
    req.headers['x-test-user'] ? { id: Number(req.headers['x-test-user']) } : undefined;
  return {
    authenticate: (
      req: Req,
      res: { status: (n: number) => { json: (b: unknown) => void } },
      next: () => void
    ) => {
      req.user = read(req);
      if (!req.user) return res.status(401).json({ success: false, error: 'Sign in' });
      return next();
    },
    optionalAuth: (req: Req, _res: unknown, next: () => void) => {
      req.user = read(req);
      next();
    },
  };
});

import router from '../deals';

const app = express();
app.use(express.json());
app.use('/api/deals', router);

const feedback = {
  game: 'pokemon',
  verdict: 'incorrect',
  reason: 'damaged',
  listingTitle: 'Umbreon VMAX 215/203 Evolving Skies',
  cardId: 'swsh7-215',
  uniqueIdentifier: 'swsh7-215|holofoil',
  cardName: 'Umbreon VMAX',
  setId: 'swsh7',
  setName: 'Evolving Skies',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockReport.mockResolvedValue({ synthetic: { cases: 130 }, reviewed: null, tally: null });
});

describe('deals routes', () => {
  it('answers a malformed card-watch query with 400, not a server error', async () => {
    const res = await request(app).get('/api/deals/card/swsh7-215?minDiscount=500');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid deals request');
    expect(mockGetDealsForCard).not.toHaveBeenCalled();
  });

  it('never echoes an internal error message', async () => {
    mockGetDeals.mockRejectedValueOnce(new Error('SQLITE_ERROR: no such table at /srv/data/x.db'));
    const res = await request(app).get('/api/deals?game=pokemon');
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/SQLITE|\/srv/);
  });

  it('gives a guest the synthetic precision report only', async () => {
    const res = await request(app).get('/api/deals/match-precision');
    expect(res.status).toBe(200);
    expect(mockReport).toHaveBeenCalledWith({ includeReviewed: false });
  });

  it('adds reviewed matches for a signed-in reader', async () => {
    await request(app).get('/api/deals/match-precision').set('x-test-user', '7');
    expect(mockReport).toHaveBeenCalledWith({ includeReviewed: true });
  });

  it('stores a one-tap damaged-copy rejection and takes the listing out of the feed', async () => {
    const res = await request(app)
      .post('/api/deals/v1%7C200%7C0/feedback')
      .set('x-test-user', '7')
      .send(feedback);
    expect(res.status).toBe(201);
    expect(mockRecord).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, listingId: 'v1|200|0', reason: 'damaged', grade: 'raw' })
    );
    expect(mockDismiss).toHaveBeenCalledWith(7, 'v1|200|0', 'pokemon');
  });

  it('refuses a rejection without a reason, and an unknown reason', async () => {
    const noReason = await request(app)
      .post('/api/deals/L1/feedback')
      .set('x-test-user', '7')
      .send({ ...feedback, reason: null });
    expect(noReason.status).toBe(400);
    const unknown = await request(app)
      .post('/api/deals/L1/feedback')
      .set('x-test-user', '7')
      .send({ ...feedback, reason: 'looks_cheap' });
    expect(unknown.status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('asks a guest to sign in before recording a verdict', async () => {
    const res = await request(app).post('/api/deals/L1/feedback').send(feedback);
    expect(res.status).toBe(401);
  });

  it('saves a listing only with an http(s) link, never a javascript: or data: one', async () => {
    const save = {
      game: 'pokemon',
      cardId: 'swsh7-215',
      uniqueIdentifier: 'swsh7-215|holofoil',
      listingUrl: 'https://www.ebay.com/itm/200',
      listingPrice: 30,
      shippingPrice: 0,
      marketPriceSnapshot: 35,
      discountPercentSnapshot: 14,
      matchConfidence: 0.9,
    };
    for (const listingUrl of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>']) {
      const res = await request(app)
        .post('/api/deals/L1/save')
        .set('x-test-user', '7')
        .send({ ...save, listingUrl });
      expect(res.status).toBe(400);
    }
    expect(mockSaveDeal).not.toHaveBeenCalled();

    mockSaveDeal.mockResolvedValueOnce({ ebayListingId: 'L1', ...save });
    const res = await request(app).post('/api/deals/L1/save').set('x-test-user', '7').send(save);
    expect(res.status).toBe(201);
    expect(mockSaveDeal).toHaveBeenCalledWith(
      7,
      'L1',
      expect.objectContaining({ listingUrl: 'https://www.ebay.com/itm/200' })
    );
  });
});
