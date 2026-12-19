/**
 * Data inventory command.
 *
 *   npx ts-node --transpile-only src/research/inventory/cli.ts --db <path>
 *       [--json <out.json>] [--md <out.md>] [--sample <series per table, 0 = all>] [--seed <n>]
 *
 * Opens the database read-only and refuses anything that is not a snapshot or
 * a private clone (see guard.ts). Defaults write to docs/moonshot/research/.
 */

import fs from 'fs';
import path from 'path';
import { ReadOnlyDb } from './db';
import { guardResearchDatabase } from './guard';
import { buildDataInventory, DEFAULT_INVENTORY_OPTIONS } from './inventory';
import { compactJson, renderInventoryMarkdown } from './report';

interface CliArgs {
  db: string;
  json: string;
  md: string;
  sample: number;
  seed: number;
}

export function parseArgs(argv: string[], repoRoot: string): CliArgs {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!flag.startsWith('--')) throw new Error(`Unexpected argument "${flag}".`);
    const value = argv[i + 1];
    if (value == null || value.startsWith('--')) throw new Error(`${flag} needs a value.`);
    args.set(flag.slice(2), value);
    i += 1;
  }
  const known = new Set(['db', 'json', 'md', 'sample', 'seed']);
  for (const key of args.keys()) {
    if (!known.has(key)) throw new Error(`Unknown option --${key}.`);
  }
  const db = args.get('db');
  if (!db) throw new Error('--db <path to a snapshot or private clone> is required.');
  const number = (key: string, fallback: number): number => {
    const raw = args.get(key);
    if (raw == null) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0)
      throw new Error(`--${key} must be a whole number, 0 or more.`);
    return n;
  };
  const research = path.join(repoRoot, 'docs', 'moonshot', 'research');
  return {
    db,
    json: args.get('json') ?? path.join(research, 'data-inventory.json'),
    md: args.get('md') ?? path.join(research, 'data-inventory.md'),
    sample: number('sample', DEFAULT_INVENTORY_OPTIONS.seriesSampleTarget),
    seed: number('seed', DEFAULT_INVENTORY_OPTIONS.seed),
  };
}

export async function runInventory(args: CliArgs, log: (m: string) => void): Promise<void> {
  const guarded = guardResearchDatabase(args.db);
  const db = await ReadOnlyDb.open(guarded.uri);
  try {
    const inventory = await buildDataInventory(
      db,
      { file: path.basename(guarded.path), sizeBytes: guarded.sizeBytes },
      { seriesSampleTarget: args.sample, seed: args.seed, log }
    );
    for (const file of [args.json, args.md]) fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(args.json, `${compactJson(inventory)}\n`);
    fs.writeFileSync(args.md, renderInventoryMarkdown(inventory));
    log(`wrote ${args.json}`);
    log(`wrote ${args.md}`);
  } finally {
    await db.close();
  }
}

if (require.main === module) {
  const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
  const log = (message: string) => process.stderr.write(`[inventory] ${message}\n`);
  Promise.resolve()
    .then(() => runInventory(parseArgs(process.argv.slice(2), repoRoot), log))
    .catch((err: Error) => {
      process.stderr.write(`${err.message}\n`);
      process.exitCode = 1;
    });
}
