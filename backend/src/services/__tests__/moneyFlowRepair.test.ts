import {
  addDays,
  createMoverSchema,
  exec,
  makeBook,
  writeGenuineDays,
  writeRawDay,
  type PriceBook,
} from '../../test/moverFixtures';
import {
  getMoneyFlow,
  moneyFlowIdle,
  resetMarketWarmForTests,
  resetMoneyFlowForTests,
  type MoneyFlowEnvelope,
  type MoneyFlowMember,
  type MoneyFlowOverview,
} from '../moneyFlowService';
import {
  marketJobsIdle,
  notifyMarketDataChanged,
  resetMoverSummariesForTests,
} from '../moverSummaryService';

jest.setTimeout(120_000);

const END = '2026-03-20';
const FIRST = 'test1|900|charizard|1steditionholofoil';
const UNLIMITED = 'test1|900|charizard|unlimitedholofoil';

let nowMs = Date.parse(`${END}T18:00:00Z`);
const deps = { now: () => new Date(nowMs), firstWaitMs: 10_000 };

/** Two finishes of one card, each with its own steady trend. */
async function writeFinishes(date: string, first: number, unlimited: number): Promise<void> {
  for (const [key, subTypeName, price] of [
    [FIRST, '1st Edition Holofoil', first],
    [UNLIMITED, 'Unlimited Holofoil', unlimited],
  ] as const) {
    await exec(
      `INSERT OR REPLACE INTO price_history
         (uniqueIdentifier, date, source, productId, price, subTypeName, productName, groupName, marketPrice)
       VALUES (?, ?, 'tcgdex', 1000, ?, ?, 'Charizard', 'Test Set', ?)`,
      [key, date, price, subTypeName, price]
    );
    await exec(
      `INSERT OR REPLACE INTO card_mappings
         (cardId, productId, cardName, setId, setName, cardNumber, rarity, uniqueIdentifier, imageSmall, imageLarge)
       VALUES ('test1-900', 1000, 'Charizard', 'test1', 'Test Set', '900', 'Rare Holo', ?, NULL, NULL)`,
      [key]
    );
  }
}

/** Ask as the client does until a complete overview comes back. */
async function overview(
  days = 7
): Promise<MoneyFlowOverview & { market: MoneyFlowEnvelope['market'] }> {
  for (let i = 0; i < 20; i += 1) {
    const response = await getMoneyFlow(days, { game: 'pokemon' }, deps);
    if (response.date !== null) {
      return response as MoneyFlowOverview & { market: MoneyFlowEnvelope['market'] };
    }
    await moneyFlowIdle();
    await marketJobsIdle();
  }
  throw new Error('overview never completed');
}

const charizard = (flow: MoneyFlowOverview, key: string): MoneyFlowMember | undefined =>
  flow.members.find((m) => m.key === `raw:${key}`);

let books: Record<string, PriceBook> = {};

beforeAll(async () => {
  resetMoverSummariesForTests();
  resetMoneyFlowForTests();
  resetMarketWarmForTests();
  await createMoverSchema();
  books = await writeGenuineDays(
    (date: string, book: PriceBook) => writeRawDay('tcgdex', date, book),
    makeBook('test1', 60, 7),
    END,
    20,
    100
  );
  for (let i = 19; i >= 0; i -= 1) {
    const step = 19 - i;
    await writeFinishes(addDays(END, -i), 100 + step * 2.5, 50 - step * 0.5);
  }
});

afterAll(async () => {
  await moneyFlowIdle();
  await marketJobsIdle();
});

describe('market overview against the price store', () => {
  it('keeps two finishes of one card apart and names each', async () => {
    const flow = await overview();
    const first = charizard(flow, FIRST);
    const unlimited = charizard(flow, UNLIMITED);
    expect(first?.cardId).toBe('test1-900');
    expect(unlimited?.cardId).toBe('test1-900');
    expect(first?.variant).toBe('1st Edition Holofoil');
    expect(unlimited?.variant).toBe('Unlimited Holofoil');
    // 7 days back from 147.50 is 130.00 (2.50 a day).
    expect(first).toMatchObject({ previousCents: 13000, currentCents: 14750, moveCents: 1750 });
  });

  it('accounts for every compared series exactly once', async () => {
    const flow = await overview();
    const compared = flow.market.bases.raw?.counts?.denominator;
    const excluded = flow.overviewExcluded;
    if (compared == null || !excluded) throw new Error('the overview did not report its counts');
    expect(excluded.slabFinishesMerged).toBe(0);
    // No slab feed here, so every compared series is raw.
    expect(compared).toBe(
      excluded.belowFloor.raw +
        flow.membersTotal +
        flow.headline.filteredOutCount +
        (flow.otherGameExcluded ?? 0) +
        excluded.duplicates
    );
    // makeBook prices run from $3: some compared series sit under the $8 floor.
    expect(excluded.belowFloor.raw).toBeGreaterThan(0);
    expect(flow.members.every((m) => m.previousCents >= 800 && m.currentCents >= 800)).toBe(true);
  });

  it('serves the dated read while a same-day repair is rebuilt, then the corrected figure', async () => {
    const before = await overview();
    expect(charizard(before, FIRST)?.currentCents).toBe(14750);

    // The day's file is corrected in place: same date, different price.
    await writeFinishes(END, 120, 40.5);
    notifyMarketDataChanged();

    const during = await getMoneyFlow(7, { game: 'pokemon' }, deps);
    expect(during.date).toBe(END);
    expect(during.market.refresh.inProgress).toBe(true);
    expect(charizard(during as MoneyFlowOverview, FIRST)?.currentCents).toBe(14750);

    await moneyFlowIdle();
    await marketJobsIdle();
    const after = await overview();
    expect(after.date).toBe(END);
    expect(charizard(after, FIRST)).toMatchObject({ currentCents: 12000, moveCents: -1000 });
    expect(after.market.dataVersion).not.toBe(before.market.dataVersion);
  });

  it('moves to the new day after a rollover without an ingest hook', async () => {
    const before = await overview();
    expect(before.date).toBe(END);

    const next = addDays(END, 1);
    await writeRawDay('tcgdex', next, books[END]);
    await writeFinishes(next, 122.5, 40);
    // Nobody calls the invalidation hook: the periodic recheck has to find the new day.
    nowMs += 24 * 60 * 60 * 1000;

    await getMoneyFlow(7, { game: 'pokemon' }, deps);
    await moneyFlowIdle();
    await marketJobsIdle();
    const after = await overview();
    expect(after.date).toBe(next);
    expect(charizard(after, FIRST)?.currentCents).toBe(12250);
  });
});
