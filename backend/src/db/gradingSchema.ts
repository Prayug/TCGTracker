/**
 * Storage and wire shapes for photo grade estimates.
 *
 * Two rules run through this file:
 *
 *   1. An axis the vision service could not measure is `score: null` with
 *      `status: "withheld"` and a reason. It is never stored or returned as 0,
 *      a middle score or a perfect score.
 *   2. What the model said is written once. A collector's own call, a dispute
 *      or a confirmed identity is a separate review row next to it.
 *
 * `grading_reports` (migration 280) has nullable score columns for rule 1.
 * `grading_results` (migration 19) is the older table whose score columns are
 * NOT NULL; its rows stay readable through {@link rowToGradingResult}.
 */

export type AxisName = 'centering' | 'corners' | 'edges' | 'surface';
export const AXIS_NAMES: AxisName[] = ['centering', 'corners', 'edges', 'surface'];
export type AxisStatus = 'measured' | 'withheld';
export type GradingGame = 'pokemon' | 'onepiece';

export const NOT_A_CERTIFICATION =
  'This is an estimate from photos. It is not a grade from a grading company.';
const DEFAULT_WITHHELD_REASON = 'Not measured from these photos.';

export interface AxisUncertainty {
  low: number;
  high: number;
  basis: string | null;
}

export interface AxisSideOutcome {
  score: number | null;
  status: AxisStatus;
  reason: string | null;
  uncertainty: AxisUncertainty | null;
  measurement?: Record<string, unknown>;
}

export interface AxisOutcome extends AxisSideOutcome {
  sources: string[];
  sides: { front: AxisSideOutcome | null; back: AxisSideOutcome | null };
}

export interface OverallOutcome {
  estimate: number | null;
  status: AxisStatus;
  reason: string | null;
  low: number | null;
  high: number | null;
  axesUsed: AxisName[];
  axesWithheld: Array<{ axis: AxisName; reason: string }>;
  sidesUsed: string[];
  method: string | null;
  certification: string;
}

type Region = { x: number; y: number; width: number; height: number };
type Crop = { label: string; image: string; location?: Region };

/** The per-category block the report screens read (details, crops, defects). */
export interface CategoryDTO {
  score: number | null;
  status: AxisStatus;
  reason: string | null;
  withheld: boolean;
  withheldReason?: string;
  details: string;
  defects: string[];
  deviations?: Record<string, unknown>;
  crops?: Crop[];
  detections?: Array<Record<string, unknown>>;
  confidence?: number;
  confidenceBand?: 'low' | 'moderate' | 'high';
  scoreLow?: number;
  scoreHigh?: number;
}

export type ReviewKind = 'override' | 'dispute' | 'confirm' | 'identity';
export type ReviewAxis = 'overall' | AxisName;

export interface ReviewEntry {
  id: string;
  kind: ReviewKind;
  axis: ReviewAxis | null;
  value: number | null;
  claimId: string | null;
  label: string | null;
  reason: string | null;
  note: string | null;
  cardId: string | null;
  cardName: string | null;
  createdAt: string;
}

/** The collector's own input, kept beside the model output it comments on. */
export interface ReviewSummary {
  entries: ReviewEntry[];
  /** Latest own call per axis. The model's numbers are unchanged. */
  overrides: Partial<Record<ReviewAxis, { value: number; note: string | null; createdAt: string }>>;
  disputes: ReviewEntry[];
  identity: { cardId: string; cardName: string; confirmedAt: string } | null;
}

export interface GradingResultDTO {
  id: string;
  operationId: string | null;
  cardId: string;
  cardName: string;
  /** True once the collector has confirmed which print this is. */
  cardConfirmed: boolean;
  game: GradingGame;
  axes: Record<AxisName, AxisOutcome>;
  overall: OverallOutcome;
  centering: CategoryDTO;
  corners: CategoryDTO;
  edges: CategoryDTO;
  surface: CategoryDTO;
  /** Equals overall.estimate: null when the model withheld an overall estimate. */
  grade: number | null;
  gradeLabel: string | null;
  totalScore: number | null;
  imageUrl: string;
  backImageUrl?: string;
  timestamp: string;
  /** Always null: a price is attached only after the collector confirms the print. */
  estimatedGradedValue: null;
  front?: Record<string, unknown>;
  back?: Record<string, unknown>;
  review: ReviewSummary;
  /** Remaining model output, passed through untouched (claims, capture, models, ...). */
  [extra: string]: unknown;
}

