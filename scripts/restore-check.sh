#!/usr/bin/env bash
# Checksummed backup and restore test on a clone. Never writes to the source.
#
#   scripts/restore-check.sh SOURCE_DB [WORK_DIR]
#
# 1. Checks there is room for two copies of the database in WORK_DIR.
# 2. Takes a consistent copy with SQLite's VACUUM INTO from a read-only
#    connection. Unlike copying the file, this includes everything committed
#    in the write-ahead log.
# 3. Writes the copy's SHA-256 next to it (backup.db.sha256).
# 4. Restores the copy into WORK_DIR/restored, checks the checksum, runs
#    PRAGMA integrity_check, and compares every table's row count and the
#    applied migration ids with the source.
#
# Exits 0 when the restored copy matches, 1 on any mismatch, 2 on bad usage.
# WORK_DIR defaults to .isolated/restore-check/<UTC time>; keep it out of Git.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SOURCE="${1:-}"
if [ -z "$SOURCE" ] || [ ! -f "$SOURCE" ]; then
  echo "usage: scripts/restore-check.sh SOURCE_DB [WORK_DIR]   (SOURCE_DB must exist)" >&2
  exit 2
fi
WORK="${2:-$ROOT/.isolated/restore-check/$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$WORK/restored"
if [ -e "$WORK/backup.db" ] || [ -e "$WORK/restored/tcg.db" ]; then
  echo "$WORK already holds a backup; choose an empty WORK_DIR." >&2
  exit 2
fi

SOURCE_ABS="$(cd "$(dirname "$SOURCE")" && pwd)/$(basename "$SOURCE")"
WORK_ABS="$(cd "$WORK" && pwd)"
case "$WORK_ABS/" in
  "$(dirname "$SOURCE_ABS")/"*)
    echo "WORK_DIR must not be the source's own directory." >&2
    exit 2
    ;;
esac

ROOT="$ROOT" SOURCE="$SOURCE_ABS" WORK="$WORK_ABS" node --input-type=module <<'NODE'
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const require = createRequire(path.join(process.env.ROOT, 'backend', 'package.json'));
const sqlite3 = require('sqlite3');
const { SOURCE, WORK } = process.env;
const BACKUP = path.join(WORK, 'backup.db');
const RESTORED = path.join(WORK, 'restored', 'tcg.db');

const open = (file, mode) =>
  new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, mode, (err) => (err ? reject(err) : resolve(db)));
  });
const all = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
const exec = (db, sql) => new Promise((resolve, reject) => db.exec(sql, (e) => (e ? reject(e) : resolve())));
const close = (db) => new Promise((resolve) => db.close(() => resolve()));
const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
const quote = (name) => `"${name.replace(/"/g, '""')}"`;

async function snapshotCounts(db) {
  const tables = await all(
    db,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
  );
  const counts = {};
  for (const { name } of tables) {
    counts[name] = (await all(db, `SELECT COUNT(*) AS n FROM ${quote(name)}`))[0].n;
  }
  let migrations = null;
  if (counts.migrations !== undefined) {
    migrations = (await all(db, 'SELECT id FROM migrations ORDER BY id')).map((row) => row.id);
  }
  return { counts, migrations };
}

const problems = [];
const sourceBytes =
  fs.statSync(SOURCE).size + (fs.existsSync(`${SOURCE}-wal`) ? fs.statSync(`${SOURCE}-wal`).size : 0);
const free = (() => {
  const s = fs.statfsSync(WORK);
  return s.bavail * s.bsize;
})();
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
console.log(`source   ${SOURCE} (${mb(sourceBytes)} with its write-ahead log)`);
if (free < sourceBytes * 2.2) {
  console.error(`Not enough free space in ${WORK}: ${mb(free)} free, need about ${mb(sourceBytes * 2.2)}.`);
  process.exit(1);
}

// Read-only: the source is never written, checkpointed or migrated.
const source = await open(SOURCE, sqlite3.OPEN_READONLY);
const before = await snapshotCounts(source);
await exec(source, `VACUUM INTO '${BACKUP.replace(/'/g, "''")}'`);
const settled = await snapshotCounts(source);
await close(source);
if (JSON.stringify(before) !== JSON.stringify(settled)) {
  // A live writer committed during the copy, so the counts cannot be compared.
  console.error('The source changed while it was being copied. Run again when it is quiet, or on a stopped copy.');
  process.exit(1);
}

const backupHash = await sha256(BACKUP);
fs.writeFileSync(`${BACKUP}.sha256`, `${backupHash}  backup.db\n`);
console.log(`backup   ${BACKUP} (${mb(fs.statSync(BACKUP).size)})`);
console.log(`sha256   ${backupHash}`);

// The restore: copy the backup into place, then prove it is the same bytes.
fs.copyFileSync(BACKUP, RESTORED);
const restoredHash = await sha256(RESTORED);
if (restoredHash !== backupHash) problems.push('restored file checksum differs from the backup');

const restored = await open(RESTORED, sqlite3.OPEN_READONLY);
const integrity = (await all(restored, 'PRAGMA integrity_check')).map((row) => row.integrity_check);
if (integrity.length !== 1 || integrity[0] !== 'ok') {
  problems.push(`integrity_check: ${integrity.slice(0, 5).join('; ')}`);
}
const after = await snapshotCounts(restored);
await close(restored);

const tables = new Set([...Object.keys(before.counts), ...Object.keys(after.counts)]);
let rows = 0;
for (const table of [...tables].sort()) {
  if (before.counts[table] !== after.counts[table]) {
    problems.push(`${table}: ${before.counts[table] ?? 'missing'} rows in source, ${after.counts[table] ?? 'missing'} restored`);
  }
  rows += after.counts[table] ?? 0;
}
if (JSON.stringify(before.migrations) !== JSON.stringify(after.migrations)) {
  problems.push('applied migration ids differ');
}
console.log(`restored ${RESTORED}: ${tables.size} tables, ${rows} rows, integrity ${integrity[0]}`);
if (problems.length > 0) {
  console.error(`RESTORE CHECK FAILED:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('Restore check passed: checksum, integrity and every row count match.');
NODE
