/** Test helper: an in-memory database with only the ops tables. */
import sqlite3 from 'sqlite3';
import { opsMigrations } from '../db/migrationModules/ops';

export async function openOpsTestDb(): Promise<sqlite3.Database> {
  const db = new sqlite3.Database(':memory:');
  for (const migration of opsMigrations) await migration.up(db);
  return db;
}

export const closeDb = (db: sqlite3.Database): Promise<void> =>
  new Promise((resolve) => db.close(() => resolve()));