export interface GradingHistoryEntry {
  id: string;
  cardId: string;
  cardName: string;
  cardConfirmed: boolean;
  game: GradingGame;
  grade: number | null;
  gradeStatus: AxisStatus;
  gradeLabel: string | null;
  gradeLow: number | null;
  gradeHigh: number | null;
  axes: Record<AxisName, { score: number | null; status: AxisStatus }>;
  thumb: string | null;
  hasBack: boolean;
  /** The collector's own overall call, when they recorded one. */
  yourGrade: number | null;
  timestamp: string;
}

// ── Normalising model output ─────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * A score is usable only inside the scale. Rows written before 2026 used a
 * 0-250 (or 0-1000) scale, which the report screens still rescale, so the
 * legacy reader accepts those; nothing accepts 0 or a negative number.
 */
function usableScore(value: unknown, legacyScale: boolean): number | null {
  const n = finite(value);
  if (n == null || n <= 0) return null;
  if (!legacyScale && (n < 1 || n > 10)) return null;
  return n;
}

function parseUncertainty(raw: unknown): AxisUncertainty | null {
  if (!isRecord(raw)) return null;
  const low = finite(raw.low);
  const high = finite(raw.high);
  if (low == null || high == null) return null;
  return { low, high, basis: text(raw.basis) };
}

function sideOutcome(raw: unknown, legacyScale: boolean): AxisSideOutcome | null {
  if (!isRecord(raw)) return null;
  const score =
    raw.status === 'withheld' || raw.withheld === true ? null : usableScore(raw.score, legacyScale);
  if (score == null) {
    return {
      score: null,
      status: 'withheld',
      reason: text(raw.reason) ?? text(raw.withheldReason) ?? DEFAULT_WITHHELD_REASON,
      uncertainty: null,
    };
  }
  const uncertainty =
    parseUncertainty(raw.uncertainty) ??
    (finite(raw.scoreLow) != null && finite(raw.scoreHigh) != null
      ? { low: raw.scoreLow as number, high: raw.scoreHigh as number, basis: null }
      : null);
  return {
    score,
    status: 'measured',
    reason: null,
    uncertainty,
    ...(isRecord(raw.measurement) ? { measurement: raw.measurement } : {}),
  };
}

function axisOutcome(
  raw: Record<string, unknown>,
  axis: AxisName,
  legacyScale: boolean
): AxisOutcome {
  const contract = isRecord(raw.axes) ? raw.axes[axis] : undefined;
  const front = isRecord(raw.front) ? raw.front[axis] : undefined;
  const back = isRecord(raw.back) ? raw.back[axis] : undefined;
  const combined = sideOutcome(contract ?? raw[axis] ?? front, legacyScale) ?? {
    score: null,
    status: 'withheld' as const,
    reason: 'The vision service did not report this axis.',
    uncertainty: null,
  };
  const contractSides = isRecord(contract) && isRecord(contract.sides) ? contract.sides : null;
  return {
    ...combined,
    sources:
      isRecord(contract) && Array.isArray(contract.sources)
        ? contract.sources.filter((s): s is string => typeof s === 'string')
        : [],
    sides: {
      front: sideOutcome(contractSides ? contractSides.front : front, legacyScale),
      back: sideOutcome(contractSides ? contractSides.back : back, legacyScale),
    },
  };
}

