/**
 * Build the compact sample database for the end-to-end suite.
 *
 *   npx ts-node --transpile-only src/scripts/buildSampleDb.ts \
 *     [--source ../.isolated/snapshot/tcg-prices.db] [--out ../.isolated/sample/tcg-sample.db]
 *
 * The source is opened read-only and must be a snapshot under .isolated/ or the
 * temp directory: the live database is refused. Prints the row counts and a
 * content fingerprint; building twice from the same source gives the same
 * fingerprint. A manifest with the same information is written next to the
 * output so the test harness can tell which build it is running against.
 */
import fs from 'fs';
import path from 'path';
import { buildSampleDatabase } from '../testSupport/sampleDb';
import { DEFAULT_SAMPLE_SPEC } from '../testSupport/sampleSpec';

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const REPO_ROOT = path.resolve(__dirname, '../../..');

function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return path.resolve(value ?? fallback);
}

async function main(): Promise<void> {
  const sourcePath = argument('source', path.join(REPO_ROOT, '.isolated/snapshot/tcg-prices.db'));
  const outputPath = argument('out', path.join(REPO_ROOT, '.isolated/sample/tcg-sample.db'));

  print(`source ${sourcePath}`);
  print(`output ${outputPath}`);
  const result = await buildSampleDatabase({
    sourcePath,
    outputPath,
    log: print,
  });

  print('\nrows');
  const width = Math.max(...Object.keys(result.rowCounts).map((name) => name.length));
  for (const [table, rows] of Object.entries(result.rowCounts).sort()) {
    print(`  ${table.padEnd(width)}  ${String(rows).padStart(9)}`);
  }
  print(
    `\nselection  ${result.selection.prints} curated prints, ${result.selection.cohortPrints} cohort prints, ${result.selection.cards} cards, latest date ${result.selection.latestDate ?? 'none'}`
  );
  print(`size       ${(result.bytes / 1024 / 1024).toFixed(1)} MB`);
  print(`fingerprint ${result.fingerprint}`);

  fs.writeFileSync(
    `${outputPath}.manifest.json`,
    `${JSON.stringify(
      {
        fingerprint: result.fingerprint,
        bytes: result.bytes,
        selection: result.selection,
        spec: DEFAULT_SAMPLE_SPEC,
        rowCounts: result.rowCounts,
      },
      null,
      2
    )}\n`
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
