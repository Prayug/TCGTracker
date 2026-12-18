#!/usr/bin/env node
/**
 * Read-only storage profile of a TCGTracker database and its neighbours.
 *
 *   node scripts/storage-report.mjs DB_PATH [--top N] [--dir LABEL=PATH ...] [--json]
 *
 *   node scripts/storage-report.mjs .isolated/seed/tcg-seed.db \
 *     --dir backups=backend/backups --dir captures=backend/storage --dir logs=backend/logs
 *
 * Reports bytes per table and per index (SQLite's dbstat), the main file, its
 * write-ahead log and shared-memory file, free pages, the size of each extra
 * directory, and the free space on the database's disk. The database is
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
const dirs = args
  .map((arg, index) => (arg === '--dir' ? args[index + 1] : null))
  .filter(Boolean)
  .map((spec) => {
    const at = spec.indexOf('=');
    return at > 0 ? { label: spec.slice(0, at), path: spec.slice(at + 1) } : { label: spec, path: spec };
  });

const open = (file) =>
  new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve(db)));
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
  directories: dirs.map((d) => ({ ...d, ...(directoryBytes(d.path) ?? { bytes: null, files: null }) })),
  diskFreeBytes: statfs.bavail * statfs.bsize,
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
process.stdout.write(`\nFree space on the database's disk: ${mb(report.diskFreeBytes)}\n`);
