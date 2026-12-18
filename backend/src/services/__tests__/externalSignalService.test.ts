/**
 * Stored outside stories reach only the cards they are about: a story about one
 * print never lands on another print that shares its name, and a story about
 * Mew never lands on Mewtwo. Names and headlines are invented.
 */
import sqlite3 from 'sqlite3';

let db: sqlite3.Database;
jest.mock('../../db/database', () => ({ getDb: () => db }));

import { aiMigrations } from '../../db/migrationModules/ai';
import { getExternalSignalsForCard, searchExternalSignals } from '../externalSignalService';

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (err) => (err ? reject(err) : resolve())));

const LIVE = '2099-01-01T00:00:00Z';

async function story(row: {
  title: string;
  entityType: string | null;
  entityKey?: string | null;
  cardId?: string | null;
  cardName?: string | null;
  setName?: string | null;
  expiresAt?: string;
  publishedAt?: string | null;
}) {
  await run(
    `INSERT INTO external_market_signals
       (card_id, source_url, source_type, title, summary, sentiment_score, relevance_score,
        risk_type, card_name, set_name, expires_at, entity_type, entity_key, published_at,
        source_count, independent_source_count, positive_sources, negative_sources, repetition_flag)
     VALUES (?, 'https://news.example/a', 'news', ?, '', 40, 50, 'news', ?, ?, ?, ?, ?, ?, 3, 2, 1, 1, 0)`,
    [
      row.cardId ?? null,
      row.title,
      row.cardName ?? null,
      row.setName ?? null,
      row.expiresAt ?? LIVE,
      row.entityType,
      row.entityKey ?? null,
      row.publishedAt ?? null,
    ]
  );
}

const titles = (signals: Array<{ title: string }>) => signals.map((s) => s.title).sort();

beforeAll(async () => {
  db = new sqlite3.Database(':memory:');
  for (const migration of aiMigrations) await migration.up(db);
  await run('CREATE TABLE card_mappings (cardId TEXT, cardName TEXT, setName TEXT)');
  await run('CREATE TABLE catalog_cards (cardId TEXT, cardName TEXT, setName TEXT)');
  for (const [id, name, set] of [
    ['swsh7-215', 'Umbreon VMAX', 'Evolving Skies'],
    ['swsh7-95', 'Umbreon VMAX', 'Evolving Skies'],
    ['sv3pt5-150', 'Mewtwo', '151'],
    ['sv3pt5-151', 'Mew ex', '151'],
    ['OP05-119', 'Monkey.D.Luffy', 'Awakening of the New Era'],
  ]) {
    await run('INSERT INTO catalog_cards VALUES (?, ?, ?)', [id, name, set]);
  }

  await story({
    title: 'Umbreon VMAX 215 sells for a record',
    entityType: 'card',
    entityKey: 'card:swsh7-215',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    setName: 'Evolving Skies',
    publishedAt: '2026-03-01T09:00:00Z',
  });
  await story({
    title: 'Umbreon demand rises',
    entityType: 'character',
    entityKey: 'character:umbreon',
    cardName: 'Umbreon',
  });
  await story({
    title: 'Mew artwork praised',
    entityType: 'character',
    entityKey: 'character:mew',
    cardName: 'Mew',
  });
  await story({
    title: 'Evolving Skies reprint',
    entityType: 'set',
    entityKey: 'set:evolving skies',
    setName: 'Evolving Skies',
  });
  await story({ title: 'Old Mew row', entityType: null, cardName: 'Mew' });
  await story({ title: 'Shops restock', entityType: 'market', entityKey: 'market' });
  await story({
    title: 'Expired Umbreon story',
    entityType: 'character',
    entityKey: 'character:umbreon',
    cardName: 'Umbreon',
    expiresAt: '2000-01-01T00:00:00Z',
  });
  await story({
    title: 'Luffy leaders dominate',
    entityType: 'character',
    entityKey: 'character:luffy',
    cardName: 'Luffy',
  });
});

afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

describe('which stories reach a card', () => {
  it('a story about one print stays off the other print with the same name', async () => {
    expect(titles(await getExternalSignalsForCard('swsh7-215'))).toEqual([
      'Evolving Skies reprint',
      'Umbreon VMAX 215 sells for a record',
      'Umbreon demand rises',
    ]);
    expect(titles(await getExternalSignalsForCard('swsh7-95'))).toEqual([
      'Evolving Skies reprint',
      'Umbreon demand rises',
    ]);
  });

  it('Mew stories never land on Mewtwo, old rows included', async () => {
    expect(titles(await searchExternalSignals('Mewtwo', '151'))).toEqual([]);
    expect(titles(await searchExternalSignals('Mew ex', '151'))).toEqual([
      'Mew artwork praised',
      'Old Mew row',
    ]);
  });

  it('One Piece names with dots still match their character', async () => {
    expect(titles(await getExternalSignalsForCard('OP05-119'))).toEqual(['Luffy leaders dominate']);
  });

  it('with a card id the search is exact; market-wide and expired stories reach no card', async () => {
    const found = await searchExternalSignals('Umbreon VMAX', 'Evolving Skies', 'swsh7-95');
    expect(titles(found)).toEqual(['Evolving Skies reprint', 'Umbreon demand rises']);
  });

  it('keeps the source date and how many separate voices carried the story', async () => {
    const [record] = (await getExternalSignalsForCard('swsh7-215')).filter(
      (s) => s.entityType === 'card'
    );
    expect(record).toMatchObject({
      publishedAt: '2026-03-01T09:00:00Z',
      entityKey: 'card:swsh7-215',
      sourceCount: 3,
      independentSources: 2,
      positiveSources: 1,
      negativeSources: 1,
      repetition: false,
    });
  });
});
