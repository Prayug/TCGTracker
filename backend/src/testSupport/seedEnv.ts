/**
 * Import this first in the seed builder. It points the process at the output
 * file as an isolated database before anything reads the environment, and it
 * refuses any output that is not under an .isolated/ directory or the temp
 * directory, so the builder can never write to a real database.
 */
import fs from 'fs';
import path from 'path';
import { isIsolatedDatabasePath } from '../isolated/isolation';

const flag = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const repoRoot = path.resolve(__dirname, '..', '..', '..');
export const seedOutputPath = path.resolve(
  flag('out') ?? path.join(repoRoot, '.isolated', 'seed', 'tcg-seed.db')
);
export const seedAsOfFlag = flag('as-of');

if (!isIsolatedDatabasePath(seedOutputPath)) {
  console.error(
    `Refusing to write "${seedOutputPath}": the seed database must be under an .isolated/ directory or the temp directory.`
  );
  process.exit(1);
}

fs.mkdirSync(path.dirname(seedOutputPath), { recursive: true });
for (const suffix of ['', '-wal', '-shm', '-journal']) {
  fs.rmSync(`${seedOutputPath}${suffix}`, { force: true });
}

process.env.TCG_ISOLATED = '1';
process.env.TCG_ISOLATED_CREATE_DB = '1';
process.env.TCG_ISOLATED_STORAGE =
  process.env.TCG_ISOLATED_STORAGE || path.join(path.dirname(seedOutputPath), 'storage');
process.env.DATABASE_PATH = seedOutputPath;
process.env.PORT = process.env.PORT || '0';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
