#!/usr/bin/env node
/**
 * Read-only storage profile of a TCGTracker database and its neighbours.
 *
 *   node scripts/storage-report.mjs DB_PATH [--top N] [--dir LABEL=PATH ...] [--duplicates] [--json]
 *
 *   node scripts/storage-report.mjs .isolated/seed/tcg-seed.db \
 *     --dir backups=backend/backups --dir captures=backend/storage --dir logs=backend/logs
 *
 * Reports bytes per table and per index (SQLite's dbstat), the main file, its
 * write-ahead log and shared-memory file, free pages, the size of each extra
 * directory, and the free space on the database's disk. --duplicates also
 * scans every text column whose values average 200 bytes or more and reports
 * how many of its bytes repeat an identical value elsewhere in the column
 * (repeated JSON documents, repeated data: images); it reads whole columns,
 * so expect it to take a while on a large database. The database is
 * opened read-only and nothing is deleted or rewritten: any cleanup is a
 * separate, deliberate step (see docs/moonshot/OPERATIONS.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'backend', 'package.json'));
const sqlite3 = require('sqlite3');

const args = process.argv.slice(2);
const dbPath = args[0];
if (!dbPath || dbPath.startsWith('--') || !fs.existsSync(dbPath)) {
  process.stderr.write(
    'usage: node scripts/storage-report.mjs DB_PATH [--top N] [--dir LABEL=PATH ...] [--json]\n'
  );
  process.exit(2);
}
const flag = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const top = Math.max(1, Number(flag('top')) || 15);
const asJson = args.includes('--json');
const scanDuplicates = args.includes('--duplicates');
const dirs = args
  .map((arg, index) => (arg === '--dir' ? args[index + 1] : null))
  .filter(Boolean)
  .map((spec) => {
    const at = spec.indexOf('=');
    return at > 0
      ? { label: spec.slice(0, at), path: spec.slice(at + 1) }
      : { label: spec, path: spec };
  });

const open = (file) =>
  new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) =>
      err ? reject(err) : resolve(db)
    );
  });
const all = (db, sql) =>
  new Promise((resolve, reject) => db.all(sql, (e, rows) => (e ? reject(e) : resolve(rows))));
const sizeOf = (file) => (fs.existsSync(file) ? fs.statSync(file).size : null);

function directoryBytes(dir) {
  if (!fs.existsSync(dir)) return null;
  let bytes = 0;
  let files = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        bytes += fs.statSync(full).size;
        files += 1;
      }
    }
  };
  walk(dir);
  return { bytes, files };
}

const db = await open(dbPath);
let objects;
try {
  objects = await all(
    db,
    `SELECT s.name AS name, COALESCE(m.type, 'internal') AS type, m.tbl_name AS tableName,
            SUM(s.pgsize) AS bytes, SUM(s.unused) AS unusedBytes, COUNT(*) AS pages
     FROM dbstat s LEFT JOIN sqlite_master m ON m.name = s.name
     GROUP BY s.name ORDER BY bytes DESC`
  );
} catch (error) {
  process.stderr.write(`dbstat is not available in this SQLite build: ${error.message}\n`);
  process.exit(1);
}
const [{ page_size: pageSize }] = await all(db, 'PRAGMA page_size');
const [{ freelist_count: freePages }] = await all(db, 'PRAGMA freelist_count');

const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;
async function duplicateColumns() {
  const found = [];
  const tables = await all(
    db,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
  );
  for (const { name: table } of tables) {
    const columns = await all(db, `PRAGMA table_info(${quote(table)})`);
    for (const column of columns) {
      const type = String(column.type || '').toUpperCase();
      if (type && !/TEXT|CHAR|CLOB|BLOB|JSON/.test(type)) continue;
      const col = quote(column.name);
      const [stats] = await all(
        db,
        `SELECT COUNT(*) AS n, SUM(LENGTH(${col})) AS bytes, AVG(LENGTH(${col})) AS avg
         FROM ${quote(table)} WHERE ${col} IS NOT NULL`
      );
      if (!stats.n || stats.avg < 200 || stats.bytes < 64 * 1024) continue;
      const [distinct] = await all(
        db,
        `SELECT COUNT(*) AS values_, SUM(l) AS bytes FROM
           (SELECT MAX(LENGTH(${col})) AS l FROM ${quote(table)} WHERE ${col} IS NOT NULL GROUP BY ${col})`
      );
      const [sample] = await all(
        db,
        `SELECT SUBSTR(${col}, 1, 5) AS head FROM ${quote(table)} WHERE ${col} IS NOT NULL LIMIT 1`
      );
      const head = String(sample?.head ?? '');
      found.push({
        table,
        column: column.name,
        rows: stats.n,
        bytes: stats.bytes,
        distinctValues: distinct.values_,
        duplicateBytes: stats.bytes - (distinct.bytes ?? 0),
        looksLike: head.startsWith('data:')
          ? 'data URI'
          : head.startsWith('{') || head.startsWith('[')
            ? 'JSON'
            : 'text',
      });
    }
  }
  return found.sort((a, b) => b.duplicateBytes - a.duplicateBytes).slice(0, top);
}
const duplicates = scanDuplicates ? await duplicateColumns() : null;
db.close();

const statfs = fs.statfsSync(path.dirname(path.resolve(dbPath)));
const report = {
  database: path.resolve(dbPath),
  files: {
    main: sizeOf(dbPath),
    wal: sizeOf(`${dbPath}-wal`),
    shm: sizeOf(`${dbPath}-shm`),
  },
  freePagesBytes: freePages * pageSize,
  tables: objects.filter((o) => o.type === 'table' || o.type === 'internal').slice(0, top),
  indexes: objects.filter((o) => o.type === 'index').slice(0, top),
  totalsByTable: Object.entries(
    objects.reduce((acc, o) => {
      const key = o.tableName ?? o.name;
      acc[key] = (acc[key] ?? 0) + o.bytes;
      return acc;
    }, {})
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([table, bytes]) => ({ table, bytes })),
  directories: dirs.map((d) => ({
    ...d,
    ...(directoryBytes(d.path) ?? { bytes: null, files: null }),
  })),
  diskFreeBytes: statfs.bavail * statfs.bsize,
  ...(duplicates ? { duplicates } : {}),
};

if (asJson) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(0);
}
const mb = (n) => (n == null ? 'absent' : `${(n / 1024 / 1024).toFixed(2)} MB`);
const line = (label, value) => process.stdout.write(`${label.padEnd(44)} ${value}\n`);
process.stdout.write(`Storage report for ${report.database}\n\nFiles\n`);
line('  database file', mb(report.files.main));
line('  write-ahead log (-wal)', mb(report.files.wal));
line('  shared memory (-shm)', mb(report.files.shm));
line('  free pages inside the file', mb(report.freePagesBytes));
process.stdout.write(`\nLargest tables with their indexes (top ${top})\n`);
for (const t of report.totalsByTable) line(`  ${t.table}`, mb(t.bytes));
process.stdout.write(`\nLargest indexes (top ${top})\n`);
for (const i of report.indexes) line(`  ${i.name} (${i.tableName})`, mb(i.bytes));
if (report.directories.length > 0) {
  process.stdout.write('\nDirectories\n');
  for (const d of report.directories) {
    line(`  ${d.label}`, d.bytes == null ? 'absent' : `${mb(d.bytes)} in ${d.files} files`);
  }
}
if (duplicates) {
  process.stdout.write('\nRepeated values in large text columns (bytes that repeat another row)\n');
  if (duplicates.length === 0) process.stdout.write('  none above the scan thresholds\n');
  for (const d of duplicates) {
    line(
      `  ${d.table}.${d.column} (${d.looksLike})`,
      `${mb(d.duplicateBytes)} of ${mb(d.bytes)}; ${d.distinctValues} distinct in ${d.rows} rows`
    );
  }
}
process.stdout.write(`\nFree space on the database's disk: ${mb(report.diskFreeBytes)}\n`);
