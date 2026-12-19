/**
 * Public links: trade share links, Card Show seller-offer links and binder
 * preview links. Each test decodes what a stranger actually receives and
 * checks the token is long and random, stops working when revoked (or
 * expired, for offers), and carries none of the owner's private figures.
 */
import type express from 'express';
import request from 'supertest';
import { show } from '@tcgtracker/shared';
import { getDb } from '../../db/database';
import { getDbRow, runDb } from '../../utils/dbAsync';
import { bootApp, closeDatabase, createActor, type Actor } from '../testing/appHarness';

jest.mock('../../services/canonicalPriceService', () => ({
  getLatestCanonicalPriceByCardId: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../pricing/quoteService', () => ({
  ...jest.requireActual('../../pricing/quoteService'),
  getCardQuote: jest.fn().mockResolvedValue(null),
}));

let app: express.Express;
let alice: Actor;

beforeAll(async () => {
  app = await bootApp();
  alice = await createActor('alice_sharer');
}, 600_000);

afterAll(async () => {
  await closeDatabase();
});

/** Bits of randomness a base64url token can carry. */
const tokenBits = (token: string) => token.length * 6;

const keysDeep = (value: unknown, found = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) value.forEach((v) => keysDeep(v, found));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      found.add(key);
      keysDeep(inner, found);
    }
  }
  return found;
};

describe('trade share links', () => {
  const line = {
    i: 'swsh7-215',
    u: 'swsh7-215-holofoil',
    n: 'Umbreon VMAX',
    s: 'Evolving Skies',
    si: 'swsh7',
    no: '215',
    img: 'https://images.example.test/swsh7/215.png',
    q: 1,
    p: 1000,
    o: null,
  };

  it('stores and serves only the shared fields: a line’s private extras never reach the link', async () => {
    const created = await request(app)
      .post('/api/trades')
      .set(alice.auth)
      .send({
        title: 'Umbreon for two',
        game: 'pokemon',
        payload: {
          v: 1,
          g: 'pokemon',
          a: [{ ...line, paidCents: 185000, notes: 'bought from my cousin', costBasis: 1850 }],
          b: [{ ...line, i: 'swsh7-218', n: 'Rayquaza VMAX', no: '218' }],
          ca: 0,
          cb: 50,
        },
        giveTotal: 1000,
        getTotal: 1050,
      })
      .expect(201);
    const token: string = created.body.data.trade.shareToken;
    expect(tokenBits(token)).toBeGreaterThanOrEqual(128);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);

    const res = await request(app).get(`/api/trades/public/${token}`).expect(200);
    // The trade's id and token are random, so a text check could find '185000' in them by
    // chance. Their values are left out of this check; every other field is in it.
    const { id: _id, shareToken: _token, ...shown } = res.body.data.trade;
    const body = JSON.stringify({ ...res.body, data: { ...res.body.data, trade: shown } });
    expect(body).not.toContain('185000');
    expect(body).not.toContain('cousin');
    expect(body).not.toContain(alice.email);
    const keys = keysDeep(res.body.data.trade.payload);
    for (const key of keys) {
      expect([
        'v',
        'g',
        't',
        'a',
        'b',
        'ca',
        'cb',
        'i',
        'u',
        'n',
        's',
        'si',
        'no',
        'img',
        'r',
        'q',
        'p',
        'o',
      ]).toContain(key);
    }
    expect(Object.keys(res.body.data.trade)).not.toContain('userId');
    const stored = await getDbRow<{ payload_json: string }>(
      getDb(),
      'SELECT payload_json FROM trades WHERE share_token = ?',
      [token]
    );
    expect(stored?.payload_json).not.toContain('cousin');
  });

  it('refuses a script URL as a card image', async () => {
    await request(app)
      .post('/api/trades')
      .set(alice.auth)
      .send({
        game: 'pokemon',
        payload: {
          v: 1,
          g: 'pokemon',
          a: [{ ...line, img: 'javascript:alert(1)' }],
          b: [],
          ca: 0,
          cb: 0,
        },
        giveTotal: 0,
        getTotal: 0,
      })
      .expect(400);
  });

  it('gives every trade its own token, answers 404 for unknown tokens and stops resolving once deleted', async () => {
    const make = () =>
      request(app)
        .post('/api/trades')
        .set(alice.auth)
        .send({
          game: 'pokemon',
          payload: { v: 1, g: 'pokemon', a: [], b: [], ca: 0, cb: 0 },
          giveTotal: 0,
          getTotal: 0,
        })
        .expect(201);
    const one = (await make()).body.data.trade;
    const two = (await make()).body.data.trade;
    expect(one.shareToken).not.toBe(two.shareToken);
    // One character off. The last character is random, so it is changed to one it is not.
    const last = one.shareToken.slice(-1);
    const unknown = `${one.shareToken.slice(0, -1)}${last === 'x' ? 'y' : 'x'}`;
    expect(unknown).not.toBe(one.shareToken);
    await request(app).get(`/api/trades/public/${unknown}`).expect(404);
    await request(app).delete(`/api/trades/${one.id}`).set(alice.auth).expect(200);
    await request(app).get(`/api/trades/public/${one.shareToken}`).expect(404);
    await request(app).get(`/api/trades/public/${two.shareToken}`).expect(200);
  });
});

