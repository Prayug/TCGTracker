/**
 * Derived figures for the market overview, from the served payload only:
 * breadth, the exact rows behind a segment and their dollar contribution, what
 * was left out and why, dollar-large versus percent-large moves, and a
 * collector's own scope. Pure and deterministic; amounts in integer cents.
 */
import type { MoneyFlowCohort } from '@tcgtracker/shared';
import type {
  MoneyFlowMarket,
  MoneyFlowMember,
  MoneyFlowPayload,
} from '../../../services/moneyFlowApi';
import type { MoverMarketStatus } from '../../../services/moversApi';
import { toVariantKey } from '../../../utils/topMovers';

/* ------------------------------------------------------------------ rows */

export interface FlowRows {
  rows: MoneyFlowMember[];
  /** Prints in the read; rows.length can be smaller when the server capped the list. */
  total: number;
  /** Every tracked print is in rows. */
  complete: boolean;
  /** Flat prints known only as a count (older servers list moves, not flat rows). */
  unlistedFlat: number;
}

const cents = (dollars: number) => Math.round(dollars * 100);

/**
 * The tracked prints behind the overview. Older servers send only the two
 * ranked tapes; their rows are used and the read says it is not complete.
 */
export function flowRows(data: MoneyFlowPayload): FlowRows {
  if (Array.isArray(data.members)) {
    const total = data.membersTotal ?? data.members.length;
    return {
      rows: data.members,
      total,
      complete: data.members.length >= total,
      unlistedFlat: 0,
    };
  }
  const rows: MoneyFlowMember[] = [...data.topGainers, ...data.topLosers].map((r) => ({
    key: `${r.finish}:${r.cardId ?? r.productName}:${r.setName ?? ''}`,
    cardId: r.cardId,
    name: r.productName,
    setId: null,
    setName: r.setName,
    finish: r.finish,
    era: r.era,
    specials: r.specials ?? [],
    previousCents: cents(r.previousPrice),
    currentCents: cents(r.currentPrice),
    moveCents: cents(r.currentPrice) - cents(r.previousPrice),
    changePercent: r.changePercent,
  }));
  const total = data.summary.trackedCount;
  const unlistedFlat = data.summary.flatCount;
  return { rows, total, complete: rows.length + unlistedFlat >= total, unlistedFlat };
}

/* --------------------------------------------------------------- breadth */

export interface BreadthBucket {
  key: string;
  label: string;
  count: number;
  /** Share of the prints counted, or null when none were counted. */
  sharePct: number | null;
}

export interface Breadth {
  rising: number;
  flat: number;
  falling: number;
  total: number;
  /** Shares are null, not 0, when no print qualified. */
  risingPct: number | null;
  fallingPct: number | null;
  flatPct: number | null;
  /** Median of the prints that moved; null when none moved. */
  medianMovePct: number | null;
  buckets: BreadthBucket[];
}

const BUCKETS: Array<{ key: string; label: string; min: number | null; max: number | null }> = [
  { key: 'lt_n10', label: 'Down 10% or more', min: null, max: -10 },
  { key: 'n10_n5', label: 'Down 5 to 10%', min: -10, max: -5 },
  { key: 'n5_0', label: 'Down under 5%', min: -5, max: 0 },
  { key: 'flat', label: 'Unchanged', min: 0, max: 0 },
  { key: '0_5', label: 'Up under 5%', min: 0, max: 5 },
  { key: '5_10', label: 'Up 5 to 10%', min: 5, max: 10 },
  { key: 'gt_10', label: 'Up 10% or more', min: 10, max: null },
];

function bucketOf(pct: number): string {
  if (pct === 0) return 'flat';
  if (pct < 0) return pct <= -10 ? 'lt_n10' : pct <= -5 ? 'n10_n5' : 'n5_0';
  return pct >= 10 ? 'gt_10' : pct >= 5 ? '5_10' : '0_5';
}

const share = (n: number, total: number) =>
  total > 0 ? Math.round((n / total) * 1000) / 10 : null;

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const value = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(value * 100) / 100;
}

/**
 * Breadth of the whole read from the server's own counts, for when the rows on
 * hand are only part of it (a capped list, or the device's saved copy). The
 * largest moves alone would undercount small and unchanged prints.
 */
