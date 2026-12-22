/**
 * Alerts end to end on a throwaway SQLite database: the migration, the
 * service, the engine and the routes, driven by a fake clock. Prices come from
 * the real shared quote resolver under the `alerts` policy, fed with
 * hand-written observations, so "stale" and "carried forward" mean exactly
 * what they mean in production. Email goes to the isolated mail sink.
 */
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import sqlite3 from 'sqlite3';
import { pricing } from '@tcgtracker/shared';
import { alertsMigrations } from '../../db/migrationModules/alerts';
import { AlertService } from '../../services/alertService';
import { createAlertsRouter } from '../../routes/alerts';
import { readSunkMail } from '../../isolated/mailSink';
import { allDbRows, runDb } from '../../utils/dbAsync';
import { createAlertSource, type QuoteReader } from '../observations';
import type { MailSender } from '../engine';

jest.mock('../../middleware/auth', () => ({
  // Signed-in user from a test header; the real middleware verifies a JWT.
  authenticate: (
    req: { headers: Record<string, string | undefined>; user?: unknown },
    res: { status: (code: number) => { json: (body: unknown) => void } },
    next: () => void
  ) => {
    const id = Number(req.headers['x-test-user']);
    if (!id) return res.status(401).json({ error: 'No token provided' });
    req.user = { id, email: `user${id}@example.test`, username: `user${id}` };
    return next();
  },
}));

const ALICE = 1;
const BOB = 2;

const CHARIZARD: pricing.LegacyCardContext = {
  game: 'pokemon',
  language: 'en',
  setId: 'sv3pt5',
  setName: '151',
  catalogId: 'sv3pt5-199',
  name: 'Charizard ex',
  number: '199/165',
};
const CARDS: Record<string, pricing.LegacyCardContext> = { [CHARIZARD.catalogId]: CHARIZARD };

const NEAR_MINT = { kind: 'raw', condition: 'near_mint' } as const;

interface Harness {
  db: sqlite3.Database;
  service: AlertService;
  app: express.Express;
  /** Sets the market: a fresh TCGplayer market mark for the print, read on `day`. */
  mark: (day: string, dollars: string, extra?: { observedDay?: string }) => void;
  /** A provider correction: the row for `day` is withdrawn. */
  unmark: (day: string) => void;
  at: (instant: string) => void;
  advance: (ms: number) => void;
  events: (
    userId?: number
  ) => Promise<Array<{ id: number; user_id: number; payload_json: string }>>;
}

let storageDir: string;
const savedEnv = { isolated: process.env.TCG_ISOLATED, storage: process.env.TCG_ISOLATED_STORAGE };

beforeAll(() => {
  storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-test-'));
  process.env.TCG_ISOLATED = '1';
  process.env.TCG_ISOLATED_STORAGE = storageDir;
});

afterAll(() => {
  if (savedEnv.isolated == null) delete process.env.TCG_ISOLATED;
  else process.env.TCG_ISOLATED = savedEnv.isolated;
  if (savedEnv.storage == null) delete process.env.TCG_ISOLATED_STORAGE;
  else process.env.TCG_ISOLATED_STORAGE = savedEnv.storage;
  fs.rmSync(storageDir, { recursive: true, force: true });
});

