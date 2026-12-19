/**
 * Markdown rendering of a data inventory. Aggregates only; pure and
 * deterministic so the same inventory always renders the same report.
 */

import type {
  CalendarCoverage,
  DataInventory,
  PointInTime,
  PointInTimeVerdict,
  PriceTableInventory,
  SimpleTableInventory,
} from './inventory';
import type { CohortRow } from './seriesStats';

/**
 * JSON with one line per record: a leaf object or a list of plain values stays
 * on one line, so the file diffs row by row without a line per number.
 */
export function compactJson(value: unknown, indent = ''): string {
  const isPlain = (v: unknown) => v === null || typeof v !== 'object';
  if (isPlain(value)) return JSON.stringify(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.every(isPlain)) return JSON.stringify(value);
    return `[\n${value.map((v) => inner + compactJson(v, inner)).join(',\n')}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, v]) => v !== undefined
  );
  if (entries.every(([, v]) => isPlain(v))) return JSON.stringify(Object.fromEntries(entries));
  return `{\n${entries
    .map(([k, v]) => `${inner}${JSON.stringify(k)}: ${compactJson(v, inner)}`)
    .join(',\n')}\n${indent}}`;
}

const VERDICT_COPY: Record<PointInTimeVerdict, string> = {
  point_in_time: 'Point-in-time: rows record when they were written',
  observation_date_only: 'Observation date only: no record of when a row arrived',
  rewritten_in_place: 'Rewritten in place: past states are not recoverable',
  current_snapshot_only: 'Current snapshot only: earlier values are overwritten or deleted',
  empty: 'Empty or absent',
};

const DIMENSION_TITLES: Record<string, string> = {
  overall: 'All series',
  source: 'By source',
  gameLanguage: 'By game and language',
  grade: 'By grader and grade',
  priceTier: 'By price tier (median price of the series)',
  liquidityProxy: 'By liquidity proxy (how often the mark changes)',
};

const DIMENSION_ORDER = [
  'overall',
  'source',
  'grade',
  'gameLanguage',
  'priceTier',
  'liquidityProxy',
];

function int(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function pct(shareValue: number): string {
  return `${(shareValue * 100).toFixed(1)}%`;
}

function table(headers: string[], rows: string[][]): string {
  if (rows.length === 0) return '_No rows._\n';
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n') + '\n';
}

function calendarTable(calendar: CalendarCoverage[]): string {
  return table(
    ['Key', 'Rows', 'First date', 'Last date', 'Days with data', 'Days missing', 'Longest gap'],
    calendar.map((c) => [
      c.key,
      int(c.rows),
      c.firstDate,
      c.lastDate,
      int(c.daysWithData),
      int(c.missingDays),
      c.longestGaps[0]
        ? `${c.longestGaps[0].missingDays} days after ${c.longestGaps[0].after}`
        : 'none',
    ])
  );
}

function cohortTable(cohorts: Record<string, CohortRow[]>, stride: number): string {
  const estimate = stride > 1 ? ' (est.)' : '';
  const dimensions = [
    ...DIMENSION_ORDER.filter((d) => cohorts[d]),
    ...Object.keys(cohorts)
      .filter((d) => !DIMENSION_ORDER.includes(d))
      .sort(),
  ];
  const horizons = cohorts.overall?.[0]?.effectiveSample.map((e) => e.horizonDays) ?? [];
  const rows: string[][] = [];
  for (const d of dimensions) {
    for (const r of cohorts[d]) {
      rows.push([
        DIMENSION_TITLES[d] ?? d,
        r.key,
        int(r.seriesEstimated),
        int(r.observationsEstimated),
        r.firstDate,
        r.lastDate,
        int(r.independentPriceChanges),
        pct(r.seriesSampled > 0 ? r.seriesWithAnyChange / r.seriesSampled : 0),
        pct(r.nonStaleShare),
        String(r.medianObservationsPerSeries),
        pct(r.missingShare),
        ...r.effectiveSample.map((e) => `${int(e.resolvedWindows)} (${int(e.movedWindows)})`),
        r.effectiveSample.map((e) => String(e.dateBlocks)).join(' / '),
      ]);
    }
  }
  return table(
    [
      'Group',
      'Cohort',
      `Series${estimate}`,
      `Observations${estimate}`,
      'First',
      'Last',
      'Price changes (sample)',
      'Series that ever change',
      'Non-stale obs.',
      'Median obs. per series',
      'Days missing',
      ...horizons.map((h) => `${h}d windows (moved)`),
      `Date blocks ${horizons.join('/')}`,
    ],
    rows
  );
}

function pointInTime(p: PointInTime): string {
  const lines = [
    `Point in time: **${VERDICT_COPY[p.verdict]}.** ` +
      `Observation columns: ${p.observationColumns.length ? p.observationColumns.join(', ') : 'none'}. ` +
      `Ingestion columns: ${p.ingestionColumns.length ? p.ingestionColumns.join(', ') : 'none'}.`,
    '',
  ];
  for (const e of p.evidence) lines.push(`- ${e}`);
  return lines.join('\n') + '\n';
}

function cell(v: unknown): string {
  return v == null ? 'none' : typeof v === 'number' ? int(v) : String(v);
}

function priceTableSection(t: PriceTableInventory): string {
  const out: string[] = [`## ${t.table}`, ''];
  if (!t.present) {
    out.push('Not present in this database.', '');
    return out.join('\n');
  }
  out.push(
    `Series key: ${t.seriesKey}. ${int(t.seriesUniverse)} ids in the table; per-series figures read ` +
      (t.sampleStride > 1
        ? `every ${t.sampleStride}th id (${int(t.seriesSampled)} series), so they are sample estimates.`
        : `all of them (${int(t.seriesSampled)} series), so they are exact.`),
    '',
    'Calendar coverage, exact, from every row (days per month are in the JSON):',
    '',
    calendarTable(t.calendar)
  );
  const fields = Object.entries(t.fieldMissingness);
  if (fields.length > 0) {
    out.push(
      `Missing on the ${int(fields[0][1].rows)} rows read: ` +
        fields.map(([field, f]) => `${field} ${pct(f.share)}`).join(', ') +
        '.',
      ''
    );
  }
  out.push(
    'Per-series evidence. Windows are non-overlapping forward labels in the sample, with those whose price moved in brackets:',
    '',
    cohortTable(t.cohorts, t.sampleStride),
    pointInTime(t.pointInTime)
  );
  return out.join('\n');
}