export function summaryBreadth(data: MoneyFlowPayload): Breadth {
  const s = data.summary;
  const total = s.trackedCount;
  const served = new Map((data.breadthBuckets ?? []).map((b) => [b.key, b]));
  // Servers before the unchanged bucket served six buckets with other labels.
  const sameLayout = BUCKETS.every((b) => served.has(b.key));
  const buckets = sameLayout
    ? BUCKETS.map((b) => {
        const count = served.get(b.key)?.count ?? 0;
        return { key: b.key, label: b.label, count, sharePct: share(count, total) };
      })
    : (data.breadthBuckets ?? []).map((b) => ({
        key: b.key,
        label: b.label,
        count: b.count,
        sharePct: share(b.count, total),
      }));
  return {
    rising: s.risingCount,
    flat: s.flatCount,
    falling: s.fallingCount,
    total,
    risingPct: share(s.risingCount, total),
    fallingPct: share(s.fallingCount, total),
    flatPct: share(s.flatCount, total),
    medianMovePct: s.medianMovePct,
    buckets,
  };
}

export function breadthOf(rows: MoneyFlowMember[], unlistedFlat = 0): Breadth {
  const counts = new Map<string, number>(BUCKETS.map((b) => [b.key, 0]));
  let rising = 0;
  let falling = 0;
  let flat = unlistedFlat;
  for (const row of rows) {
    if (row.changePercent > 0) rising += 1;
    else if (row.changePercent < 0) falling += 1;
    else flat += 1;
    const key = bucketOf(row.changePercent);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  counts.set('flat', (counts.get('flat') ?? 0) + unlistedFlat);
  const total = rising + falling + flat;
  return {
    rising,
    flat,
    falling,
    total,
    risingPct: share(rising, total),
    fallingPct: share(falling, total),
    flatPct: share(flat, total),
    medianMovePct: median(rows.filter((r) => r.changePercent !== 0).map((r) => r.changePercent)),
    buckets: BUCKETS.map((b) => ({
      key: b.key,
      label: b.label,
      count: counts.get(b.key) ?? 0,
      sharePct: share(counts.get(b.key) ?? 0, total),
    })),
  };
}

/* ---------------------------------------------------------- contribution */

export interface ContributionRow extends MoneyFlowMember {
  /** Share of the segment's gross dollar movement (rises plus falls), 0-100. */
  sharePct: number;
}

export interface Contribution {
  rows: ContributionRow[];
  count: number;
  netCents: number;
  upCents: number;
  /** Sum of the falls, as a negative number. */
  downCents: number;
}

/** A segment of the overview: an era, a finish, both, or a special group. */
export type SegmentRef = Pick<MoneyFlowCohort, 'era' | 'finish' | 'special'>;

export function inSegment(row: MoneyFlowMember, segment: SegmentRef | null): boolean {
  if (!segment) return true;
  if (segment.era && row.era !== segment.era) return false;
  if (segment.finish && row.finish !== segment.finish) return false;
  if (segment.special && !(row.specials ?? []).includes(segment.special)) return false;
  return true;
}

/** The exact rows behind a segment, largest dollar moves first, with their share of the movement. */
export function contributionOf(rows: MoneyFlowMember[], segment: SegmentRef | null): Contribution {
  const members = rows.filter((r) => inSegment(r, segment));
  let upCents = 0;
  let downCents = 0;
  for (const r of members) {
    if (r.moveCents > 0) upCents += r.moveCents;
    else downCents += r.moveCents;
  }
  const gross = upCents - downCents;
  return {
    rows: [...members]
      .sort((a, b) => Math.abs(b.moveCents) - Math.abs(a.moveCents) || a.key.localeCompare(b.key))
      .map((r) => ({
        ...r,
        sharePct: gross > 0 ? Math.round((Math.abs(r.moveCents) / gross) * 1000) / 10 : 0,
      })),
    count: members.length,
    netCents: upCents + downCents,
    upCents,
    downCents,
  };
}

export interface SegmentLine {
  cohort: MoneyFlowCohort;
  /** Prints in the segment (the whole read's count when `listed` is smaller). */
  count: number;
  /** Prints of the segment on hand to open; smaller than count when the list is partial. */
  listed: number;
  netCents: number;
  medianPct: number | null;
}

/**
 * The segments as ranked bars of their summed price change. From the rows on
 * hand when they are the whole read or a collector's scope; from the server's
 * segment totals when the rows are only the largest moves of the whole read.
 */
export function segmentLines(
  cohorts: MoneyFlowCohort[],
  rows: MoneyFlowMember[],
  useServerTotals: boolean
): SegmentLine[] {
  return cohorts
    .map((cohort) => {
      const c = contributionOf(rows, cohort);
      if (useServerTotals) {
        return {
          cohort,
          count: cohort.sampleSize,
          listed: c.count,
          netCents: cents(cohort.netDollarMove),
          medianPct: cohort.medianReturnPct,
        };
      }
      return {
        cohort,
        count: c.count,
        listed: c.count,
        netCents: c.netCents,
        medianPct: median(c.rows.map((r) => r.changePercent)),
      };
    })
    .filter((l) => l.count > 0)
    .sort((a, b) => b.netCents - a.netCents || a.cohort.id.localeCompare(b.cohort.id));
}

/* ----------------------------------------------------------- move scale */

export interface MoveScale {
  /** A move of at least this many cents is large in dollars. */
  largeCents: number;
  /** A move of at least this percent is large in percent. */
  highPct: number;
}

/**
 * One fixed rule for every view and window, so a label means the same thing on
 * a big read and a small one: $25 or more is large in dollars, 10% or more
 * either way is a high percent.
 */
export const MOVE_SCALE: MoveScale = { largeCents: 2500, highPct: 10 };

export type MoveSize = 'both' | 'dollars' | 'percent' | 'small';

export function moveSizeOf(row: MoneyFlowMember, scale: MoveScale): MoveSize {
  const dollars = Math.abs(row.moveCents) >= scale.largeCents;
  const percent = Math.abs(row.changePercent) >= scale.highPct;
  if (dollars && percent) return 'both';
  if (dollars) return 'dollars';
  if (percent) return 'percent';
  return 'small';
}

export const MOVE_SIZE_COPY: Record<MoveSize, string | null> = {
  both: 'Large in dollars and percent',
  dollars: 'Large in dollars',
  percent: 'High percent, small dollars',
  small: null,
};

export type RankBy = 'dollars' | 'percent';

/** Risers or fallers ranked by dollar size or percent; ties in a fixed order. */
export function rankMoves(
  rows: MoneyFlowMember[],
  side: 'up' | 'down',
  by: RankBy
): MoneyFlowMember[] {
  return rows
    .filter((r) => (side === 'up' ? r.moveCents > 0 : r.moveCents < 0))
    .sort((a, b) => {
      const primary =
        by === 'dollars'
          ? Math.abs(b.moveCents) - Math.abs(a.moveCents)
          : Math.abs(b.changePercent) - Math.abs(a.changePercent);
      return primary || a.key.localeCompare(b.key);
    });
}

/* ----------------------------------------------------------------- scope */

export type Scope = 'all' | 'holdings' | 'wishlist' | 'missing';

export interface ScopeSets {
  /** Card ids the collector holds, any finish or grade. */
  owned: ReadonlySet<string>;
  /** Card ids with an open want. */
  wanted: ReadonlySet<string>;
  /** Sets the collector has started (owns at least one card from). */
  startedSets: ReadonlySet<string>;
  /**
   * The exact prints held and wanted (see printScopeKeys). When present, My
   * cards and Wishlist match a row's own finish or grade, not only its card.
   */
  ownedPrints?: ReadonlySet<string>;
  wantedPrints?: ReadonlySet<string>;
}

const finishKey = (finish: string | null | undefined): string | null => {
  const f = finish?.trim();
  return f ? toVariantKey(f).toLowerCase() : null;
};

/**
 * Scope keys for one held or wanted copy: `raw:<card>` plus `raw:<card>:<finish>`
 * (or `raw:<card>:*` when the finish was never stated), or `psa10:<card>` for a
 * PSA 10 slab. Other graded copies match no row: the read prices raw and PSA 10.
 */
export function printScopeKeys(entry: {
  cardId: string;
  finish: string | null;
  grade?: { company: string; grade: string } | null;
}): string[] {
  if (entry.grade) {
    // "10" and "GEM MT 10" are both a 10; "8.5" is not.
    const grade = Number(/\d+(?:\.\d+)?/.exec(entry.grade.grade)?.[0]);
    const psa10 = entry.grade.company.trim().toUpperCase() === 'PSA' && grade === 10;
    return psa10 ? [`psa10:${entry.cardId}`] : [];
  }
  const f = finishKey(entry.finish);
  return [`raw:${entry.cardId}`, `raw:${entry.cardId}:${f ?? '*'}`];
}

function matchesPrint(row: MoneyFlowMember, prints: ReadonlySet<string>): boolean {
  const id = row.cardId as string;
  if (row.finish === 'psa10') return prints.has(`psa10:${id}`);
  const f = finishKey(row.variant);
  // A row from a server that does not name its finish matches any raw copy of the card.
  if (f == null) return prints.has(`raw:${id}`);
  return prints.has(`raw:${id}:*`) || prints.has(`raw:${id}:${f}`);
}

/** Missing means a card from a set you have started that you do not own yet. */
export function inScope(row: MoneyFlowMember, scope: Scope, sets: ScopeSets): boolean {
  if (scope === 'all') return true;
  const id = row.cardId;
  if (!id) return false;
  if (scope === 'holdings') {
    return sets.ownedPrints ? matchesPrint(row, sets.ownedPrints) : sets.owned.has(id);
  }
  if (scope === 'wishlist') {
    return sets.wantedPrints ? matchesPrint(row, sets.wantedPrints) : sets.wanted.has(id);
  }
  return !sets.owned.has(id) && Boolean(row.setId && sets.startedSets.has(row.setId));
}

export function scopeRows(rows: MoneyFlowMember[], scope: Scope, sets: ScopeSets) {
  return scope === 'all' ? rows : rows.filter((r) => inScope(r, scope, sets));
}

/* ------------------------------------------------------------ exclusions */

export interface ExclusionLine {
  reason: string;
  label: string;
  count: number;
}

export interface BasisCoverage {
  basis: 'raw' | 'psa10';
  label: string;
  /** Prints with a price on file for this basis. */
  universe: number | null;
  /** Prints with comparable prices at both ends of the window. */
  compared: number | null;
  asOfDate: string | null;
  baselineDate: string | null;
  elapsedDays: number | null;
  coverage: 'complete' | 'partial' | 'none' | null;
  freshness: 'current' | 'stale' | 'unknown' | null;
  /** The price floor the mover summary applied, in dollars. */
  floorDollars: number | null;
  exclusions: ExclusionLine[];
  /** Days inside the window whose newest price file was incomplete. */
  incompleteDays: number;
  /** Share of prints the newest incomplete file covered (0-1), when one was seen. */
  newestIncompleteCoverage: number | null;
  /** Days whose prices were copied forward instead of observed. */
  carriedForwardDays: number;
}

export interface Exclusions {
  bases: BasisCoverage[];
  /**
   * Compared prints the overview did not count beyond bulk and other games:
   * under its own floors ($8 raw, $25 PSA 10) and, on servers that do not
   * break it down, repeat series of a print already counted. Null when unknown.
   */
  belowOverviewFloor: number | null;
  /** The server's exact breakdown, when it sends one. */
  exact: {
    belowFloorRaw: number;
    belowFloorPsa10: number;
    /** Extra PSA 10 series of a card already counted (the largest move is kept). */
    slabFinishesMerged: number;
    /** Repeated series of one print, counted once. */
    duplicates: number;
  } | null;
  /** Bulk and low-value prints the overview leaves out. */
  bulkDropped: number;
  /** Another game's series found on a Pokémon feed and left out. */
  otherGame: number;
  tracked: number;
}

const REASON_COPY: Record<string, string> = {
  below_price_floor: 'Priced under the floor',
  no_baseline: 'No price near the start of the window',
  not_comparable: 'Prices not comparable across the window',
  source_carried_forward: 'Latest price copied forward, not observed',
  source_incomplete: 'Latest price file incomplete',
  source_lagging: 'Price source behind the others',
  source_no_baseline: 'Price source has no start-of-window day',
  endpoint_cap: 'Move past the sanity limit',
  cliff: 'One-day drop not confirmed later',
  isolated_spike: 'One-day spike not confirmed later',
  too_few_points: 'Too few observations',
  product_changed: 'Listing changed product',
};

export function reasonLabel(reason: string, floorDollars: number | null): string {
  if (reason === 'below_price_floor' && floorDollars != null) {
    return `Priced under $${floorDollars % 1 === 0 ? floorDollars : floorDollars.toFixed(2)}`;
  }
  return REASON_COPY[reason] ?? reason.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function basisCoverage(
  basis: 'raw' | 'psa10',
  status: MoverMarketStatus | null
): BasisCoverage | null {
  if (!status) return null;
  const used = (status.snapshots ?? []).filter((s) => s.role === 'used');
  const floorDollars = status.floor?.minPrice ?? null;
  const exclusions = Object.entries(status.counts?.excluded ?? {})
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({ reason, label: reasonLabel(reason, floorDollars), count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  const incomplete = used
    .map((s) => s.newestIncompleteCoverage)
    .filter((v): v is number => v != null);
  return {
    basis,
    label: basis === 'raw' ? 'Raw market price' : 'PSA 10 sold guide',
    universe: status.counts?.universe ?? null,
    compared: status.counts?.denominator ?? null,
    asOfDate: status.freshness?.asOfDate ?? null,
    baselineDate: status.window?.baselineDate ?? null,
    elapsedDays: status.window?.elapsedDays ?? null,
    coverage: status.coverage ?? null,
    freshness: status.freshness?.state ?? null,
    floorDollars,
    exclusions,
    incompleteDays: used.reduce((n, s) => n + (s.incompleteDays ?? 0), 0),
    newestIncompleteCoverage: incomplete.length ? Math.min(...incomplete) : null,
    carriedForwardDays: used.reduce((n, s) => n + (s.carriedForwardDays ?? 0), 0),
  };
}

export function exclusionsOf(data: MoneyFlowPayload, market: MoneyFlowMarket | null): Exclusions {
  const bases = [
    basisCoverage('raw', market?.bases.raw ?? null),
    basisCoverage('psa10', market?.bases.psa10 ?? null),
  ].filter((b): b is BasisCoverage => b !== null);
  const tracked = data.summary.trackedCount;
  const bulkDropped = data.headline.filteredOutCount ?? 0;
  const otherGame = data.otherGameExcluded ?? 0;
  const served = data.overviewExcluded;
  const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null);
  const exactParts = served
    ? [
        count(served.belowFloor?.raw),
        count(served.belowFloor?.psa10),
        count(served.slabFinishesMerged),
        count(served.duplicates),
      ]
    : null;
  const exact =
    exactParts && exactParts.every((n): n is number => n != null)
      ? {
          belowFloorRaw: exactParts[0],
          belowFloorPsa10: exactParts[1],
          slabFinishesMerged: exactParts[2],
          duplicates: exactParts[3],
        }
      : null;
  const compared = bases.map((b) => b.compared);
  const allCompared =
    bases.length === 2 && compared.every((c): c is number => c != null)
      ? compared.reduce((a, b) => a + b, 0)
      : null;
  return {
    bases,
    belowOverviewFloor: exact
      ? exact.belowFloorRaw + exact.belowFloorPsa10
      : allCompared == null
        ? null
        : Math.max(0, allCompared - tracked - bulkDropped - otherGame),
    exact,
    bulkDropped,
    otherGame,
    tracked,
  };
}

/** True when any basis reports a partial day or an incomplete newest file. */
export function isPartial(exclusions: Exclusions): boolean {
  return exclusions.bases.some((b) => b.coverage === 'partial' || b.incompleteDays > 0);
}

/* ---------------------------------------------------------------- money */

export function formatCents(
  value: number,
  opts: { signed?: boolean; exact?: boolean } = {}
): string {
  const abs = Math.abs(value);
  // Whole dollars from $1,000 up keep lists readable; `exact` always shows the cents.
  const whole = !opts.exact && abs >= 100_000;
  const text = (abs / 100).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  });
  const sign = opts.signed ? (value > 0 ? '+' : value < 0 ? '−' : '') : value < 0 ? '−' : '';
  return `${sign}$${text}`;
}

/* --------------------------------------------------------------- notices */

export type NoticeKind =
  | 'unsupported'
  | 'saved'
  | 'computing'
  | 'slow'
  | 'unavailable'
  | 'stale'
  | 'refreshing'
  | 'partial'
  | 'no_qualifying'
  | 'real_zero';

export interface OverviewNotice {
  kind: NoticeKind;
  title: string;
  detail: string;
}

export interface NoticeInput {
  gameLabel: string;
  days: number;
  data: MoneyFlowPayload | null;
  market: MoneyFlowMarket | null;
  computing: boolean;
  unsupported: boolean;
  slow: boolean;
  /** Plain words for the last failure, if any. */
  failure: string | null;
  saved: { savedAt: string; data: MoneyFlowPayload } | null;
}

export function shortDay(iso: string | null | undefined): string {
  if (!iso) return 'an unknown day';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function shortMoment(iso: string | null | undefined): string {
  if (!iso) return 'an unknown time';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * The one state line the page shows above (or instead of) the overview. Each
 * state is dated and none of them reads as a flat market.
 */
export function overviewNotice(input: NoticeInput): OverviewNotice | null {
  const { data, market, days } = input;
  if (input.unsupported) {
    return {
      kind: 'unsupported',
      title: `The market overview covers Pokémon, not ${input.gameLabel}`,
      detail: `It compares Pokémon eras and finishes. ${input.gameLabel} risers and fallers are on Home, and its sets are browsable now.`,
    };
  }
  if (!data) {
    if (input.saved) {
      const why = input.failure
        ? `${input.failure} `
        : input.slow
          ? 'The price service has not answered for 5 seconds. '
          : 'Checking for a newer one. ';
      return {
        kind: 'saved',
        title: `Showing the overview this device saved on ${shortMoment(input.saved.savedAt)}`,
        detail: `${why}Its prices run to ${shortDay(input.saved.data.date || input.saved.data.headline.asOfDate)}.`,
      };
    }
    if (input.computing) {
      return {
        kind: 'computing',
        title: `Building the ${days}-day overview`,
        detail:
          'The price service is summarising the latest prices. This page fills in by itself; nothing here means the market was flat.',
      };
    }
    if (input.failure) {
      return {
        kind: 'unavailable',
        title: 'Market data did not load',
        detail: `${input.failure} This is a loading problem, not a flat market.`,
      };
    }
    if (input.slow) {
      return {
        kind: 'slow',
        title: 'Still waiting for the price service',
        detail: 'No answer after 5 seconds. Keep exploring; this page fills in when it arrives.',
      };
    }
    return null;
  }
  const asOf = data.date || data.headline.asOfDate;
  if (input.failure) {
    return {
      kind: 'stale',
      title: `Showing the overview for ${shortDay(asOf)}`,
      detail: `${input.failure} The figures below are the last complete overview.`,
    };
  }
  if (market?.refresh.inProgress && market.computedAt) {
    return {
      kind: 'refreshing',
      title: `Updating. Figures below were computed ${shortMoment(market.computedAt)}`,
      detail: `They cover prices to ${shortDay(asOf)}. A newer read is being built and replaces them when it is ready.`,
    };
  }
  if (market?.status === 'stale') {
    return {
      kind: 'stale',
      title: `Newest prices have not fully arrived`,
      detail: `The latest complete day is ${shortDay(asOf)}; later days are still loading or repeat earlier prices.`,
    };
  }
  if (data.summary.trackedCount === 0) {
    return market?.status === 'real_zero'
      ? {
          kind: 'real_zero',
          title: `No tracked print changed price over ${days} days`,
          detail: `Prices to ${shortDay(asOf)} were compared and none moved.`,
        }
      : {
          kind: 'no_qualifying',
          title: `No print qualified for the ${days}-day overview`,
          detail:
            'Prices are on file, but none passed the floors and comparison checks listed under What this measures. That is not a flat market.',
        };
  }
  const exclusions = exclusionsOf(data, market);
  if (isPartial(exclusions)) {
    const part = exclusions.bases.find((b) => b.newestIncompleteCoverage != null);
    return {
      kind: 'partial',
      title: 'Part of the newest price file is missing',
      detail: part?.newestIncompleteCoverage
        ? `The newest ${part.label.toLowerCase()} file covered ${Math.round(part.newestIncompleteCoverage * 100)}% of prints, so the read uses complete days to ${shortDay(part.asOfDate)}.`
        : `The read uses complete days to ${shortDay(asOf)}.`,
    };
  }
  return null;
}