async function harness(options: { mail?: MailSender } = {}): Promise<Harness> {
  const mailDir = path.join(storageDir, 'mail');
  fs.rmSync(mailDir, { recursive: true, force: true });

  const db = new sqlite3.Database(':memory:');
  await runDb(db, 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL)');
  await runDb(
    db,
    `INSERT INTO users (id, email) VALUES (1, 'alice@example.test'), (2, 'bob@example.test')`
  );
  await alertsMigrations[0].up(db);

  let now = Date.parse('2026-12-01T20:00:00Z');
  const observations: pricing.PriceObservation[] = [];

  const quote: QuoteReader = async (query, clock) => {
    const card = CARDS[query.cardId];
    if (!card) return null;
    const identity = pricing.legacyIdentity(card, query.finish ?? 'holofoil', NEAR_MINT);
    const resolved = pricing.resolveQuote(
      { identity, purpose: query.purpose, cutoff: clock.now().toISOString(), currency: 'USD' },
      observations.filter((row) => row.identity.card.catalogId === query.cardId)
    );
    return {
      cardId: query.cardId,
      game: query.game,
      finishDefaulted: query.finish == null,
      finishes: [],
      quote: resolved,
      receipt: pricing.buildReceipt(resolved),
    };
  };

  const service = new AlertService(db, {
    now: () => new Date(now),
    source: createAlertSource({ quote, search: async () => ({ ids: [], truncated: false }) }),
    ...(options.mail ? { mail: options.mail } : {}),
  });
  await service.init();

  const app = express();
  app.use(express.json());
  app.use('/api/alerts', createAlertsRouter(service, { allowExplicitRun: true }));

  return {
    db,
    service,
    app,
    mark: (day, dollars, extra = {}) => {
      const identity = pricing.legacyIdentity(CHARIZARD, 'holofoil', NEAR_MINT);
      const observedDay = extra.observedDay ?? day;
      observations.push({
        id: `test:tcgcsv:${CHARIZARD.catalogId}:holofoil:${day}:market_mark`,
        sourceKey: 'tcgcsv',
        identity,
        kind: 'market_mark',
        amount: pricing.moneyFromDecimal(dollars, 'USD'),
        preConverted: null,
        marketplace: 'tcgplayer',
        feed: 'tcgcsv',
        feedClass: 'direct',
        asOfDay: day,
        observedAt: observedDay,
        firstAvailableAt: null,
        valueSinceDay: null,
        ingestionRun: null,
        sample: null,
        flags: { ...pricing.DEFAULT_OBSERVATION_FLAGS, carriedForward: observedDay !== day },
        provider: null,
      });
    },
    unmark: (day) => {
      const index = observations.findIndex((row) => row.asOfDay === day);
      if (index >= 0) observations.splice(index, 1);
    },
    at: (instant) => {
      now = Date.parse(instant);
    },
    advance: (ms) => {
      now += ms;
    },
    events: (userId) =>
      allDbRows(
        db,
        `SELECT id, user_id, payload_json FROM alert_events
          WHERE (? IS NULL OR user_id = ?) ORDER BY id`,
        [userId ?? null, userId ?? null]
      ),
  };
}

const above100 = {
  cardId: CHARIZARD.catalogId,
  cardName: 'Charizard ex',
  kind: 'above' as const,
  thresholdCents: 10_000,
};