describe('Card Show seller-offer links', () => {
  const reference = { unitCents: 6000, receipt: null, unknownReason: null };

  async function offerLink() {
    await request(app)
      .put('/api/show/sessions/share-show')
      .set(alice.auth)
      .send({ name: 'Saturday show', budgetCents: 30000, settings: { offerCeilingCents: 7700 } })
      .expect(200);
    await request(app)
      .put('/api/show/sessions/share-show/stack/item-1')
      .set(alice.auth)
      .send({
        game: 'pokemon',
        cardId: 'swsh7-215',
        cardName: 'Umbreon VMAX',
        condition: 'near-mint',
        quantity: 1,
        askCents: 9100,
        reference,
      })
      .expect(200);
    await request(app)
      .put('/api/show/sessions/share-show/offers/offer-1')
      .set(alice.auth)
      .send({ itemIds: ['item-1'], cashCents: 5300, note: 'my walk-away is 77' })
      .expect(200);
    const shared = await request(app)
      .post('/api/show/sessions/share-show/offers/offer-1/share')
      .set(alice.auth)
      .send({ ttlMinutes: 30 })
      .expect(200);
    return shared.body.data as { token: string; path: string; expiresAt: string };
  }

  it('shows the seller the cards and the offer only: no budget, ceiling, reference, note or account', async () => {
    const { token, path } = await offerLink();
    expect(tokenBits(token)).toBeGreaterThanOrEqual(256);
    expect(path).toBe(`/show/offer/${token}`);
    const res = await request(app).get(`/api/show/offer/${token}`).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(show.unexpectedSellerKeys(res.body.data)).toEqual([]);
    const body = JSON.stringify(res.body);
    for (const secret of [
      '30000',
      '7700',
      '6000',
      '9100',
      'walk-away',
      alice.email,
      alice.username,
    ]) {
      expect(body).not.toContain(secret);
    }
    expect(res.body.data.offer.cashCents).toBe(5300);
    // Stored as a hash: the database never holds a usable link.
    const row = await getDbRow<{ n: number }>(
      getDb(),
      'SELECT COUNT(*) AS n FROM show_offer_shares WHERE token_hash = ?',
      [token]
    );
    expect(row?.n).toBe(0);
  });

  it('answers the same 404 for a revoked, an expired and a made-up link', async () => {
    const first = await offerLink();
    await request(app)
      .delete('/api/show/sessions/share-show/offers/offer-1/share')
      .set(alice.auth)
      .expect(200);
    const revoked = await request(app).get(`/api/show/offer/${first.token}`).expect(404);

    const second = await offerLink();
    await runDb(
      getDb(),
      `UPDATE show_offer_shares SET expires_at = '2000-01-01T00:00:00.000Z' WHERE revoked_at IS NULL`
    );
    const expired = await request(app).get(`/api/show/offer/${second.token}`).expect(404);
    const madeUp = await request(app)
      .get(`/api/show/offer/${'A'.repeat(43)}`)
      .expect(404);
    expect(revoked.body).toEqual(madeUp.body);
    expect(expired.body).toEqual(madeUp.body);
  });
});

describe('binder preview links', () => {
  it('shows cards and layout without budget, prices or notes, and stops when sharing is turned off', async () => {
    const created = await request(app)
      .post('/api/binders')
      .set(alice.auth)
      .send({
        name: 'Night page',
        pages: 1,
        slotsPerPage: 9,
        budgetCents: 424242,
        slots: [
          {
            pageNumber: 1,
            slotPosition: 0,
            cardId: 'swsh7-215',
            marketPriceCents: 135791,
            notes: 'paid 1800 at the show',
            cardSnapshot: JSON.stringify({
              name: 'Umbreon VMAX',
              number: '215',
              setName: 'Evolving Skies',
            }),
          },
        ],
      })
      .expect(201);
    const id = created.body.binder.id;
    const shared = await request(app)
      .post(`/api/binders/albums/${id}/share`)
      .set(alice.auth)
      .expect(200);
    const token: string =
      shared.body.token ?? shared.body.data?.token ?? shared.body.binder?.shareToken;
    expect(typeof token).toBe('string');
    expect(tokenBits(token)).toBeGreaterThanOrEqual(128);

    const res = await request(app).get(`/api/binders/shared/${token}`).expect(200);
    const body = JSON.stringify(res.body);
    for (const secret of ['424242', '135791', 'paid 1800', alice.email, alice.username]) {
      expect(body).not.toContain(secret);
    }
    expect(body).toContain('Umbreon VMAX');

    await request(app).delete(`/api/binders/albums/${id}/share`).set(alice.auth).expect(200);
    await request(app).get(`/api/binders/shared/${token}`).expect(404);
  });
});
