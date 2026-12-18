import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { getDb, initializeDatabase } from '../../db/database';
import { runMigrations } from '../../db/migrations';
import { env } from '../../config/env';
import { runDb } from '../../utils/dbAsync';
import { BinderService } from '../../services/binderService';
import { createPlannerRouter } from '../routes';
import { loadCatalogRows, resetVocabularyCache } from '../catalog';
import type { PlannedPocket, PlanResult } from '../types';

/**
 * The brief's planner story against in-memory SQLite and the real quote
 * resolver: a $75 nine-pocket dark-blue page with a locked centre, three
 * owned slots, no duplicates and a missing-price candidate. Every subtotal is
 * checked against the seeded prices (not the planner's own arithmetic), then
 * on save and again on reload. The cards and prices are invented.
 */

const CLOCK = { now: () => new Date('2026-12-18T15:00:00.000Z') };
const DAYS = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];

type Row = { n: number; name: string; type: string; rarity: string; cents: number | null };
const CARDS: Row[] = [
  { n: 1, name: 'Tidal Lapras', type: 'Water', rarity: 'Rare Holo', cents: 1850 },
  { n: 2, name: 'Azure Vaporeon', type: 'Water', rarity: 'Rare Holo V', cents: 2400 },
  { n: 3, name: 'Abyss Kyogre', type: 'Water', rarity: 'Rare Secret', cents: 4000 },
  { n: 4, name: 'Reef Wailord', type: 'Water', rarity: 'Rare', cents: 650 },
  { n: 5, name: 'Glacier Glaceon', type: 'Water', rarity: 'Rare Ultra', cents: 2900 },
  { n: 6, name: 'Pearl Lanturn', type: 'Water', rarity: 'Uncommon', cents: 120 },
  { n: 7, name: 'Harbor Golduck', type: 'Water', rarity: 'Common', cents: 45 },
  { n: 8, name: 'Sea Gyarados', type: 'Water', rarity: 'Rare Holo VMAX', cents: 1500 },
  { n: 11, name: 'Night Umbreon', type: 'Darkness', rarity: 'Rare Holo V', cents: 3200 },
  { n: 12, name: 'Dusk Absol', type: 'Darkness', rarity: 'Rare Holo', cents: 900 },
  { n: 13, name: 'Gloom Darkrai', type: 'Darkness', rarity: 'Rare Ultra', cents: 3500 },
  { n: 14, name: 'Shade Sneasel', type: 'Darkness', rarity: 'Common', cents: 30 },
  { n: 15, name: 'Murk Honchkrow', type: 'Darkness', rarity: 'Uncommon', cents: 95 },
  { n: 16, name: 'Raven Zoroark', type: 'Darkness', rarity: 'Rare Holo', cents: 1100 },
  // The missing-price candidate: themed, desirable, and no price on file.
  { n: 17, name: 'Shadow Lugia', type: 'Darkness', rarity: 'Rare Secret', cents: null },
  { n: 21, name: 'Ember Arcanine', type: 'Fire', rarity: 'Rare Holo', cents: 500 },
  { n: 22, name: 'Blaze Charizard', type: 'Fire', rarity: 'Rare Secret', cents: 9000 },
];
const id = (n: number) => `tst1-${n}`;
const PRICE = new Map(CARDS.map((c) => [id(c.n), c.cents]));
const OWNED = [
  { lotId: 'lot-a', n: 11 },
  { lotId: 'lot-b', n: 2 },
  { lotId: 'lot-c', n: 12 },
];
const CENTRE = id(1);
const MISSING = id(17);

let app: express.Express;
let auth: { Authorization: string };
let userId: number;