describe('alerts on the shared quote contract', () => {
  it('a stale or carried-forward price never fires, even when it is past the line', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const { alert } = await h.service.createAlert(ALICE, above100);
    expect(alert.status?.phase).toBe('armed');

    // A $150 reading lands on the 2nd, but nothing evaluates until the 10th: by then it is stale.
    h.mark('2026-12-02', '150.00');
    h.at('2026-12-10T20:00:00Z');
    await h.service.evaluate();
    // The feed copies the old value onto the 10th: a carried-forward row is not an observation either.
    h.mark('2026-12-10', '150.00', { observedDay: '2026-12-02' });
    await h.service.evaluate();
    expect(await h.events()).toHaveLength(0);

    const [view] = await h.service.getAlertsByUser(ALICE);
    expect(view.status?.lastReason).toMatch(/^(stale|carried_forward)/);
    // The previous eligible observation is still the $90 one.
    expect(view.status?.previous?.value).toBe(9_000);

    // A fresh $95 the next day is compared with $90: no crossing happened.
    h.mark('2026-12-11', '95.00');
    h.at('2026-12-11T20:00:00Z');
    await h.service.evaluate();
    expect(await h.events()).toHaveLength(0);
  });

  it('one true crossing stores exactly one event, one in-app delivery and one email', async () => {
    const h = await harness();
    await h.service.setPreferences(ALICE, { emailEnabled: true });
    h.mark('2026-12-01', '90.00');
    await h.service.createAlert(ALICE, above100);

    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    const first = await h.service.evaluate();
    expect(first.evaluation.fired).toBe(1);
    expect(first.delivery.sent).toBe(1);

    // The same reading refreshed three times, then a higher one the next day.
    for (let i = 0; i < 3; i += 1) {
      h.advance(60 * 60_000);
      await h.service.evaluate();
    }
    h.mark('2026-12-03', '125.00');
    h.at('2026-12-03T20:00:00Z');
    await h.service.evaluate();

    const events = await h.events();
    expect(events).toHaveLength(1);
    const payload = JSON.parse(events[0].payload_json);
    expect(payload.firedAt).toBe('2026-12-02T20:00:00.000Z');
    expect(payload.observation).toMatchObject({ value: 12_000, observedDay: '2026-12-02' });
    expect(payload.previous).toMatchObject({ value: 9_000, observedDay: '2026-12-01' });
    expect(payload.observation.basis).toContain('Alert policy');
    expect(payload.observation.traceRef).toEqual(expect.any(String));

    const deliveries = await h.service.getDeliveries(ALICE);
    expect(deliveries.map((d) => [d.channel, d.status, d.attempts]).sort()).toEqual([
      ['email', 'sent', 1],
      ['in_app', 'sent', 1],
    ]);
    const mail = readSunkMail();
    expect(mail).toHaveLength(1);
    expect(mail[0].to).toBe('alice@example.test');
    expect(mail[0].text).toContain('Previous eligible observation: $90.00 on 2026-12-01');
  });

  it('rearms after the price recovers, and the next crossing fires again', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    await h.service.createAlert(ALICE, above100);
    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    await h.service.evaluate();

    h.mark('2026-12-03', '95.00');
    h.at('2026-12-03T20:00:00Z');
    await h.service.evaluate();
    let [view] = await h.service.getAlertsByUser(ALICE);
    expect(view.status?.lastReason).toBe('rearmed');

    h.mark('2026-12-04', '110.00');
    h.at('2026-12-04T20:00:00Z');
    await h.service.evaluate();
    const events = await h.events();
    expect(events).toHaveLength(2);
    expect(JSON.parse(events[1].payload_json).previous.value).toBe(9_500);
    [view] = await h.service.getAlertsByUser(ALICE);
    expect(view.status?.phase).toBe('fired');
  });

  it('a threshold edit does not fire by itself; the next real crossing of the new line does', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const { alert } = await h.service.createAlert(ALICE, above100);

    const edited = await h.service.updateAlert(ALICE, alert.id, { thresholdCents: 8_000 });
    expect(edited?.rule_version).toBe(2);
    expect(edited?.status?.metWithoutCrossing).toBe(true);
    expect(await h.events()).toHaveLength(0);

    h.mark('2026-12-02', '70.00');
    h.at('2026-12-02T20:00:00Z');
    await h.service.evaluate();
    h.mark('2026-12-03', '85.00');
    h.at('2026-12-03T20:00:00Z');
    await h.service.evaluate();

    const events = await h.events();
    expect(events).toHaveLength(1);
    const payload = JSON.parse(events[0].payload_json);
    expect(payload.rule).toMatchObject({ version: 2, thresholdCents: 8_000 });
    expect(payload.rule.description).toBe('Rises to $80.00 or more');
  });

  it('catch-up after a week of downtime gives one event per alert, not one per day', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    await h.service.createAlert(ALICE, above100);
    // The price whipsaws all week while nothing runs.
    const week = ['120.00', '90.00', '130.00', '85.00', '140.00', '90.00', '150.00'];
    week.forEach((dollars, index) => h.mark(`2026-12-0${index + 2}`, dollars));
    h.at('2026-12-08T20:00:00Z');
    await h.service.evaluate();
    await h.service.evaluate();

    const events = await h.events();
    expect(events).toHaveLength(1);
    const payload = JSON.parse(events[0].payload_json);
    expect(payload.previous).toMatchObject({ value: 9_000, observedDay: '2026-12-01' });
    expect(payload.observation).toMatchObject({ value: 15_000, observedDay: '2026-12-08' });
  });

  it('a device away for a week finds one inbox line per alert, with the crossings folded in', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const { alert } = await h.service.createAlert(ALICE, { ...above100, cooldownMinutes: 0 });
    // The server keeps evaluating daily while the phone is offline.
    const week = ['120.00', '90.00', '130.00', '85.00', '140.00', '90.00', '150.00'];
    for (const [index, dollars] of week.entries()) {
      const day = `2026-12-0${index + 2}`;
      h.mark(day, dollars);
      h.at(`${day}T20:00:00Z`);
      await h.service.evaluate();
    }
    expect(await h.events(ALICE)).toHaveLength(4);

    const inbox = await h.service.getInbox(ALICE);
    expect(inbox.unreadCount).toBe(1);
    expect(inbox.unreadEvents).toBe(4);
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({ alertId: alert.id, earlierUnread: 3 });
    expect(inbox.items[0].payload.observation.value).toBe(15_000);

    expect(await h.service.markRead(ALICE, { eventId: inbox.items[0].eventId })).toBe(4);
    const after = await h.service.getInbox(ALICE);
    expect(after.unreadCount).toBe(0);
    expect(after.items).toHaveLength(4);
  });

  it('two users never see, read or change each other’s alerts', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const { alert: aliceAlert } = await h.service.createAlert(ALICE, above100);
    const { alert: bobAlert } = await h.service.createAlert(BOB, {
      ...above100,
      thresholdCents: 11_000,
    });
    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    await h.service.evaluate({ userId: ALICE });

    // Only Alice's alert was evaluated by her explicit run.
    expect((await h.events(ALICE)).length).toBe(1);
    expect((await h.events(BOB)).length).toBe(0);
    await h.service.evaluate();
    expect((await h.events(BOB)).length).toBe(1);

    const aliceInbox = await h.service.getInbox(ALICE);
    const bobInbox = await h.service.getInbox(BOB);
    expect(aliceInbox.items.map((item) => item.alertId)).toEqual([aliceAlert.id]);
    expect(bobInbox.items.map((item) => item.alertId)).toEqual([bobAlert.id]);

    // Bob cannot mark, edit, pause or delete Alice's alert.
    expect(await h.service.markRead(BOB, { eventId: aliceInbox.items[0].eventId })).toBe(0);
    expect(await h.service.updateAlert(BOB, aliceAlert.id, { thresholdCents: 1 })).toBeNull();
    expect(await h.service.toggleAlert(aliceAlert.id, BOB, false)).toBe(false);
    expect(await h.service.deleteAlert(aliceAlert.id, BOB)).toBe(false);
    expect((await h.service.getInbox(ALICE)).unreadCount).toBe(1);

    // The same through the API.
    const asBob = (req: request.Test) => req.set('x-test-user', String(BOB));
    const list = await asBob(request(h.app).get('/api/alerts'));
    expect(list.status).toBe(200);
    expect(list.body.alerts.map((a: { id: number }) => a.id)).toEqual([bobAlert.id]);
    expect((await asBob(request(h.app).delete(`/api/alerts/${aliceAlert.id}`))).status).toBe(404);
    expect(
      (
        await asBob(
          request(h.app).patch(`/api/alerts/${aliceAlert.id}`).send({ thresholdCents: 5 })
        )
      ).status
    ).toBe(404);
    const inbox = await asBob(request(h.app).get('/api/alerts/inbox'));
    expect(inbox.body.items.map((item: { alertId: number }) => item.alertId)).toEqual([
      bobAlert.id,
    ]);
    const read = await asBob(
      request(h.app).post('/api/alerts/inbox/read').send({ eventId: aliceInbox.items[0].eventId })
    );
    expect(read.body.marked).toBe(0);
    expect((await h.service.getInbox(ALICE)).unreadCount).toBe(1);
  });
});