function simpleTableSection(t: SimpleTableInventory): string {
  const out: string[] = [`## ${t.table}`, ''];
  if (!t.present) {
    out.push('Not present in this database.', '');
    return out.join('\n');
  }
  const facts = Object.entries(t.facts);
  if (facts.length > 0) {
    out.push(facts.map(([k, v]) => `${k} ${cell(v)}`).join('; ') + '.', '');
  }
  if (t.breakdown && t.breakdown.length > 0) {
    const headers = Object.keys(t.breakdown[0]);
    out.push(
      table(
        headers,
        t.breakdown.map((row) => headers.map((h) => cell(row[h])))
      )
    );
  }
  out.push(pointInTime(t.pointInTime));
  return out.join('\n');
}

/** One line per price table on its deepest feed: what a model can actually learn from. */
function headlineLimits(inventory: DataInventory): string[] {
  const lines: string[] = [];
  for (const t of inventory.priceTables) {
    if (!t.present) continue;
    const candidates = t.cohorts.source ?? t.cohorts.grade ?? t.cohorts.overall ?? [];
    const deepest = [...candidates].sort(
      (a, b) => b.observationsSampled - a.observationsSampled || a.key.localeCompare(b.key)
    )[0];
    if (!deepest) continue;
    const horizons = deepest.effectiveSample.map((e) => e.horizonDays).join(' / ');
    const blocks = deepest.effectiveSample.map((e) => e.dateBlocks).join(' / ');
    const everChange =
      deepest.seriesSampled > 0 ? deepest.seriesWithAnyChange / deepest.seriesSampled : 0;
    lines.push(
      `- **${t.table}**, largest cohort "${deepest.key}" (${deepest.firstDate} to ${deepest.lastDate}): ` +
        `${pct(everChange)} of its series ever change price, ${pct(deepest.nonStaleShare)} of its observations fall within a week of a change, ` +
        `${pct(deepest.missingShare)} of its series-days have no quote, and its dates hold at most ${blocks} non-overlapping periods at ${horizons} days.`
    );
  }
  const volume = inventory.priceTables
    .filter((t) => t.present && t.fieldMissingness.volume)
    .map((t) => `${t.table} ${pct(t.fieldMissingness.volume.share)}`);
  if (volume.length > 0) {
    lines.push(`- Sales volume is missing on: ${volume.join(', ')} of rows read.`);
  }
  return lines;
}

export function renderInventoryMarkdown(inventory: DataInventory): string {
  const out: string[] = [
    '# Data inventory',
    '',
    'What the stored market data can support, measured on a read-only database. Aggregates only.',
    'Regenerate with:',
    '',
    '```',
    'cd backend && npx ts-node --transpile-only src/research/inventory/cli.ts --db ../.isolated/snapshot/tcg-prices.db',
    '```',
    '',
    `Database file: ${inventory.database.file} (${int(inventory.database.sizeBytes)} bytes). ` +
      `Dataset fingerprint: \`${inventory.database.fingerprint}\`. ` +
      `Series sample target: ${inventory.options.seriesSampleTarget || 'all series'}; seed ${inventory.options.seed}.`,
    '',
    '## How to read this',
    '',
  ];
  for (const [term, meaning] of Object.entries(inventory.definitions)) {
    out.push(`- **${term}**: ${meaning}`);
  }
  const limits = headlineLimits(inventory);
  if (limits.length > 0) out.push('', '## Headline limits', '', ...limits);
  out.push('', '## At a glance', '');
  out.push(
    table(
      ['Table', 'Rows', 'First date', 'Last date', 'Point in time'],
      [
        ...inventory.priceTables.map((t) => {
          const rows = t.calendar.reduce((s, c) => s + c.rows, 0);
          const first = t.calendar.map((c) => c.firstDate).sort()[0] ?? 'none';
          const last =
            t.calendar
              .map((c) => c.lastDate)
              .sort()
              .slice(-1)[0] ?? 'none';
          return [t.table, int(rows), first, last, VERDICT_COPY[t.pointInTime.verdict]];
        }),
        ...inventory.otherTables.map((t) => [
          t.table,
          int(t.rows),
          '',
          '',
          VERDICT_COPY[t.pointInTime.verdict],
        ]),
      ]
    )
  );
  for (const t of inventory.priceTables) out.push(priceTableSection(t));
  for (const t of inventory.otherTables) out.push(simpleTableSection(t));
  return (
    out
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd() + '\n'
  );
}
