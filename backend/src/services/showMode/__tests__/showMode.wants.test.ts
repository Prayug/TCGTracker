/**
 * Card Show Mode and the wishlist: a want that names a finish is stored under
 * `cardId::finish` (watchlistRowKey). Buying that print must find it, a want
 * for another finish of the same card must stay, and an undo must put the
 * want back with all its fields.
 */
import type sqlite3 from 'sqlite3';
import {
  closeDatabase,
  createLegacySchema,
  createUser,
  openDatabase,
  type TestUser,
} from '../../../routes/portfolio.testHarness';
import { WatchlistService } from '../../watchlistService';
import { watchlistWants } from '../ports';

describe('show mode wishlist port', () => {
  let db: sqlite3.Database;
  let watchlist: WatchlistService;
  let alice: TestUser;

  beforeEach(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    watchlist = new WatchlistService(db);
    await watchlist.ensureSchema();
    alice = await createUser(db, 'alice');
    await watchlist.upsert(alice.id, {
      id: 'want-holo',
      cardId: 'forty',
      cardName: 'Card forty',
      game: 'pokemon',
      listType: 'wishlist',
      finish: 'holofoil',
      priority: 'high',
      targetPrice: 35,
      card: { id: 'forty', name: 'Card forty' },
    });
    await watchlist.upsert(alice.id, {
      id: 'want-reverse',
      cardId: 'forty',
      cardName: 'Card forty',
      game: 'pokemon',
      listType: 'wishlist',
      finish: 'reverseHolofoil',
      card: { id: 'forty', name: 'Card forty' },
    });
    await watchlist.upsert(alice.id, {
      id: 'want-any',
      cardId: 'forty',
      cardName: 'Card forty',
      game: 'pokemon',
      listType: 'wishlist',
    });
  });

  afterEach(async () => {
    await closeDatabase(db);
  });

  it('buying the holofoil finds the holofoil want and the finish-less one, never the reverse holo', async () => {
    const port = watchlistWants(watchlist);
    const found = await port.find(alice.id, [
      { game: 'pokemon', cardId: 'forty', finish: 'holofoil' },
    ]);
    expect(found.map((w) => w.card_id).sort()).toEqual(['forty', 'forty::holofoil']);
  });

  it('a bought line with no known finish resolves only finish-less wants', async () => {
    const port = watchlistWants(watchlist);
    const found = await port.find(alice.id, [{ game: 'pokemon', cardId: 'forty', finish: null }]);
    expect(found.map((w) => w.card_id)).toEqual(['forty']);
  });

  it('undoing the purchase puts the finish-keyed want back with its fields', async () => {
    const port = watchlistWants(watchlist);
    const before = await watchlist.getForUser(alice.id, 'wishlist');
    const found = await port.find(alice.id, [
      { game: 'pokemon', cardId: 'forty', finish: 'holofoil' },
    ]);
    await port.resolve(alice.id, found);
    expect((await watchlist.getForUser(alice.id, 'wishlist')).map((w) => w.card_id)).toEqual([
      'forty::reverseHolofoil',
    ]);
    await port.restore(alice.id, found);
    const after = await watchlist.getForUser(alice.id, 'wishlist');
    const strip = (rows: typeof after) =>
      rows
        .map((row) => ({ ...row, id: 0, created_at: '', updated_at: '' }))
        .sort((a, b) => a.card_id.localeCompare(b.card_id));
    expect(strip(after)).toEqual(strip(before));
  });

  it('restores a want even when a remove for the same card is waiting its turn', async () => {
    const port = watchlistWants(watchlist);
    const [want] = await port.find(alice.id, [
      { game: 'pokemon', cardId: 'forty', finish: 'holofoil' },
    ]);
    // Just before the restore reads its row back, ask for that row's removal. If the
    // remove can start now, let it finish first; if it has to queue, carry on.
    const get = db.get.bind(db) as (...args: unknown[]) => sqlite3.Database;
    const run = jest.spyOn(db, 'run');
    let removing: Promise<void> | undefined;
    jest.spyOn(db, 'get').mockImplementation(((...args: unknown[]) => {
      if (removing || !String(args[0]).includes('FROM user_watchlists')) return get(...args);
      const before = run.mock.calls.length;
      removing = watchlist.remove(alice.id, want.card_id, 'wishlist');
      setImmediate(() => {
        if (run.mock.calls.length > before) void removing?.then(() => get(...args));
        else get(...args);
      });
      return db;
    }) as never);
    try {
      await port.restore(alice.id, [want]);
    } finally {
      jest.restoreAllMocks();
    }
    expect(removing).toBeDefined();
    await removing;
  });
});
