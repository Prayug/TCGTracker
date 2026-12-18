/** Minimal promise wrapper over a read-only sqlite3 connection. */

import sqlite3 from 'sqlite3';

export class ReadOnlyDb {
  private constructor(private readonly db: sqlite3.Database) {}

  static open(uri: string): Promise<ReadOnlyDb> {
    return new Promise((resolve, reject) => {
      const db = new sqlite3.Database(uri, sqlite3.OPEN_READONLY | sqlite3.OPEN_URI, (err) =>
        err ? reject(err) : resolve(new ReadOnlyDb(db))
      );
    });
  }

  all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err: Error | null, rows: T[]) =>
        err ? reject(err) : resolve(rows ?? [])
      );
    });
  }

  async get<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.all<T>(sql, params);
    return rows[0] ?? null;
  }

  /** Stream rows without holding the whole result in memory. */
  each<T>(sql: string, params: unknown[], onRow: (row: T) => void): Promise<number> {
    return new Promise((resolve, reject) => {
      this.db.each(
        sql,
        params,
        (err: Error | null, row: T) => {
          if (!err) onRow(row);
        },
        (err: Error | null, count: number) => (err ? reject(err) : resolve(count))
      );
    });
  }

  async hasTable(name: string): Promise<boolean> {
    const row = await this.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?`,
      [name]
    );
    return (row?.n ?? 0) > 0;
  }

  async columns(table: string): Promise<string[]> {
    const rows = await this.all<{ name: string }>(`PRAGMA table_info("${table}")`);
    return rows.map((r) => r.name);
  }

  close(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.db.close((err) => (err ? reject(err) : resolve()));
    });
  }
}