describe('alerts API', () => {
  it('creates in one step, refuses rules it cannot evaluate, and is idempotent', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const asAlice = (req: request.Test) => req.set('x-test-user', String(ALICE));

    expect((await request(h.app).get('/api/alerts')).status).toBe(401);

    const created = await asAlice(request(h.app).post('/api/alerts').send(above100));
    expect(created.status).toBe(201);
    expect(created.body.alert).toMatchObject({
      kind: 'above',
      threshold_cents: 10_000,
      description: 'Rises to $100.00 or more',
      status: { phase: 'armed', previous: { value: 9_000, observedDay: '2026-12-01' } },
    });
    const again = await asAlice(request(h.app).post('/api/alerts').send(above100));
    expect(again.status).toBe(200);
    expect(again.body.alert.id).toBe(created.body.alert.id);

    // A legacy client: dollars and a condition.
    const legacy = await asAlice(
      request(h.app).post('/api/alerts').send({
        cardId: CHARIZARD.catalogId,
        cardName: 'Charizard ex',
        targetPrice: 80.5,
        condition: 'below',
      })
    );
    expect(legacy.status).toBe(201);
    expect(legacy.body.alert).toMatchObject({ kind: 'below', threshold_cents: 8_050 });

    const volume = await asAlice(
      request(h.app)
        .post('/api/alerts')
        .send({ cardId: CHARIZARD.catalogId, cardName: 'Charizard ex', alertType: 'volume_drop' })
    );
    expect(volume.status).toBe(400);
    const landed = await asAlice(
      request(h.app).post('/api/alerts').send({
        cardId: CHARIZARD.catalogId,
        cardName: 'Charizard ex',
        kind: 'landed_ask',
        thresholdCents: 9_000,
      })
    );
    expect(landed.status).toBe(400);
    expect(landed.body.error).toMatch(/shipping/i);

    expect((await asAlice(request(h.app).delete('/api/alerts/abc'))).status).toBe(400);
    const paused = await asAlice(
      request(h.app).put(`/api/alerts/${created.body.alert.id}/toggle`).send({ isActive: false })
    );
    expect(paused.status).toBe(200);

    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    const run = await asAlice(request(h.app).post('/api/alerts/evaluate'));
    expect(run.status).toBe(200);
    // The paused alert stays quiet; the active "below $80.50" alert is not met.
    expect(run.body.evaluation).toMatchObject({ evaluated: 1, fired: 0 });

    const prefs = await asAlice(
      request(h.app).put('/api/alerts/preferences').send({ emailEnabled: true })
    );
    expect(prefs.body).toEqual({ emailEnabled: true, emailAvailable: true });
    const ledger = await asAlice(request(h.app).get('/api/alerts/deliveries'));
    expect(ledger.body.deliveries).toEqual([]);
  });

  it('keeps the explicit run off unless the router allows it', async () => {
    const h = await harness();
    const app = express();
    app.use(express.json());
    app.use('/api/alerts', createAlertsRouter(h.service, { allowExplicitRun: false }));
    const res = await request(app).post('/api/alerts/evaluate').set('x-test-user', '1');
    expect(res.status).toBe(404);
  });
});

