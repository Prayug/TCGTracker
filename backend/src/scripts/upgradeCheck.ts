/**
 * Upgrade check: proves that bringing an existing database up to this code's
 * schema does not lose or rewrite anything a person owns.
 *
 *   TCG_ISOLATED=1 DATABASE_PATH=/abs/path/.isolated/run/upgrade/tcg.db PORT=4999 \
 *     npx ts-node --transpile-only src/scripts/upgradeCheck.ts [--allow table ...] [--expect-noop]
 *
 * It only runs in isolated mode, so the path must be a disposable copy under
 * `.isolated/` or the OS temp directory. Never point it at a live database.
 *
 * What it does:
 *   1. fingerprints every table that existed before the upgrade (row count, and
 *      for personal tables a SHA-256 over the original columns in rowid order)
 *   2. runs the same two steps the server runs at boot (create tables, then migrations)
 *   3. fingerprints the same tables over the same original columns again
 *
 * Run it a second time with `--expect-noop` to prove a second boot changes
 * nothing: no migration applied, no table added, no value touched.
 *
 * It prints counts and digests only. Row contents are never printed.
 */
import '../isolated/preflight';
import crypto from 'crypto';
import { isIsolatedEnv } from '../isolated/isolation';

interface Fingerprint {
  table: string;
  rows: number;
  columns: string[];
  /** null when the table is market data too large to hash; rows are still counted. */
  digest: string | null;
  personal: boolean;
}

/** Tables that hold what a person owns or wrote, by name. */
const PERSONAL_TABLES = new Set([
  'users',
  'user_collections',
  'portfolio_lots',
  'binders',
  'binder_slots',
  'price_alerts',
  'user_watchlists',
  'trades',
  'saved_ebay_deals',
  'grading_results',
  'grading_feedback',
  'deal_watch_alerts',
  'deal_watch_state',
]);

/** A column that ties a row to an account marks the table as personal too. */
const OWNER_COLUMNS = new Set(['userid', 'user_id', 'ownerid', 'owner_id']);

/** Largest market-data table this script hashes in full. Bigger ones are counted only. */
const HASH_ROW_LIMIT = 200_000;
const PAGE_ROWS = 500;

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const out = (line: string) => process.stdout.write(`${line}\n`);

