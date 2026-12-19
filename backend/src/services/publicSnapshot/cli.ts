/**
 * Generate a last-known-good snapshot from a database file.
 *
 *   npx ts-node --transpile-only src/services/publicSnapshot/cli.ts \
 *     --db /path/to/tcg-prices.db --out /path/to/lkg [--ttl-hours 72]
 *
 * The database is opened read-only. Nothing is uploaded: the output directory
 * is a set of static files for whoever deploys the site to publish.
 */
import fs from 'fs';
import path from 'path';
import sqlite3 from 'sqlite3';
import { DEFAULT_SNAPSHOT_TTL_MS, generatePublicSnapshot } from './generate';

const argument = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

async function main(): Promise<void> {
  const dbPath = argument('db');
  const outDir = argument('out');
  if (!dbPath || !outDir) {
    process.stderr.write('usage: cli.ts --db <database file> --out <directory> [--ttl-hours N]\n');
    process.exit(2);
  }
  const resolvedDb = path.resolve(dbPath);
  if (!fs.existsSync(resolvedDb)) {
    process.stderr.write(`No database at ${resolvedDb}\n`);
    process.exit(2);
  }
  const ttlHours = argument('ttl-hours');
  const ttlMs = ttlHours ? Number(ttlHours) * 60 * 60 * 1000 : DEFAULT_SNAPSHOT_TTL_MS;
  if (!(ttlMs > 0)) {
    process.stderr.write('--ttl-hours must be a positive number\n');
    process.exit(2);
  }

  const db = await new Promise<sqlite3.Database>((resolve, reject) => {
    const handle = new sqlite3.Database(resolvedDb, sqlite3.OPEN_READONLY, (err) =>
      err ? reject(err) : resolve(handle)
    );
  });
  db.configure('busyTimeout', 30000);
  try {
    const result = await generatePublicSnapshot({
      db,
      outDir: path.resolve(outDir),
      now: Date.now(),
      ttlMs,
    });
    const lines = Object.entries(result.manifest.scopes).map(
      ([name, entry]) =>
        `  ${name.padEnd(20)} ${String(entry.rows).padStart(7)} rows ${String(entry.bytes).padStart(9)} bytes  ${entry.coverage}`
    );
    process.stdout.write(
      [
        `Snapshot written to ${result.manifestPath}`,
        `  source time ${result.manifest.sourceTime ?? 'unknown'}, expires ${result.manifest.expiresAt}`,
        ...lines,
        `  total ${result.totalBytes} bytes`,
        ...(result.missingSources.length
          ? [`  missing source tables: ${result.missingSources.join(', ')}`]
          : []),
        '',
      ].join('\n')
    );
  } finally {
    await new Promise<void>((resolve) => db.close(() => resolve()));
  }
}

main().catch((error) => {
  process.stderr.write(`Snapshot generation failed: ${(error as Error).message}\n`);
  process.exit(1);
});