async function seed() {
  const db = getDb();
  for (const card of CARDS) {
    await runDb(
      db,
      `INSERT INTO catalog_cards (cardId, cardName, setId, setName, cardNumber, rarity, types, language, imageSmall)
       VALUES (?, ?, 'tst1', 'Test Tides', ?, ?, ?, 'en', NULL)`,
      [id(card.n), card.name, String(card.n), card.rarity, JSON.stringify([card.type])]
    );
    const uid = `tst1|${card.n}|${card.name.toLowerCase().replace(/\s/g, '')}|holofoil`;
    await runDb(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey, language)
       VALUES (?, ?, 'tst1', 'Test Tides', ?, ?, 'holofoil', 'en')`,
      [id(card.n), card.name, String(card.n), uid]
    );
    if (card.cents == null) continue;
    for (const day of DAYS) {
      await runDb(
        db,
        `INSERT INTO price_history (uniqueIdentifier, date, source, productId, price, subTypeName, lowPrice, highPrice, marketPrice)
         VALUES (?, ?, 'tcgcsv', 9000, ?, 'Holofoil', ?, ?, ?)`,
        [uid, day, card.cents / 100, card.cents / 100, card.cents / 100, card.cents / 100]
      );
    }
  }
  for (const day of DAYS) {
    await runDb(
      db,
      `INSERT INTO sync_runs (runType, runDate, status, completedAt) VALUES ('price_update', ?, 'completed', ?)`,
      [day, `${day} 07:00:00`]
    );
  }
  const { lastID } = await runDb(
    db,
    'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
    ['planner', 'planner@collectors.test', 'not-a-real-hash']
  );
  userId = lastID;
  auth = {
    Authorization: `Bearer ${jwt.sign({ id: lastID, email: 'planner@collectors.test', username: 'planner' }, env.jwt.secret, { expiresIn: '1h' })}`,
  };
  for (const lot of OWNED) {
    const card = CARDS.find((c) => c.n === lot.n) as Row;
    await runDb(
      db,
      `INSERT INTO vault_lots (user_id, lot_id, game, card_id, card_name, variant, condition, quantity,
         cost_state, cost_unit_cents, origin, game_source, version, created_version, created_at, updated_at)
       VALUES (?, ?, 'pokemon', ?, ?, 'holofoil', 'near_mint', 1, 'known', 1000, 'device', 'explicit', 1, 1, ?, ?)`,
      [lastID, lot.lotId, id(lot.n), card.name, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z']
    );
  }
}

function independentSubtotals(pockets: PlannedPocket[]) {
  let purchase = 0;
  let owned = 0;
  for (const p of pockets) {
    if (p.kind === 'planned') purchase += PRICE.get(p.cardId as string) as number;
    if (p.kind === 'owned') owned += PRICE.get(p.cardId as string) as number;
  }
  return { purchase, owned, page: purchase + owned };
}

async function interpretBrief() {
  const res = await request(app).post('/api/binders/plan/interpret').send({
    prompt:
      'A $75 nine-pocket dark-blue page with a locked centre, no duplicates, use what I own first',
  });
  expect(res.status).toBe(200);
  return res.body.interpretation;
}

async function plan(
  constraints: unknown,
  extra: Record<string, unknown> = {}
): Promise<PlanResult> {
  const res = await request(app)
    .post('/api/binders/plan')
    .set(auth)
    .send({ constraints, ...extra });
  expect(res.status).toBe(200);
  return res.body.plan as PlanResult;
}

beforeAll(async () => {
  // The bootstrap schedules a vacuum and a recurring checkpoint on real
  // timers; left running they keep the test process alive after the run.
  const handle = { ref: () => handle, unref: () => handle };
  const timeout = jest.spyOn(global, 'setTimeout').mockImplementation((() => handle) as never);
  const interval = jest.spyOn(global, 'setInterval').mockImplementation((() => handle) as never);
  try {
    await initializeDatabase();
  } finally {
    timeout.mockRestore();
    interval.mockRestore();
  }
  await runMigrations(getDb());
  await seed();
  resetVocabularyCache();
  app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/binders', createPlannerRouter(new BinderService(getDb(), CLOCK.now), CLOCK));
});

describe('planner: the brief story', () => {
  it('reads the prompt into editable constraints', async () => {
    const interpretation = await interpretBrief();
    expect(interpretation.constraints).toMatchObject({
      game: 'pokemon',
      pockets: 9,
      budgetCents: 7500,
      palette: ['blue', 'dark'],
      duplicates: 'none',
      ownership: 'owned_first',
      missingPrice: 'exclude',
    });
    expect(interpretation.openLocks).toEqual([4]);
    expect(interpretation.items.map((i: { label: string }) => i.label)).toEqual(
      expect.arrayContaining(['Budget $75', '9-pocket page', 'Dark blue', 'Locked centre pocket'])
    );
  });

  it('plans a $75 dark-blue page with a locked centre, three owned slots, no duplicates and a missing price', async () => {
    const interpretation = await interpretBrief();
    const constraints = {
      ...interpretation.constraints,
      pins: [{ pocket: 4, cardId: CENTRE, lotId: null }],
    };
    const result = await plan(constraints);
    const { pockets, subtotals } = result;

    expect(pockets).toHaveLength(9);
    expect(pockets[4]).toMatchObject({
      cardId: CENTRE,
      locked: true,
      kind: 'planned',
      costCents: 1850,
    });
    const owned = pockets.filter((p) => p.kind === 'owned');
    expect(owned.map((p) => p.lotId).sort()).toEqual(['lot-a', 'lot-b', 'lot-c']);
    expect(owned.every((p) => p.costCents === 0)).toBe(true);
    const ids = pockets.filter((p) => p.cardId).map((p) => p.cardId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(MISSING);
    expect(result.excluded).toEqual(
      expect.arrayContaining([
        { cardId: MISSING, name: 'Shadow Lugia', reason: 'No price on file' },
      ])
    );
    // Dark blue: every card is a Water or Darkness print; the fire cards never appear.
    expect(pockets.every((p) => p.colours.includes('blue') || p.colours.includes('dark'))).toBe(
      true
    );

    // Every subtotal against the seeded prices.
    const expected = independentSubtotals(pockets);
    expect(subtotals).toEqual({
      pockets: 9,
      filled: 9,
      empty: 0,
      ownedCount: 3,
      plannedCount: 6,
      lockedCount: 1,
      purchaseCents: expected.purchase,
      purchaseUnknownCount: 0,
      ownedValueCents: 6500,
      ownedUnknownCount: 0,
      lockedCents: 1850,
      pageValueCents: expected.page,
      budgetCents: 7500,
      remainingCents: 7500 - expected.purchase,
    });
    expect(subtotals.purchaseCents).toBeLessThanOrEqual(7500);
    for (const p of pockets) expect(p.priceCents).toBe(PRICE.get(p.cardId as string));
    expect(result.explanation.feasible).toBe(true);
    expect(result.score.objective).toBeGreaterThanOrEqual(result.score.greedyObjective);
    expect(result.basis).toMatchObject({ purpose: 'market_mark', cutoffDay: '2026-12-18' });

    // Save: the server recomputes every subtotal and re-resolves every price.
    const saved = await request(app)
      .post('/api/binders/plans')
      .set(auth)
      .send({ name: 'Midnight tide', prompt: 'dark blue', plan: result });
    expect(saved.status).toBe(201);
    expect(saved.body.verification).toMatchObject({
      subtotalsMatch: true,
      pricesHeld: true,
      checkedPockets: 9,
    });
    expect(saved.body.plan.subtotals).toEqual(subtotals);
    expect(saved.body.plan.basis.cutoffDay).toBe('2026-12-18');
    expect(saved.body.binder.slots.length).toBeGreaterThanOrEqual(6);

    // Reload: same pockets, same subtotals, recomputed and re-resolved again.
    const reloaded = await request(app).get(`/api/binders/plans/${saved.body.plan.id}`).set(auth);
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.plan.pockets).toEqual(pockets);
    expect(reloaded.body.plan.subtotals).toEqual(subtotals);
    expect(reloaded.body.verification).toMatchObject({
      subtotalsMatch: true,
      mismatches: [],
      pricesHeld: true,
      priceMismatches: [],
    });
    expect(reloaded.body.verification.today).toEqual({
      day: '2026-12-18',
      purchaseCents: expected.purchase,
      unknownCount: 0,
    });
    const again = independentSubtotals(reloaded.body.plan.pockets);
    expect(reloaded.body.plan.subtotals.purchaseCents).toBe(again.purchase);
    expect(reloaded.body.plan.subtotals.pageValueCents).toBe(again.page);
  });

  it('refuses a save whose subtotals or prices do not match the pockets', async () => {
    const interpretation = await interpretBrief();
    const result = await plan({
      ...interpretation.constraints,
      pins: [{ pocket: 4, cardId: CENTRE, lotId: null }],
    });
    const wrongTotal = await request(app)
      .post('/api/binders/plans')
      .set(auth)
      .send({
        name: 'x',
        plan: {
          ...result,
          subtotals: { ...result.subtotals, purchaseCents: result.subtotals.purchaseCents + 1 },
        },
      });
    expect(wrongTotal.status).toBe(409);
    expect(wrongTotal.body.code).toBe('subtotals_mismatch');

    const planned = result.pockets.findIndex((p) => p.kind === 'planned' && !p.locked);
    const pockets = result.pockets.map((p, i) =>
      i === planned
        ? { ...p, priceCents: (p.priceCents as number) - 5, costCents: (p.costCents as number) - 5 }
        : p
    );
    const subtotals = {
      ...result.subtotals,
      purchaseCents: result.subtotals.purchaseCents - 5,
      pageValueCents: result.subtotals.pageValueCents - 5,
      remainingCents: (result.subtotals.remainingCents as number) + 5,
    };
    const wrongPrice = await request(app)
      .post('/api/binders/plans')
      .set(auth)
      .send({ name: 'x', plan: { ...result, pockets, subtotals } });
    expect(wrongPrice.status).toBe(409);
    expect(wrongPrice.body.code).toBe('price_changed');
  });

  it('explains a budget that cannot fill the page and computes the minimum budget', async () => {
    const interpretation = await interpretBrief();
    const base = {
      ...interpretation.constraints,
      pins: [{ pocket: 4, cardId: CENTRE, lotId: null }],
    };
    const tight = await plan({ ...base, budgetCents: 2700 });
    expect(tight.explanation.feasible).toBe(false);
    expect(tight.explanation.binding).toBe('budget');
    expect(tight.subtotals.purchaseCents).toBeLessThanOrEqual(2700);
    expect(tight.explanation.emptyPockets.length).toBe(tight.subtotals.empty);
    const raise = tight.explanation.relaxations.find((r) => r.kind === 'budget');
    // Locked centre $18.50 + the cheapest way to fill the other eight pockets:
    // three owned copies ($0) + $0.30 + $0.45 + $0.95 + $1.20 + $6.50.
    expect(raise?.cents).toBe(1850 + 940);
    expect(raise?.label).toBe('Raise the budget by $0.90 to $27.90');
    expect(tight.explanation.message).toBe(
      'Filling the 8 unlocked pockets as cheaply as the rules allow costs $9.40; $8.50 is left in the budget.'
    );

    const enough = await plan({ ...base, budgetCents: 2790 });
    expect(enough.subtotals.filled).toBe(9);
    expect(enough.subtotals.purchaseCents).toBeLessThanOrEqual(2790);
    const oneCentShort = await plan({ ...base, budgetCents: 2789 });
    expect(oneCentShort.subtotals.filled).toBeLessThan(9);
  });

  it('keeps unpriced cards outside the budget only when allowed, and never exceeds it', async () => {
    const interpretation = await interpretBrief();
    const base = {
      ...interpretation.constraints,
      pins: [{ pocket: 4, cardId: CENTRE, lotId: null }],
      budgetCents: 1850,
    };
    const excluded = await plan(base);
    expect(excluded.pockets.map((p) => p.cardId)).not.toContain(MISSING);
    const allowed = await plan({ ...base, missingPrice: 'allow_unbudgeted' });
    const lugia = allowed.pockets.find((p) => p.cardId === MISSING);
    expect(lugia).toMatchObject({ kind: 'planned', priceCents: null, costCents: null });
    expect(allowed.subtotals.purchaseUnknownCount).toBe(1);
    expect(allowed.subtotals.purchaseCents).toBe(1850);
    expect(allowed.subtotals.remainingCents).toBe(0);
  });

  it('gives alternates, a cheaper page and a reroll that keeps locked pockets', async () => {
    const interpretation = await interpretBrief();
    const constraints = {
      ...interpretation.constraints,
      pins: [{ pocket: 4, cardId: CENTRE, lotId: null }],
    };
    const res = await request(app)
      .post('/api/binders/plan')
      .set(auth)
      .send({ constraints, alternates: 2 });
    expect(res.status).toBe(200);
    const best: PlanResult = res.body.plan;
    const alternates: PlanResult[] = res.body.alternates;
    expect(alternates.length).toBeGreaterThan(0);
    for (const alt of alternates) {
      expect(alt.pockets[4].cardId).toBe(CENTRE);
      expect(alt.subtotals.purchaseCents).toBeLessThanOrEqual(7500);
      expect(alt.pockets.map((p) => p.cardId)).not.toEqual(best.pockets.map((p) => p.cardId));
    }
    const cheaper = await request(app)
      .post('/api/binders/plan')
      .set(auth)
      .send({ constraints, mode: 'cheaper' });
    expect(cheaper.body.plan.subtotals.purchaseCents).toBeLessThanOrEqual(
      best.subtotals.purchaseCents
    );
    expect(cheaper.body.comparison.savingsCents).toBe(
      best.subtotals.purchaseCents - cheaper.body.plan.subtotals.purchaseCents
    );
    const avoid = best.pockets
      .filter((p) => p.kind === 'planned' && !p.locked)
      .map((p) => p.cardId);
    const rerolled = await request(app)
      .post('/api/binders/plan')
      .set(auth)
      .send({ constraints, avoid });
    expect(rerolled.body.plan.pockets[4].cardId).toBe(CENTRE);
    expect(rerolled.body.plan.subtotals.purchaseCents).toBeLessThanOrEqual(7500);
  });

  it('reads a guest vault from the request and never uses another account', async () => {
    const interpretation = await interpretBrief();
    const res = await request(app)
      .post('/api/binders/plan')
      .send({
        constraints: interpretation.constraints,
        owned: [{ lotId: 'guest-1', cardId: id(13), quantity: 1 }],
      });
    expect(res.status).toBe(200);
    const owned = (res.body.plan as PlanResult).pockets.filter((p) => p.kind === 'owned');
    expect(owned.map((p) => p.lotId)).toEqual(['guest-1']);
    expect(userId).toBeGreaterThan(0);
  });
});

describe('planner: One Piece crews from the catalog sub-types', () => {
  it('learns crews for the reader and filters the catalog on them', async () => {
    const db = getDb();
    const rows: Array<[string, string, string]> = [
      ['opt-1', 'Monkey.D.Luffy', 'Straw Hat Crew'],
      ['opt-2', 'Roronoa Zoro', 'Supernovas/Straw Hat Crew'],
      ['opt-3', 'Marco', 'Whitebeard Pirates'],
    ];
    for (const [catalogId, cardName, subTypes] of rows) {
      await runDb(
        db,
        `INSERT INTO onepiece_catalog (catalogId, cardSetId, cardImageId, cardName, setId, setName,
           rarity, cardColor, subTypes) VALUES (?, ?, ?, ?, 'opt', 'Test Tide', 'SR', 'Red', ?)`,
        [catalogId, catalogId.toUpperCase(), catalogId, cardName, subTypes]
      );
    }
    resetVocabularyCache();
    const res = await request(app)
      .post('/api/binders/plan/interpret')
      .send({ prompt: 'A one piece page of straw hats in red' });
    expect(res.status).toBe(200);
    expect(res.body.interpretation.constraints).toMatchObject({
      game: 'onepiece',
      crews: ['Straw Hat Crew'],
      palette: ['red'],
    });
    const found = await loadCatalogRows(db, res.body.interpretation.constraints, []);
    expect(found.map((c) => c.cardId).sort()).toEqual(['opt-1', 'opt-2']);
    expect(found.find((c) => c.cardId === 'opt-2')?.crews).toEqual([
      'Supernovas',
      'Straw Hat Crew',
    ]);

    // The settings offer the same crews and the catalog's sets, so every reading can be set by hand.
    const options = await request(app).get('/api/binders/plan/constraints');
    expect(options.status).toBe(200);
    expect(options.body.crews).toEqual(['Straw Hat Crew', 'Supernovas', 'Whitebeard Pirates']);
    expect(options.body.sets).toEqual(
      expect.arrayContaining([{ id: 'opt', name: 'Test Tide', game: 'onepiece' }])
    );
    expect((options.body.sets as Array<{ game: string }>).some((s) => s.game === 'pokemon')).toBe(
      true
    );
  });
});