async function main(): Promise<void> {
  if (!isIsolatedEnv()) {
    console.error('upgradeCheck only runs with TCG_ISOLATED=1 against a disposable copy.');
    process.exit(2);
  }
  const allow = new Set<string>();
  let expectNoop = false;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--allow' && argv[i + 1]) allow.add(argv[++i]);
    else if (argv[i] === '--expect-noop') expectNoop = true;
  }

  // Imported after the preflight so the database module reads the isolated path.
  const { getDb, initializeDatabase } = await import('../db/database');
  const db = getDb();
  const all = <T>(sql: string, params: unknown[] = []) =>
    new Promise<T[]>((resolve, reject) =>
      db.all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows ?? []) as T[])))
    );

  const listTables = async () =>
    (
      await all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
    ).map((r) => r.name);

  const columnsOf = async (table: string) =>
    (await all<{ name: string }>(`SELECT name FROM pragma_table_info(${quote(table)})`)).map(
      (r) => r.name
    );

  const fingerprint = async (table: string, columns: string[]): Promise<Fingerprint> => {
    const personal =
      PERSONAL_TABLES.has(table) || columns.some((c) => OWNER_COLUMNS.has(c.toLowerCase()));
    const [{ n }] = await all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${quote(table)}`);
    if (!personal && n > HASH_ROW_LIMIT) {
      return { table, rows: n, columns, digest: null, personal };
    }
    const hash = crypto.createHash('sha256');
    const select = columns.map(quote).join(', ');
    // Read in pages keyed by rowid so memory stays flat on wide cache tables.
    let last: number | null = null;
    for (;;) {
      const page: Array<Record<string, unknown>> = await all<Record<string, unknown>>(
        `SELECT rowid AS __rowid, ${select} FROM ${quote(table)}` +
          (last === null ? '' : ' WHERE rowid > ?') +
          ` ORDER BY rowid LIMIT ${PAGE_ROWS}`,
        last === null ? [] : [last]
      );
      if (page.length === 0) break;
      for (const row of page) {
        for (const column of columns) {
          const value = row[column];
          const text =
            value === null || value === undefined
              ? '\u0000null'
              : Buffer.isBuffer(value)
                ? `\u0000blob:${value.toString('hex')}`
                : `${typeof value}:${String(value)}`;
          hash.update(text);
          hash.update('\u0001');
        }
        hash.update('\u0002');
      }
      last = page[page.length - 1].__rowid as number;
      if (page.length < PAGE_ROWS) break;
    }
    return { table, rows: n, columns, digest: hash.digest('hex'), personal };
  };

  const snapshot = async (tables: Array<{ table: string; columns: string[] }>) => {
    const out: Fingerprint[] = [];
    for (const { table, columns } of tables) out.push(await fingerprint(table, columns));
    return out;
  };

  const tablesBefore = await listTables();
  if (tablesBefore.length === 0) {
    console.error('The database has no tables: nothing to upgrade. Point this at a copy.');
    process.exit(2);
  }
  const shape: Array<{ table: string; columns: string[] }> = [];
  for (const table of tablesBefore) shape.push({ table, columns: await columnsOf(table) });

  const appliedBefore = (
    await all<{ id: number }>('SELECT id FROM migrations ORDER BY id').catch(() => [])
  ).map((r) => r.id);

  out(`upgradeCheck: ${tablesBefore.length} tables before the upgrade`);
  const before = await snapshot(shape);

  // The same two steps the server takes at boot (src/index.ts).
  await initializeDatabase();
  const { runMigrations, migrations } = await import('../db/migrations');
  await runMigrations(db);
  const after = await snapshot(shape);
  const tablesAfter = await listTables();
  const appliedAfter = (await all<{ id: number }>('SELECT id FROM migrations ORDER BY id')).map(
    (r) => r.id
  );

  const problems: string[] = [];
  const lines: string[] = [];
  for (let i = 0; i < before.length; i += 1) {
    const b = before[i];
    const a = after[i];
    if (!tablesAfter.includes(b.table)) {
      problems.push(`${b.table}: table no longer exists`);
      continue;
    }
    const missing = b.columns.filter((col) => !a.columns.includes(col));
    if (missing.length) problems.push(`${b.table}: columns removed (${missing.join(', ')})`);
    const allowed = allow.has(b.table);
    if (a.rows < b.rows) problems.push(`${b.table}: lost rows (${b.rows} -> ${a.rows})`);
    if (b.personal && a.rows !== b.rows && !allowed) {
      problems.push(`${b.table}: personal table changed row count (${b.rows} -> ${a.rows})`);
    }
    if (b.digest && a.digest && b.digest !== a.digest && !allowed) {
      problems.push(
        `${b.table}: existing values were rewritten${b.personal ? ' (personal table)' : ''}`
      );
    }
    if (expectNoop && (a.rows !== b.rows || a.digest !== b.digest)) {
      problems.push(`${b.table}: a second boot changed it again (not idempotent)`);
    }
    if (b.personal || a.rows !== b.rows || (b.digest && b.digest !== a.digest)) {
      lines.push(
        `  ${b.table.padEnd(28)} rows ${String(b.rows).padStart(8)} -> ${String(a.rows).padStart(8)}  ${
          b.digest === null
            ? 'counted only'
            : b.digest === a.digest
              ? 'values unchanged'
              : 'VALUES CHANGED'
        }${b.personal ? '  personal' : ''}`
      );
    }
  }

  const added = tablesAfter.filter((t) => !tablesBefore.includes(t));
  const newMigrations = appliedAfter.filter((id) => !appliedBefore.includes(id));
  const pending = migrations.map((m) => m.id).filter((id) => !appliedAfter.includes(id));
  if (pending.length) {
    problems.push(`migrations known to the code were not applied: ${pending.join(', ')}`);
  }
  if (expectNoop && newMigrations.length) {
    problems.push(`a second boot applied migrations again: ${newMigrations.join(', ')}`);
  }
  if (expectNoop && added.length) {
    problems.push(`a second boot added tables: ${added.join(', ')}`);
  }
  out(`migrations applied by this upgrade: ${newMigrations.join(', ') || 'none'}`);
  out(`tables added: ${added.join(', ') || 'none'}`);
  out('tables that hold personal data, or changed:');
  out(lines.join('\n') || '  none');

  if (problems.length) {
    console.error(`\nUPGRADE CHECK FAILED (${problems.length})`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  out(
    expectNoop
      ? '\nUPGRADE CHECK PASSED: a second boot changed nothing.'
      : '\nUPGRADE CHECK PASSED: nothing existing was lost or rewritten.'
  );
  process.exit(0);
}

main().catch((error) => {
  console.error('upgradeCheck crashed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