function categoryDto(raw: unknown, outcome: AxisSideOutcome): CategoryDTO {
  const c = isRecord(raw) ? raw : {};
  const withheld = outcome.status === 'withheld';
  const band = c.confidenceBand;
  return {
    score: outcome.score,
    status: outcome.status,
    reason: outcome.reason,
    withheld,
    ...(withheld ? { withheldReason: outcome.reason ?? DEFAULT_WITHHELD_REASON } : {}),
    details: text(c.details) ?? '',
    defects: Array.isArray(c.defects)
      ? c.defects.filter((d): d is string => typeof d === 'string')
      : [],
    ...(isRecord(c.deviations) ? { deviations: c.deviations } : {}),
    ...(Array.isArray(c.crops) ? { crops: c.crops as Crop[] } : {}),
    ...(Array.isArray(c.detections)
      ? { detections: c.detections as Array<Record<string, unknown>> }
      : {}),
    ...(finite(c.confidence) != null ? { confidence: c.confidence as number } : {}),
    ...(band === 'low' || band === 'moderate' || band === 'high' ? { confidenceBand: band } : {}),
    ...(outcome.uncertainty
      ? { scoreLow: outcome.uncertainty.low, scoreHigh: outcome.uncertainty.high }
      : {}),
  };
}

function sideDto(
  raw: unknown,
  axes: Record<AxisName, AxisOutcome>,
  side: 'front' | 'back',
  legacyScale: boolean
): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, unknown> = { ...raw };
  for (const axis of AXIS_NAMES) {
    const outcome = axes[axis].sides[side] ?? sideOutcome(raw[axis], legacyScale);
    if (outcome) out[axis] = categoryDto(raw[axis], outcome);
  }
  return out;
}

function overallOutcome(
  raw: Record<string, unknown>,
  axes: Record<AxisName, AxisOutcome>,
  legacyScale: boolean
): OverallOutcome {
  const o = isRecord(raw.overall) ? raw.overall : null;
  const measured = AXIS_NAMES.filter((axis) => axes[axis].status === 'measured');
  const withheldAxes = AXIS_NAMES.filter((axis) => axes[axis].status === 'withheld').map(
    (axis) => ({
      axis,
      reason: axes[axis].reason ?? DEFAULT_WITHHELD_REASON,
    })
  );
  const range = isRecord(raw.psaRange) ? raw.psaRange : null;
  const estimate =
    o?.status === 'withheld' ? null : usableScore(o ? o.estimate : raw.grade, legacyScale);
  const axisList = (value: unknown): AxisName[] | null =>
    Array.isArray(value) ? AXIS_NAMES.filter((axis) => value.includes(axis)) : null;

  if (estimate == null) {
    return {
      estimate: null,
      status: 'withheld',
      reason:
        text(o?.reason) ??
        (measured.length === 0
          ? 'Nothing could be measured from these photos.'
          : 'Too little could be measured for an overall estimate.'),
      low: null,
      high: null,
      axesUsed: [],
      axesWithheld: withheldAxes,
      sidesUsed: Array.isArray(o?.sidesUsed)
        ? (o.sidesUsed as unknown[]).filter((s): s is string => typeof s === 'string')
        : [],
      method: text(o?.method),
      certification: NOT_A_CERTIFICATION,
    };
  }
  return {
    estimate,
    status: 'measured',
    reason: null,
    low: finite(o?.low) ?? finite(range?.low),
    high: finite(o?.high) ?? finite(range?.high),
    axesUsed: axisList(o?.axesUsed) ?? measured,
    axesWithheld: withheldAxes,
    sidesUsed: Array.isArray(o?.sidesUsed)
      ? (o.sidesUsed as unknown[]).filter((s): s is string => typeof s === 'string')
      : [],
    method: text(o?.method),
    certification: NOT_A_CERTIFICATION,
  };
}

export interface NormalizedGrading {
  axes: Record<AxisName, AxisOutcome>;
  overall: OverallOutcome;
  centering: CategoryDTO;
  corners: CategoryDTO;
  edges: CategoryDTO;
  surface: CategoryDTO;
  grade: number | null;
  gradeLabel: string | null;
  totalScore: number | null;
  front?: Record<string, unknown>;
  back?: Record<string, unknown>;
  /** Everything else the model returned, untouched. */
  extra: Record<string, unknown>;
}

