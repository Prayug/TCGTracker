import fs from 'fs';
import path from 'path';
import { BENCHMARK_CATALOG, LABELLED_LISTINGS } from '../deals/fixtures/labelledListings';
import {
  BENCHMARK_CLASSES,
  formatBenchmarkReport,
  runMatchBenchmark,
  type BenchmarkReport,
} from '../deals/matchBenchmark';

/**
 * Precision benchmark over the hand-labelled synthetic listings.
 *
 * Set DEAL_BENCH_REPORT=/some/dir to also write the table and every miss there.
 */
describe('listing match precision benchmark', () => {
  let report: BenchmarkReport;

  beforeAll(() => {
    report = runMatchBenchmark(LABELLED_LISTINGS, BENCHMARK_CATALOG);
    const dir = process.env.DEAL_BENCH_REPORT;
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      const misses = LABELLED_LISTINGS.map((listing, index) => ({
        listing,
        prediction: report.predictions[index],
      }))
        .filter(({ listing, prediction }) =>
          listing.truth.class === 'exact'
            ? prediction.outcome !== 'accept'
            : prediction.predicted !== listing.truth.class
        )
        .map(
          ({ listing, prediction }) =>
            `[${listing.truth.class}] ${listing.title} -> ${prediction.outcome} ${prediction.predicted ?? ''} ${prediction.print ?? ''} (${prediction.detail ?? ''})`
        );
      fs.writeFileSync(
        path.join(dir, 'match-benchmark.txt'),
        `${formatBenchmarkReport(report)}\n\nNot decided as labelled:\n${misses.join('\n')}\n`
      );
      fs.writeFileSync(
        path.join(dir, 'match-benchmark.json'),
        JSON.stringify({ ...report, predictions: undefined }, null, 2)
      );
    }
  });

  it('labels every class with enough cases to mean something', () => {
    for (const cls of BENCHMARK_CLASSES) {
      const row = report.classes.find((c) => c.class === cls);
      expect(row?.support).toBeGreaterThanOrEqual(6);
    }
    expect(report.cases).toBeGreaterThanOrEqual(120);
  });

  it('never accepts a listing as the wrong print, grade or thing', () => {
    expect(report.wrongAccepts).toEqual([]);
    expect(report.acceptPrecision).toBe(1);
  });

  it('keeps every hard negative out of the deal feed', () => {
    for (const row of report.classes) {
      if (row.class === 'exact') continue;
      expect({ class: row.class, wrongAccepts: row.wrongAccepts }).toEqual({
        class: row.class,
        wrongAccepts: 0,
      });
    }
  });

  it('accepts most well-described singles without a person', () => {
    // Six of the exact cases leave out the set, the print or carry a signature,
    // so review is the right call for them and the ceiling is 36 of 42.
    expect(report.exactRecall).toBeGreaterThanOrEqual(0.8);
  });

  it('names the reason for each exclusion class', () => {
    for (const cls of ['proxy_custom', 'lot', 'sealed', 'accessory', 'wrong_language'] as const) {
      const row = report.classes.find((c) => c.class === cls)!;
      expect({ class: cls, recall: row.recall }).toEqual({ class: cls, recall: 1 });
      expect(row.precision).toBeGreaterThanOrEqual(0.9);
    }
    expect(report.classes.find((c) => c.class === 'grade_unclear')?.recall).toBe(1);
  });
});