describe('alerts under corrections, pauses and failing mail', () => {
  it('a correction that withdraws the newest row never swallows the next real crossing', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    await h.service.createAlert(ALICE, above100);
    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    await h.service.evaluate();
    expect(await h.events()).toHaveLength(1);

    // The provider withdraws the $120 row: the newest eligible price is the $90 one again.
    h.unmark('2026-12-02');
    h.at('2026-12-02T22:00:00Z');
    await h.service.evaluate();
    let [view] = await h.service.getAlertsByUser(ALICE);
    expect(view.status).toMatchObject({ phase: 'armed', lastReason: 'rearmed' });

    // A new crossing from the same $90 observation is a new event, not a repeat of the first.
    h.mark('2026-12-03', '130.00');
    h.at('2026-12-03T20:00:00Z');
    await h.service.evaluate();
    const events = await h.events();
    expect(events).toHaveLength(2);
    expect(JSON.parse(events[1].payload_json)).toMatchObject({
      observation: { value: 13_000, observedDay: '2026-12-03' },
      previous: { value: 9_000, observedDay: '2026-12-01' },
    });
    [view] = await h.service.getAlertsByUser(ALICE);
    expect(view.status?.phase).toBe('fired');
  });

  it('pause, correction and resume: the next crossing still fires exactly once', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const { alert } = await h.service.createAlert(ALICE, above100);
    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    await h.service.evaluate();

    expect(await h.service.toggleAlert(alert.id, ALICE, false)).toBe(true);
    h.unmark('2026-12-02');
    h.at('2026-12-02T22:00:00Z');
    // Nothing is evaluated while paused.
    expect((await h.service.evaluate()).evaluation.evaluated).toBe(0);
    expect(await h.service.toggleAlert(alert.id, ALICE, true)).toBe(true);

    h.mark('2026-12-03', '130.00');
    h.at('2026-12-03T20:00:00Z');
    await h.service.evaluate();
    await h.service.evaluate();
    expect(await h.events()).toHaveLength(2);
  });

  it('asking again for a paused rule resumes it instead of returning a silent copy', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const { alert } = await h.service.createAlert(ALICE, above100);
    await h.service.toggleAlert(alert.id, ALICE, false);

    const again = await request(h.app)
      .post('/api/alerts')
      .set('x-test-user', String(ALICE))
      .send(above100);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: false, resumed: true });
    expect(again.body.alert).toMatchObject({ id: alert.id, is_active: true });
    expect(again.body.alert.status).toMatchObject({ phase: 'armed' });

    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    expect((await h.service.evaluate()).evaluation.fired).toBe(1);
    // An active identical rule is reused as it is.
    const third = await h.service.createAlert(ALICE, above100);
    expect(third).toMatchObject({ created: false, resumed: false });
  });

  it('the same card id under the other game is a separate alert on a separate print', async () => {
    const h = await harness();
    h.mark('2026-12-01', '90.00');
    const pokemon = await h.service.createAlert(ALICE, above100);
    const onepiece = await h.service.createAlert(ALICE, { ...above100, game: 'onepiece' });
    expect(onepiece.created).toBe(true);
    expect(onepiece.alert.id).not.toBe(pokemon.alert.id);
    expect(onepiece.alert.game).toBe('onepiece');
    // A print with another finish is another alert too.
    const reverse = await h.service.createAlert(ALICE, { ...above100, finish: 'reverseHolofoil' });
    expect(reverse.created).toBe(true);
  });

  it('a failing mail service is retried with a growing delay, then recorded as failed, once', async () => {
    const attempts: string[] = [];
    const h = await harness({
      mail: async (message) => {
        attempts.push(message.to);
        throw new Error('mail relay refused the connection');
      },
    });
    await h.service.setPreferences(ALICE, { emailEnabled: true });
    h.mark('2026-12-01', '90.00');
    await h.service.createAlert(ALICE, above100);
    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    const first = await h.service.evaluate();
    expect(first.evaluation.fired).toBe(1);
    expect(first.delivery).toEqual({ sent: 0, retrying: 1, failed: 0, cancelled: 0 });

    // Not due yet: no second attempt inside the 5-minute delay.
    h.advance(4 * 60_000);
    expect((await h.service.deliver()).retrying).toBe(0);
    expect(attempts).toHaveLength(1);

    // 5, 10, 20, 40 minutes: attempts two to five, the last one recorded as failed.
    for (const minutes of [5, 10, 20, 40]) {
      h.advance(minutes * 60_000);
      await h.service.deliver();
    }
    expect(attempts).toHaveLength(5);
    h.advance(24 * 60 * 60_000);
    await h.service.deliver();
    expect(attempts).toHaveLength(5);

    const ledger = await h.service.getDeliveries(ALICE);
    const email = ledger.find((row) => row.channel === 'email');
    expect(email).toMatchObject({
      status: 'failed',
      attempts: 5,
      lastError: 'mail relay refused the connection',
    });
    // The in-app delivery stands regardless, and there is still one event.
    expect(ledger.find((row) => row.channel === 'in_app')).toMatchObject({ status: 'sent' });
    expect(await h.events()).toHaveLength(1);
  });

  it('turning email off before a retry cancels the pending email instead of sending it', async () => {
    let calls = 0;
    const h = await harness({
      mail: async () => {
        calls += 1;
        // The first attempt fails; any later one would succeed.
        return calls > 1;
      },
    });
    await h.service.setPreferences(ALICE, { emailEnabled: true });
    h.mark('2026-12-01', '90.00');
    await h.service.createAlert(ALICE, above100);
    h.mark('2026-12-02', '120.00');
    h.at('2026-12-02T20:00:00Z');
    expect((await h.service.evaluate()).delivery.retrying).toBe(1);

    await h.service.setPreferences(ALICE, { emailEnabled: false });
    h.advance(6 * 60_000);
    expect(await h.service.deliver()).toEqual({ sent: 0, retrying: 0, failed: 0, cancelled: 1 });
    expect(calls).toBe(1);
    const email = (await h.service.getDeliveries(ALICE)).find((row) => row.channel === 'email');
    expect(email).toMatchObject({ status: 'cancelled', lastError: 'email alerts turned off' });
  });
});

