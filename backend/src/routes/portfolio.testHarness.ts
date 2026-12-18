import express from 'express';
import jwt from 'jsonwebtoken';
import sqlite3 from 'sqlite3';
import { env } from '../config/env';
import { vaultMigrations } from '../db/migrationModules/vault';
import { PortfolioService } from '../services/portfolioService';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';
import { createPortfolioRouter } from './portfolio';

/**
 * The account tables exactly as migrations 1, 4, 9 and 24 leave them, so a
 * test can start from the schema production had before the vault lot store.
 */
export const LEGACY_SCHEMA = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     username TEXT UNIQUE NOT NULL,
     email TEXT UNIQUE NOT NULL,
     password_hash TEXT NOT NULL,
     created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
     updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
   )`,
  `CREATE TABLE user_collections (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     card_id TEXT NOT NULL,
     card_name TEXT NOT NULL,
     quantity INTEGER DEFAULT 1,
     purchase_price REAL,
     purchase_date DATETIME,
     condition TEXT,
     notes TEXT,
     created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
     updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
     card_data TEXT,
     client_vault_id TEXT,
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
     UNIQUE(user_id, card_id, condition)
   )`,
  `CREATE TABLE portfolio_lots (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     collection_id INTEGER,
     card_id TEXT NOT NULL,
     card_name TEXT NOT NULL,
     quantity INTEGER NOT NULL DEFAULT 1,
     cost_basis REAL NOT NULL DEFAULT 0,
     acquired_at TEXT,
     sold_at TEXT,
     sale_price REAL,
     realized_pnl REAL,
     condition TEXT,
     notes TEXT,
     created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
     updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
     FOREIGN KEY (collection_id) REFERENCES user_collections(id) ON DELETE SET NULL
   )`,
  'CREATE INDEX idx_portfolio_lots_user ON portfolio_lots(user_id)',
  'CREATE INDEX idx_user_collections_user ON user_collections(user_id)',
];

export interface TestUser {
  id: number;
  email: string;
  username: string;
  token: string;
  auth: { Authorization: string };
}

export function openDatabase(filename = ':memory:'): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filename, (err) => (err ? reject(err) : resolve(db)));
  });
}

export function closeDatabase(db: sqlite3.Database): Promise<void> {
  return new Promise((resolve, reject) => db.close((err) => (err ? reject(err) : resolve())));
}

export async function createLegacySchema(db: sqlite3.Database): Promise<void> {
  await runDb(db, 'PRAGMA foreign_keys = ON');
  for (const sql of LEGACY_SCHEMA) await runDb(db, sql);
}

/** Apply the vault area's migrations the way the runner does: once each, in id order. */
export async function runVaultMigrations(db: sqlite3.Database): Promise<void> {
  await runDb(db, 'PRAGMA foreign_keys = ON');
  await runDb(
    db,
    `CREATE TABLE IF NOT EXISTS migrations (
       id INTEGER PRIMARY KEY,
       name TEXT NOT NULL UNIQUE,
       executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
     )`
  );
  for (const migration of [...vaultMigrations].sort((a, b) => a.id - b.id)) {
    const done = await getDbRow(db, 'SELECT id FROM migrations WHERE id = ?', [migration.id]);
    if (done) continue;
    await migration.up(db);
    await runDb(db, 'INSERT INTO migrations (id, name) VALUES (?, ?)', [
      migration.id,
      migration.name,
    ]);
  }
}

export async function createUser(db: sqlite3.Database, username: string): Promise<TestUser> {
  const email = `${username}@collectors.test`;
  const { lastID } = await runDb(
    db,
    'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
    [username, email, 'not-a-real-hash']
  );
  const token = jwt.sign({ id: lastID, email, username }, env.jwt.secret, { expiresIn: '1h' });
  return { id: lastID, email, username, token, auth: { Authorization: `Bearer ${token}` } };
}

export function buildApp(service: PortfolioService): express.Express {
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  app.use('/api/portfolio', createPortfolioRouter(service));
  return app;
}

export async function tableCount(db: sqlite3.Database, table: string): Promise<number> {
  const row = await getDbRow<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`);
  return row?.n ?? 0;
}

export { allDbRows, getDbRow, runDb };

/** A clock that advances one second per reading, so every timestamp in a test is known. */
export function tickingClock(start = '2026-12-18T09:00:00.000Z'): () => Date {
  let time = Date.parse(start);
  return () => {
    time += 1000;
    return new Date(time);
  };
}

/** Server-minted ids in a fixed order: id-1, id-2, ... */
export function countingIds(prefix = 'id'): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `${prefix}-${n}`;
  };
}