/** Fields this module rebuilds or stores in their own columns. */
const OWNED_FIELDS = new Set([
  'id',
  'axes',
  'overall',
  'centering',
  'corners',
  'edges',
  'surface',
  'grade',
  'gradeLabel',
  'totalScore',
  'front',
  'back',
  'cardId',
  'cardName',
  'game',
  'imageUrl',
  'backImageUrl',
  'timestamp',
  'estimatedGradedValue',
  'review',
  'operationId',
]);

/**
 * Turn the vision service's `grading` object into the shape the app stores and
 * shows. Reads the contract fields (`axes`, `overall`) and falls back to the
 * older flat fields. Never invents a score.
 */
export function normalizeEngineOutput(
  raw: Record<string, unknown>,
  options: { legacyScale?: boolean } = {}
): NormalizedGrading {
  const legacyScale = options.legacyScale === true;
  const axes = {} as Record<AxisName, AxisOutcome>;
  for (const axis of AXIS_NAMES) axes[axis] = axisOutcome(raw, axis, legacyScale);
  const overall = overallOutcome(raw, axes, legacyScale);
  const frontRaw = isRecord(raw.front) ? raw.front : null;

  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!OWNED_FIELDS.has(key) && value !== undefined) extra[key] = value;
  }

  return {
    axes,
    overall,
    centering: categoryDto(raw.centering ?? frontRaw?.centering, axes.centering),
    corners: categoryDto(raw.corners ?? frontRaw?.corners, axes.corners),
    edges: categoryDto(raw.edges ?? frontRaw?.edges, axes.edges),
    surface: categoryDto(raw.surface ?? frontRaw?.surface, axes.surface),
    grade: overall.estimate,
    gradeLabel: overall.estimate == null ? null : text(raw.gradeLabel),
    totalScore: overall.estimate == null ? null : (finite(raw.totalScore) ?? null),
    front: sideDto(raw.front, axes, 'front', legacyScale),
    back: sideDto(raw.back, axes, 'back', legacyScale),
    extra,
  };
}

// ── Reviews ──────────────────────────────────────────────────────────────────

export interface GradingReviewRow {
  id: string;
  report_id: string;
  user_id: string | null;
  kind: string;
  axis: string | null;
  value: number | null;
  claim_id: string | null;
  label: string | null;
  reason: string | null;
  note: string | null;
  card_id: string | null;
  card_name: string | null;
  created_at: string;
}

export const EMPTY_REVIEW: ReviewSummary = {
  entries: [],
  overrides: {},
  disputes: [],
  identity: null,
};

/** Fold review rows (oldest first) into what currently applies. */
export function summarizeReviews(rows: GradingReviewRow[]): ReviewSummary {
  const entries: ReviewEntry[] = [...rows]
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((row) => ({
      id: row.id,
      kind: row.kind as ReviewKind,
      axis: (row.axis as ReviewAxis | null) ?? null,
      value: row.value,
      claimId: row.claim_id,
      label: row.label,
      reason: row.reason,
      note: row.note,
      cardId: row.card_id,
      cardName: row.card_name,
      createdAt: row.created_at,
    }));
  const summary: ReviewSummary = { entries, overrides: {}, disputes: [], identity: null };
  const verdicts = new Map<string, ReviewEntry>();
  for (const entry of entries) {
    if (entry.kind === 'override' && entry.axis) {
      // A later override with no value withdraws the collector's call.
      if (entry.value == null) delete summary.overrides[entry.axis];
      else {
        summary.overrides[entry.axis] = {
          value: entry.value,
          note: entry.note,
          createdAt: entry.createdAt,
        };
      }
    } else if (entry.kind === 'identity' && entry.cardId && entry.cardName) {
      summary.identity = {
        cardId: entry.cardId,
        cardName: entry.cardName,
        confirmedAt: entry.createdAt,
      };
    } else if (entry.kind === 'dispute' || entry.kind === 'confirm') {
      verdicts.set(entry.claimId ?? entry.label ?? entry.id, entry);
    }
  }
  summary.disputes = [...verdicts.values()].filter((entry) => entry.kind === 'dispute');
  return summary;
}

// ── grading_reports ──────────────────────────────────────────────────────────