describe('alerts stored before alerts had a game', () => {
  it('relabels One Piece card ids once and leaves every other alert alone', async () => {
    const db = new sqlite3.Database(':memory:');
    await alertsMigrations[0].up(db);
    const add = (cardId: string, game: string) =>
      runDb(
        db,
        `INSERT INTO price_alerts (user_id, card_id, card_name, target_price, condition, game)
         VALUES (1, ?, 'Card', 5, 'below', ?)`,
        [cardId, game]
      );
    await add('OP05-119', 'pokemon');
    await add('OP-05::OP05-119_p1::Monkey.D.Luffy', 'pokemon');
    await add('P-001', 'pokemon');
    await add('sv3pt5-199', 'pokemon');
    await add('pop5-17', 'pokemon');
    await add('ST10-005', 'onepiece');

    const relabel = alertsMigrations.find((m) => m.id === 181);
    await relabel?.up(db);
    await relabel?.up(db);

    const rows = await allDbRows<{ card_id: string; game: string; target_price: number }>(
      db,
      'SELECT card_id, game, target_price FROM price_alerts ORDER BY id'
    );
    expect(rows.map((row) => [row.card_id, row.game])).toEqual([
      ['OP05-119', 'onepiece'],
      ['OP-05::OP05-119_p1::Monkey.D.Luffy', 'onepiece'],
      ['P-001', 'onepiece'],
      ['sv3pt5-199', 'pokemon'],
      ['pop5-17', 'pokemon'],
      ['ST10-005', 'onepiece'],
    ]);
    expect(rows.every((row) => row.target_price === 5)).toBe(true);
    await new Promise<void>((resolve) => db.close(() => resolve()));
  });
});