export interface GradingReportRow {
  id: string;
  operation_id: string | null;
  request_hash: string | null;
  user_id: string | null;
  card_id: string | null;
  card_name: string | null;
  game: string;
  grade: number | null;
  grade_status: string;
  grade_reason: string | null;
  grade_low: number | null;
  grade_high: number | null;
  grade_label: string | null;
  centering_score: number | null;
  corners_score: number | null;
  edges_score: number | null;
  surface_score: number | null;
  axes: string;
  engine_output: string;
  front_image: string | null;
  back_image: string | null;
  thumb: string | null;
  engine_version: string | null;
  created_at: string;
}

export const CREATE_GRADING_REPORTS_SQL = `
CREATE TABLE IF NOT EXISTS grading_reports (
  id TEXT PRIMARY KEY,
  operation_id TEXT,
  request_hash TEXT,
  user_id TEXT,
  card_id TEXT,
  card_name TEXT,
  game TEXT NOT NULL DEFAULT 'pokemon',
  grade REAL,
  grade_status TEXT NOT NULL CHECK (grade_status IN ('measured', 'withheld')),
  grade_reason TEXT,
  grade_low REAL,
  grade_high REAL,
  grade_label TEXT,
  centering_score REAL,
  corners_score REAL,
  edges_score REAL,
  surface_score REAL,
  axes TEXT NOT NULL,
  engine_output TEXT NOT NULL,
  front_image TEXT,
  back_image TEXT,
  thumb TEXT,
  engine_version TEXT,
  created_at TEXT NOT NULL,
  CHECK ((grade_status = 'withheld') = (grade IS NULL))
)`;

export const CREATE_GRADING_REPORT_REVIEWS_SQL = `
CREATE TABLE IF NOT EXISTS grading_report_reviews (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  user_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('override', 'dispute', 'confirm', 'identity')),
  axis TEXT,
  value REAL,
  claim_id TEXT,
  label TEXT,
  reason TEXT,
  note TEXT,
  card_id TEXT,
  card_name TEXT,
  created_at TEXT NOT NULL
)`;

/** Indexes and the triggers that keep model output write-once. */
export const GRADING_REPORTS_SUPPORT_SQL: string[] = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_grading_reports_operation
     ON grading_reports(operation_id) WHERE operation_id IS NOT NULL`,
  'CREATE INDEX IF NOT EXISTS idx_grading_reports_user ON grading_reports(user_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_grading_reports_card ON grading_reports(card_id)',
  `CREATE INDEX IF NOT EXISTS idx_grading_report_reviews_report
     ON grading_report_reviews(report_id, created_at)`,
  `CREATE TRIGGER IF NOT EXISTS grading_reports_model_output_is_write_once
     BEFORE UPDATE OF grade, grade_status, grade_reason, grade_low, grade_high, grade_label,
       centering_score, corners_score, edges_score, surface_score, axes, engine_output,
       front_image, back_image, operation_id, request_hash, created_at
     ON grading_reports
     BEGIN
       SELECT RAISE(ABORT, 'model output is write-once: add a grading_report_reviews row instead');
     END`,
  `CREATE TRIGGER IF NOT EXISTS grading_report_reviews_are_append_only
     BEFORE UPDATE ON grading_report_reviews
     BEGIN
       SELECT RAISE(ABORT, 'reviews are append-only: add a newer row instead');
     END`,
];

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const gameOf = (value: unknown): GradingGame => (value === 'onepiece' ? 'onepiece' : 'pokemon');

export interface NewGradingReport {
  id: string;
  operationId: string | null;
  requestHash: string | null;
  userId: string | null;
  cardId: string | null;
  cardName: string | null;
  game: GradingGame;
  engineOutput: Record<string, unknown>;
  frontImage: string | null;
  backImage: string | null;
  thumb: string | null;
  engineVersion: string | null;
  createdAt: string;
}

export const INSERT_GRADING_REPORT_SQL = `
INSERT INTO grading_reports (
  id, operation_id, request_hash, user_id, card_id, card_name, game,
  grade, grade_status, grade_reason, grade_low, grade_high, grade_label,
  centering_score, corners_score, edges_score, surface_score,
  axes, engine_output, front_image, back_image, thumb, engine_version, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Bind values for {@link INSERT_GRADING_REPORT_SQL}. Withheld scores bind as NULL. */
export function gradingReportParams(report: NewGradingReport): Array<string | number | null> {
  const normalized = normalizeEngineOutput(report.engineOutput);
  const { axes, overall } = normalized;
  return [
    report.id,
    report.operationId,
    report.requestHash,
    report.userId,
    report.cardId,
    report.cardName,
    report.game,
    overall.estimate,
    overall.status,
    overall.reason,
    overall.low,
    overall.high,
    normalized.gradeLabel,
    axes.centering.score,
    axes.corners.score,
    axes.edges.score,
    axes.surface.score,
    JSON.stringify(axes),
    JSON.stringify(report.engineOutput),
    report.frontImage,
    report.backImage,
    report.thumb,
    report.engineVersion,
    report.createdAt,
  ];
}

export function reportRowToDto(
  row: GradingReportRow,
  reviewRows: GradingReviewRow[] = []
): GradingResultDTO {
  const normalized = normalizeEngineOutput(
    parseJson<Record<string, unknown>>(row.engine_output, {})
  );
  const review = summarizeReviews(reviewRows);
  const { extra, ...model } = normalized;
  return {
    ...extra,
    ...model,
    id: row.id,
    operationId: row.operation_id,
    cardId: review.identity?.cardId ?? row.card_id ?? '',
    cardName: review.identity?.cardName ?? row.card_name ?? 'Unknown Card',
    cardConfirmed: review.identity != null,
    game: gameOf(row.game),
    imageUrl: row.front_image ?? '',
    ...(row.back_image ? { backImageUrl: row.back_image } : {}),
    timestamp: row.created_at,
    estimatedGradedValue: null,
    review,
  };
}

export function reportRowToHistoryEntry(
  row: Omit<GradingReportRow, 'engine_output' | 'front_image' | 'back_image'> & {
    has_back?: number;
  },
  reviewRows: GradingReviewRow[] = []
): GradingHistoryEntry {
  const stored = parseJson<Partial<Record<AxisName, { score?: unknown; status?: unknown }>>>(
    row.axes,
    {}
  );
  const axes = {} as GradingHistoryEntry['axes'];
  for (const axis of AXIS_NAMES) {
    const score = usableScore(stored[axis]?.score, false);
    axes[axis] = { score, status: score == null ? 'withheld' : 'measured' };
  }
  const review = summarizeReviews(reviewRows);
  return {
    id: row.id,
    cardId: review.identity?.cardId ?? row.card_id ?? '',
    cardName: review.identity?.cardName ?? row.card_name ?? 'Unknown Card',
    cardConfirmed: review.identity != null,
    game: gameOf(row.game),
    grade: row.grade,
    gradeStatus: row.grade == null ? 'withheld' : 'measured',
    gradeLabel: row.grade_label,
    gradeLow: row.grade_low,
    gradeHigh: row.grade_high,
    axes,
    thumb: row.thumb,
    hasBack: Boolean(row.has_back),
    yourGrade: review.overrides.overall?.value ?? null,
    timestamp: row.created_at,
  };
}

// ── grading_results (rows written before migration 280) ─────────────────────

export const GRADING_RESULTS_TABLE = 'grading_results';

export interface GradingResultRow {
  id: string;
  user_id: string | null;
  card_id: string | null;
  card_name: string;
  game: string;
  centering_score: number;
  corners_score: number;
  edges_score: number;
  surface_score: number;
  total_score: number;
  grade: number;
  grade_label: string;
  defects: string; // JSON
  image_url: string | null;
  estimated_value: number | null;
  created_at: string;
  centering_details?: string | null;
  corners_details?: string | null;
  edges_details?: string | null;
  surface_details?: string | null;
  deviations?: string | null; // JSON
  suggested_condition?: string | null;
  defect_regions?: string | null; // JSON array of DefectRegion
  full_result?: string | null; // JSON — complete grading result from Python backend
  back_image_url?: string | null;
}

/**
 * Read a row from the older table. Its score columns could not hold NULL, so
 * the old writer stored 0 for an axis the model had withheld. 0 is not on the
 * 1-10 scale: such a column is read as withheld, and the model output kept in
 * `full_result` decides whenever it is present.
 */
export function rowToGradingResult(row: GradingResultRow): GradingResultDTO {
  const defects = parseJson<Partial<Record<AxisName, string[]>>>(row.defects, {});
  const deviations = parseJson<Record<string, unknown> | null>(row.deviations, null);
  const full = parseJson<Record<string, unknown>>(row.full_result, {});
  const front = isRecord(full.front) ? full.front : null;

  const legacyCategory = (axis: AxisName): Record<string, unknown> => {
    const fromModel =
      front && isRecord(front[axis]) ? (front[axis] as Record<string, unknown>) : null;
    if (fromModel) return fromModel;
    const score = row[`${axis}_score` as const];
    return {
      score,
      details: row[`${axis}_details` as const] ?? '',
      defects: defects[axis] ?? [],
      ...(axis === 'centering' && deviations ? { deviations } : {}),
      ...(score > 0 ? {} : { withheldReason: 'No score was recorded for this axis.' }),
    };
  };

  const raw: Record<string, unknown> = {
    ...full,
    grade: row.grade,
    gradeLabel: row.grade_label,
    totalScore: row.total_score,
    centering: legacyCategory('centering'),
    corners: legacyCategory('corners'),
    edges: legacyCategory('edges'),
    surface: legacyCategory('surface'),
    defectRegions: parseJson<unknown[] | undefined>(row.defect_regions, undefined),
    suggestedCondition: row.suggested_condition ?? undefined,
  };
  const { extra, ...model } = normalizeEngineOutput(raw, { legacyScale: true });

  return {
    ...extra,
    ...model,
    id: row.id,
    operationId: null,
    cardId: row.card_id || '',
    cardName: row.card_name,
    cardConfirmed: Boolean(row.card_id),
    game: gameOf(row.game),
    imageUrl: row.image_url || '',
    ...(row.back_image_url ? { backImageUrl: row.back_image_url } : {}),
    timestamp: row.created_at,
    estimatedGradedValue: null,
    review: EMPTY_REVIEW,
  };
}

export function legacyRowToHistoryEntry(row: GradingResultRow): GradingHistoryEntry {
  const dto = rowToGradingResult(row);
  const axes = {} as GradingHistoryEntry['axes'];
  for (const axis of AXIS_NAMES) {
    axes[axis] = { score: dto.axes[axis].score, status: dto.axes[axis].status };
  }
  // Old rows kept the full photo in image_url; a list must not ship megabytes.
  const thumb = row.image_url && row.image_url.length <= 60_000 ? row.image_url : null;
  return {
    id: row.id,
    cardId: dto.cardId,
    cardName: dto.cardName,
    cardConfirmed: dto.cardConfirmed,
    game: dto.game,
    grade: dto.grade,
    gradeStatus: dto.overall.status,
    gradeLabel: dto.gradeLabel,
    gradeLow: dto.overall.low,
    gradeHigh: dto.overall.high,
    axes,
    thumb,
    hasBack: Boolean(row.back_image_url),
    yourGrade: null,
    timestamp: row.created_at,
  };
}

export const CREATE_GRADING_RESULTS_SQL = `
CREATE TABLE IF NOT EXISTS grading_results (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  card_id TEXT,
  card_name TEXT NOT NULL,
  game TEXT NOT NULL DEFAULT 'pokemon',
  centering_score REAL NOT NULL,
  corners_score REAL NOT NULL,
  edges_score REAL NOT NULL,
  surface_score REAL NOT NULL,
  total_score REAL NOT NULL,
  grade REAL NOT NULL,
  grade_label TEXT NOT NULL,
  defects TEXT,
  image_url TEXT,
  estimated_value REAL,
  centering_details TEXT,
  corners_details TEXT,
  edges_details TEXT,
  surface_details TEXT,
  deviations TEXT,
  suggested_condition TEXT,
  defect_regions TEXT,
  full_result TEXT,
  back_image_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)
`;
