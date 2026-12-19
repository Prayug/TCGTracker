/**
 * Photo grade estimates.
 *
 * Every request goes to this app's own API (same origin). The API forwards to
 * the vision service at an address configured on the server; nothing here
 * knows or guesses that address, so a hosted page never reaches for a
 * visitor's own machine.
 *
 * Each grading attempt carries an operation id. If the answer is lost on the
 * way back, the id is used to ask "did that finish?" and to run it again from
 * the photos the server already holds. Photos are uploaded a second time only
 * when the collector asks for it.
 */
import axios from 'axios';
import { buildApiUrl } from '../config/env';
import {
  AXIS_NAMES,
  AxisName,
  AxisOutcome,
  AxisSideOutcome,
  CaptureCorrection,
  CategoryDetails,
  CenteringDetails,
  EMPTY_REVIEW,
  GRADE_VALUE_MULTIPLIERS,
  GradingHistoryEntry,
  GradingReport,
  GradingStats,
  NOT_A_CERTIFICATION,
  OverallOutcome,
  ReviewAxis,
  ReviewEntry,
  ReviewSummary,
  SideGrading,
  gradeToVaultCondition,
} from '../types/grading';

const HISTORY_KEY = 'tcg_grading_history';
const LOCAL_HISTORY_LIMIT = 40;
const DEFAULT_WITHHELD_REASON = 'Not measured from these photos.';

const client = axios.create({ withCredentials: true, timeout: 110_000 });

// ── Operation ids ────────────────────────────────────────────────────────────

/** A fresh id for one user action. Retries of that action reuse it. */
export function newOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ── Errors ───────────────────────────────────────────────────────────────────

export type VisionErrorCode =
  | 'network'
  | 'vision_unavailable'
  | 'vision_timeout'
  | 'vision_bad_response'
  | 'not_ready'
  | 'quality_rejected'
  | 'image_too_large'
  | 'image_too_small'
  | 'image_undecodable'
  | 'image_format_unsupported'
  | 'image_missing'
  | 'duplicate_image'
  | 'operation_unknown'
  | 'operation_id_conflict'
  | 'operation_in_progress'
  | 'internal_error'
  | 'unknown';

/**
 * A failed identify or grade request, in terms the screen can act on.
 *
 * `resumable` means the server still holds the photos and can run the same
 * operation again. `ambiguous` means nobody knows yet whether it finished.
 */
export class VisionRequestError extends Error {
  readonly code: VisionErrorCode;
  readonly status: number | null;
  readonly operationId: string | null;
  readonly resumable: boolean;
  readonly ambiguous: boolean;
  readonly correction: CaptureCorrection | null;
  readonly side: 'front' | 'back' | null;
  readonly fallback: string | null;

  constructor(init: {
    code: VisionErrorCode;
    message: string;
    status?: number | null;
    operationId?: string | null;
    resumable?: boolean;
    ambiguous?: boolean;
    correction?: CaptureCorrection | null;
    side?: 'front' | 'back' | null;
    fallback?: string | null;
  }) {
    super(init.message);
    this.name = 'VisionRequestError';
    this.code = init.code;
    this.status = init.status ?? null;
    this.operationId = init.operationId ?? null;
    this.resumable = init.resumable ?? false;
    this.ambiguous = init.ambiguous ?? false;
    this.correction = init.correction ?? null;
    this.side = init.side ?? null;
    this.fallback = init.fallback ?? null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const side = (value: unknown): 'front' | 'back' | null =>
  value === 'front' || value === 'back' ? value : null;

/** What to tell the collector for each failure. Server wording is used only for photo problems. */
const MESSAGES: Partial<Record<VisionErrorCode, string>> = {
  network: 'The connection dropped before an answer came back.',
  vision_unavailable: 'Photo recognition is offline right now. Your photos are kept.',
  vision_timeout: 'This is taking longer than usual. It may still finish.',
  vision_bad_response: 'The photo service gave an answer this app could not read.',
  not_ready: 'The photo service is not ready for this yet.',
  operation_unknown: 'The server no longer has these photos.',
  operation_in_progress: 'This is still being worked on.',
  internal_error: 'Something went wrong on the server. Nothing was saved.',
  unknown: 'That did not work.',
};

const SERVER_WORDED: VisionErrorCode[] = [
  'quality_rejected',
  'image_too_large',
  'image_too_small',
  'image_undecodable',
  'image_format_unsupported',
  'image_missing',
  'duplicate_image',
];

function parseCorrection(raw: unknown): CaptureCorrection | null {
  if (!isRecord(raw)) return null;
  const message = text(raw.message);
  const where = side(raw.side);
  if (!message || !where) return null;
  const r = isRecord(raw.region) ? raw.region : null;
  const region =
    r && [r.x, r.y, r.width, r.height].every((v) => finite(v) != null)
      ? { x: r.x as number, y: r.y as number, width: r.width as number, height: r.height as number }
      : null;
  return {
    code: text(raw.code) ?? 'retake',
    side: where,
    message,
    region,
    regionSpace:
      raw.regionSpace === 'original' || raw.regionSpace === 'rectified' ? raw.regionSpace : null,
  };
}

/** Turn any thrown value from an identify/grade call into a VisionRequestError. */
export function toVisionError(error: unknown, operationId: string | null): VisionRequestError {
  if (error instanceof VisionRequestError) return error;
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  if (!response) {
    // No answer at all: the request may or may not have reached the server.
    return new VisionRequestError({
      code: 'network',
      message: MESSAGES.network as string,
      operationId,
      ambiguous: true,
    });
  }
  return errorFromBody(response.data, response.status ?? null, operationId);
}

export function errorFromBody(
  data: unknown,
  status: number | null,
  operationId: string | null
): VisionRequestError {
  const body = isRecord(data) ? data : {};
  const known = (text(body.code) ?? 'unknown') as VisionErrorCode;
  const code: VisionErrorCode =
    known in MESSAGES || SERVER_WORDED.includes(known) || known === 'operation_id_conflict'
      ? known
      : 'unknown';
  const correction = parseCorrection(body.correction);
  const serverMessage = text(body.error);
  return new VisionRequestError({
    code,
    message:
      correction?.message ??
      (SERVER_WORDED.includes(code) && serverMessage ? serverMessage : null) ??
      MESSAGES[code] ??
      (MESSAGES.unknown as string),
    status,
    operationId: text(body.operationId) ?? operationId,
    resumable: body.resumable === true,
    ambiguous: body.ambiguous === true,
    correction,
    side: correction?.side ?? side(body.side),
    fallback: text(body.fallback),
  });
}

// ── Reading a report ─────────────────────────────────────────────────────────

/** A score is usable only on the scale. 0, negatives and blanks are not scores. */
function usableScore(value: unknown): number | null {
  const n = finite(value);
  if (n == null || n <= 0) return null;
  // Estimates stored before 2026 used a 0-250 or 0-1000 scale.
  if (n > 250) return Math.round((n / 100) * 10) / 10;
  if (n > 10) return Math.round((n / 25) * 10) / 10;
  return n;
}

function sideOutcome(raw: unknown): AxisSideOutcome | null {
  if (!isRecord(raw)) return null;
  const score = raw.status === 'withheld' || raw.withheld === true ? null : usableScore(raw.score);
  if (score == null) {
    return {
      score: null,
      status: 'withheld',
      reason: text(raw.reason) ?? text(raw.withheldReason) ?? DEFAULT_WITHHELD_REASON,
      uncertainty: null,
    };
  }
  const u = isRecord(raw.uncertainty) ? raw.uncertainty : null;
  const low = finite(u?.low) ?? finite(raw.scoreLow);
  const high = finite(u?.high) ?? finite(raw.scoreHigh);
  return {
    score,
    status: 'measured',
    reason: null,
    uncertainty: low != null && high != null ? { low, high, basis: text(u?.basis) } : null,
    ...(isRecord(raw.measurement) ? { measurement: raw.measurement } : {}),
  };
}

function axisOutcome(raw: Record<string, unknown>, axis: AxisName): AxisOutcome {
  const contract = isRecord(raw.axes) ? raw.axes[axis] : undefined;
  const front = isRecord(raw.front) ? raw.front[axis] : undefined;
  const back = isRecord(raw.back) ? raw.back[axis] : undefined;
  const combined = sideOutcome(contract ?? raw[axis] ?? front) ?? {
    score: null,
    status: 'withheld' as const,
    reason: 'This axis was not reported.',
    uncertainty: null,
  };
  const sides = isRecord(contract) && isRecord(contract.sides) ? contract.sides : null;
  return {
    ...combined,
    sources:
      isRecord(contract) && Array.isArray(contract.sources)
        ? contract.sources.filter((s): s is string => typeof s === 'string')
        : [],
    sides: {
      front: sideOutcome(sides ? sides.front : front),
      back: sideOutcome(sides ? sides.back : back),
    },
  };
}

function category<T extends CategoryDetails | CenteringDetails>(
  raw: unknown,
  outcome: AxisSideOutcome
): T {
  const c = isRecord(raw) ? raw : {};
  const withheld = outcome.status === 'withheld';
  const next: Record<string, unknown> = {
    ...c,
    score: outcome.score,
    status: outcome.status,
    reason: outcome.reason,
    withheld,
    details: text(c.details) ?? '',
    defects: Array.isArray(c.defects) ? c.defects.filter((d) => typeof d === 'string') : [],
  };
  if (withheld) next.withheldReason = outcome.reason ?? DEFAULT_WITHHELD_REASON;
  else delete next.withheldReason;
  if (outcome.uncertainty) {
    next.scoreLow = outcome.uncertainty.low;
    next.scoreHigh = outcome.uncertainty.high;
  }
  return next as unknown as T;
}

function sideGrading(
  raw: unknown,
  axes: Record<AxisName, AxisOutcome>,
  which: 'front' | 'back'
): SideGrading | undefined {
  if (!isRecord(raw)) return undefined;
  const pick = (axis: AxisName) => axes[axis].sides[which] ?? sideOutcome(raw[axis]) ?? axes[axis];
  return {
    ...raw,
    centering: category<CenteringDetails>(raw.centering, pick('centering')),
    corners: category<CategoryDetails>(raw.corners, pick('corners')),
    edges: category<CategoryDetails>(raw.edges, pick('edges')),
    surface: category<CategoryDetails>(raw.surface, pick('surface')),
  };
}

function overallOutcome(
  raw: Record<string, unknown>,
  axes: Record<AxisName, AxisOutcome>
): OverallOutcome {
  const o = isRecord(raw.overall) ? raw.overall : null;
  const measured = AXIS_NAMES.filter((axis) => axes[axis].status === 'measured');
  const axesWithheld = AXIS_NAMES.filter((axis) => axes[axis].status === 'withheld').map(
    (axis) => ({
      axis,
      reason: axes[axis].reason ?? DEFAULT_WITHHELD_REASON,
    })
  );
  const range = isRecord(raw.psaRange) ? raw.psaRange : null;
  const estimate = o?.status === 'withheld' ? null : usableScore(o ? o.estimate : raw.grade);
  const sidesUsed = Array.isArray(o?.sidesUsed)
    ? o.sidesUsed.filter((s): s is string => typeof s === 'string')
    : [];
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
      axesWithheld,
      sidesUsed,
      method: text(o?.method),
      certification: NOT_A_CERTIFICATION,
    };
  }
  const used = Array.isArray(o?.axesUsed)
    ? AXIS_NAMES.filter((axis) => (o.axesUsed as unknown[]).includes(axis))
    : measured;
  return {
    estimate,
    status: 'measured',
    reason: null,
    low: finite(o?.low) ?? finite(range?.low),
    high: finite(o?.high) ?? finite(range?.high),
    axesUsed: used,
    axesWithheld,
    sidesUsed,
    method: text(o?.method),
    certification: NOT_A_CERTIFICATION,
  };
}

function parseReview(raw: unknown): ReviewSummary {
  if (!isRecord(raw)) return EMPTY_REVIEW;
  return {
    entries: Array.isArray(raw.entries) ? (raw.entries as ReviewEntry[]) : [],
    overrides: isRecord(raw.overrides) ? (raw.overrides as ReviewSummary['overrides']) : {},
    disputes: Array.isArray(raw.disputes) ? (raw.disputes as ReviewEntry[]) : [],
    identity: isRecord(raw.identity) ? (raw.identity as ReviewSummary['identity']) : null,
  };
}

/**
 * Read a report from the API or from this device's saved history. An axis with
 * no usable score comes out as withheld with a reason. Nothing is filled in.
 */
export function parseGradingReport(input: unknown): GradingReport {
  const raw = isRecord(input) ? input : {};
  const axes = {} as Record<AxisName, AxisOutcome>;
  for (const axis of AXIS_NAMES) axes[axis] = axisOutcome(raw, axis);
  const overall = overallOutcome(raw, axes);
  const frontRaw = isRecord(raw.front) ? raw.front : null;
  const totalScore = finite(raw.totalScore);

  return {
    ...(raw as unknown as GradingReport),
    id: text(raw.id) ?? `local-${text(raw.timestamp) ?? 'estimate'}`,
    operationId: text(raw.operationId),
    cardId: text(raw.cardId) ?? '',
    cardName: text(raw.cardName) ?? 'Unknown Card',
    cardConfirmed: raw.cardConfirmed === true,
    game: raw.game === 'onepiece' ? 'onepiece' : 'pokemon',
    axes,
    overall,
    centering: category<CenteringDetails>(raw.centering ?? frontRaw?.centering, axes.centering),
    corners: category<CategoryDetails>(raw.corners ?? frontRaw?.corners, axes.corners),
    edges: category<CategoryDetails>(raw.edges ?? frontRaw?.edges, axes.edges),
    surface: category<CategoryDetails>(raw.surface ?? frontRaw?.surface, axes.surface),
    grade: overall.estimate,
    gradeLabel: overall.estimate == null ? null : text(raw.gradeLabel),
    totalScore:
      overall.estimate == null
        ? null
        : totalScore != null && totalScore > 0
          ? totalScore
          : Math.round(overall.estimate * 100),
    front: sideGrading(raw.front, axes, 'front'),
    back: sideGrading(raw.back, axes, 'back'),
    imageUrl: text(raw.imageUrl) ?? '',
    backImageUrl: text(raw.backImageUrl) ?? undefined,
    timestamp: text(raw.timestamp) ?? '',
    estimatedGradedValue: null,
    review: parseReview(raw.review),
  };
}

export function historyEntryFromReport(report: GradingReport): GradingHistoryEntry {
  const axes = {} as GradingHistoryEntry['axes'];
  for (const axis of AXIS_NAMES) {
    axes[axis] = { score: report.axes[axis].score, status: report.axes[axis].status };
  }
  return {
    id: report.id,
    cardId: report.cardId,
    cardName: report.cardName,
    cardConfirmed: report.cardConfirmed === true,
    game: report.game,
    grade: report.grade,
    gradeStatus: report.overall.status,
    gradeLabel: report.gradeLabel,
    gradeLow: report.overall.low,
    gradeHigh: report.overall.high,
    axes,
    thumb: report.imageUrl || null,
    hasBack: Boolean(report.backImageUrl),
    yourGrade: report.review?.overrides.overall?.value ?? null,
    timestamp: report.timestamp,
    source: 'device',
  };
}

// ── This device's history ────────────────────────────────────────────────────

function readLocal(): GradingReport[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const all: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(all) ? all.map(parseGradingReport) : [];
  } catch {
    return [];
  }
}

/** Evidence crops and full photos are the bulk of a report; a thumbnail is kept. */
function withoutPhotos(report: GradingReport, thumb: string | null): GradingReport {
  const strip = (value: unknown): unknown => {
    if (typeof value === 'string') return value.startsWith('data:image/') ? '' : value;
    if (Array.isArray(value)) return value.map(strip);
    if (isRecord(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, strip(v)]));
    }
    return value;
  };
  return { ...(strip(report) as GradingReport), imageUrl: thumb ?? '' };
}

function writeLocal(reports: GradingReport[]): boolean {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(reports.slice(0, LOCAL_HISTORY_LIMIT)));
    return true;
  } catch {
    return false;
  }
}

function persistLocal(report: GradingReport, thumb: string | null): void {
  const rest = readLocal().filter((r) => r.id !== report.id);
  if (writeLocal([report, ...rest])) return;
  // Out of space: keep the numbers and reasons, drop the pictures, oldest first.
  const light = [withoutPhotos(report, thumb), ...rest.map((r) => withoutPhotos(r, null))];
  for (let keep = light.length; keep >= 1; keep = Math.floor(keep / 2)) {
    if (writeLocal(light.slice(0, keep))) return;
  }
}

export function updateLocalHistoryEntry(id: string, patch: Partial<GradingReport>): void {
  const all = readLocal();
  if (!all.some((r) => r.id === id)) return;
  writeLocal(all.map((r) => (r.id === id ? { ...r, ...patch } : r)));
}

// ── Grading ──────────────────────────────────────────────────────────────────

export interface GradeCardOptions {
  /** One id per attempt. Reuse it to retry; a new photo gets a new id. */
  operationId: string;
  back?: string;
  game: 'pokemon' | 'onepiece';
  /** The candidate print, when one is known. */
  cardId?: string;
  cardName?: string;
  /** True only when the collector has confirmed the print. */
  cardConfirmed?: boolean;
  /** A small preview kept with the history row. */
  thumb?: string | null;
}

interface OperationState {
  state: 'running' | 'interrupted' | 'done' | 'failed' | 'unknown';
  kind?: 'grade' | 'identify';
  response?: unknown;
  problem?: unknown;
}

function unwrapGrading(data: unknown, thumb: string | null): GradingReport {
  const body = isRecord(data) ? data : {};
  const inner = isRecord(body.data) ? body.data : body;
  if (!isRecord(inner.grading)) {
    throw new VisionRequestError({
      code: 'vision_bad_response',
      message: MESSAGES.vision_bad_response as string,
    });
  }
  const report = parseGradingReport(inner.grading);
  persistLocal(report, thumb);
  return report;
}

/**
 * Grade one card from a front photo and, ideally, a back photo (both data
 * URLs). Throws a {@link VisionRequestError}; nothing is retried silently.
 */
export async function gradeCard(front: string, options: GradeCardOptions): Promise<GradingReport> {
  const thumb = options.thumb ?? null;
  try {
    const res = await client.post(
      buildApiUrl('/api/grading/analyze'),
      {
        image: front,
        backImage: options.back,
        game: options.game,
        cardId: options.cardId,
        cardName: options.cardName,
        cardConfirmed: options.cardConfirmed === true,
        thumb: thumb ?? undefined,
      },
      { headers: { 'X-Operation-Id': options.operationId } }
    );
    return unwrapGrading(res.data, thumb);
  } catch (error) {
    throw toVisionError(error, options.operationId);
  }
}

/** Ask the server what became of an operation. Uploads nothing. */
export async function checkOperation(operationId: string): Promise<OperationState> {
  const res = await client.get(buildApiUrl(`/api/grading/operations/${operationId}`), {
    timeout: 10_000,
  });
  const data = isRecord(res.data?.data) ? res.data.data : {};
  const state = data.state;
  return {
    state:
      state === 'running' ||
      state === 'interrupted' ||
      state === 'done' ||
      state === 'failed' ||
      state === 'unknown'
        ? state
        : 'unknown',
    kind: data.kind === 'grade' || data.kind === 'identify' ? data.kind : undefined,
    response: data.response,
    problem: data.problem,
  };
}

export type GradeRecovery =
  | { outcome: 'done'; value: GradingReport }
  | { outcome: 'failed'; error: VisionRequestError }
  | { outcome: 'running' }
  /** The server holds the photos and can run it again. */
  | { outcome: 'resumable'; error: VisionRequestError }
  /** The photos never arrived (or were forgotten): sending again is the collector's call. */
  | { outcome: 'not-received' }
  | { outcome: 'unreachable' };

/** After a lost answer: find out what happened, without uploading anything. */
export async function recoverGrade(
  operationId: string,
  thumb: string | null = null
): Promise<GradeRecovery> {
  let status: OperationState;
  try {
    status = await checkOperation(operationId);
  } catch {
    return { outcome: 'unreachable' };
  }
  switch (status.state) {
    case 'done':
      try {
        return { outcome: 'done', value: unwrapGrading(status.response, thumb) };
      } catch {
        return { outcome: 'not-received' };
      }
    case 'failed':
      return { outcome: 'failed', error: errorFromBody(status.response, null, operationId) };
    case 'running':
      return { outcome: 'running' };
    case 'interrupted':
      return {
        outcome: 'resumable',
        error: errorFromBody(
          { ...(isRecord(status.problem) ? status.problem : {}), resumable: true },
          null,
          operationId
        ),
      };
    default:
      return { outcome: 'not-received' };
  }
}

/** Run an interrupted operation again from the photos the server kept. Uploads nothing. */
export async function resumeGrade(
  operationId: string,
  thumb: string | null = null
): Promise<GradingReport> {
  try {
    const res = await client.post(buildApiUrl(`/api/grading/operations/${operationId}/resume`));
    return unwrapGrading(res.data, thumb);
  } catch (error) {
    throw toVisionError(error, operationId);
  }
}

// ── History ──────────────────────────────────────────────────────────────────

/** Recent estimates: the signed-in collector's from the server, plus this device's. */
export async function getGradingHistory(): Promise<GradingHistoryEntry[]> {
  const local = readLocal().map(historyEntryFromReport);
  let account: GradingHistoryEntry[] = [];
  try {
    const res = await client.get(buildApiUrl('/api/grading/history'), { timeout: 15_000 });
    const rows: unknown = res.data?.data?.history;
    if (Array.isArray(rows)) {
      account = rows
        .filter(isRecord)
        .map((row) => ({ ...(row as unknown as GradingHistoryEntry), source: 'account' as const }));
    }
  } catch {
    // Offline or signed out: this device's history still shows.
  }
  const seen = new Set(account.map((entry) => entry.id));
  return [...account, ...local.filter((entry) => !seen.has(entry.id))].sort((a, b) =>
    b.timestamp.localeCompare(a.timestamp)
  );
}

/** The full report behind a history row. */
export async function getGradingReport(entry: {
  id: string;
  source: 'account' | 'device';
}): Promise<GradingReport | null> {
  const local = readLocal().find((r) => r.id === entry.id) ?? null;
  // A full local copy (with photos) is as good as the server's and needs no request.
  if (local?.imageUrl && (entry.source === 'device' || local.front)) return local;
  try {
    const res = await client.get(
      buildApiUrl(`/api/grading/reports/${encodeURIComponent(entry.id)}`),
      {
        headers: local?.operationId ? { 'X-Operation-Id': local.operationId } : undefined,
        timeout: 30_000,
      }
    );
    const grading: unknown = res.data?.data?.grading;
    return isRecord(grading) ? parseGradingReport(grading) : local;
  } catch {
    return local;
  }
}

export async function getGradingStats(): Promise<GradingStats | null> {
  try {
    const res = await client.get(buildApiUrl('/api/grading/stats'));
    return (res.data?.data?.stats ?? null) as GradingStats | null;
  } catch {
    const graded = readLocal().filter((r) => r.grade != null);
    const total = readLocal().length;
    if (total === 0) return null;
    const grades = graded.map((r) => r.grade as number);
    const counts = new Map<string, number>();
    for (const r of graded) {
      const label = r.gradeLabel ?? String(r.grade);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const avg = grades.length ? grades.reduce((sum, g) => sum + g, 0) / grades.length : null;
    return {
      total,
      estimated: graded.length,
      withheld: total - graded.length,
      avgGrade: avg == null ? null : Math.round(avg * 10) / 10,
      avgTotalScore: avg == null ? null : Math.round(avg * 100),
      bestScore: grades.length ? Math.round(Math.max(...grades) * 100) : null,
      worstScore: grades.length ? Math.round(Math.min(...grades) * 100) : null,
      distribution: [...counts.entries()].map(([gradeLabel, count]) => ({ gradeLabel, count })),
    };
  }
}

// ── The collector's own input ────────────────────────────────────────────────

export type ReviewInput =
  | { kind: 'override'; axis: ReviewAxis; value: number | null; note?: string }
  | {
      kind: 'dispute' | 'confirm';
      axis?: AxisName;
      claimId?: string;
      label: string;
      reason?: 'print' | 'foil' | 'glare' | 'shadow' | 'other';
      note?: string;
    }
  | { kind: 'identity'; cardId: string; cardName: string };

/** Fold one more entry into a review summary. The model's numbers are not touched. */
export function applyReview(
  current: ReviewSummary | undefined,
  input: ReviewInput,
  at: string
): ReviewSummary {
  const base = current ?? EMPTY_REVIEW;
  const entry: ReviewEntry = {
    id: `local-${at}-${base.entries.length}`,
    kind: input.kind,
    axis: 'axis' in input ? (input.axis ?? null) : null,
    value: input.kind === 'override' ? input.value : null,
    claimId: 'claimId' in input ? (input.claimId ?? null) : null,
    label: 'label' in input ? input.label : null,
    reason: 'reason' in input ? (input.reason ?? null) : null,
    note: 'note' in input ? (input.note ?? null) : null,
    cardId: input.kind === 'identity' ? input.cardId : null,
    cardName: input.kind === 'identity' ? input.cardName : null,
    createdAt: at,
  };
  const next: ReviewSummary = {
    entries: [...base.entries, entry],
    overrides: { ...base.overrides },
    disputes: base.disputes,
    identity: base.identity,
  };
  if (input.kind === 'override') {
    if (input.value == null) delete next.overrides[input.axis];
    else
      next.overrides[input.axis] = { value: input.value, note: input.note ?? null, createdAt: at };
  } else if (input.kind === 'identity') {
    next.identity = { cardId: input.cardId, cardName: input.cardName, confirmedAt: at };
  } else {
    const key = (e: ReviewEntry) => e.claimId ?? e.label ?? e.id;
    const others = base.disputes.filter((d) => key(d) !== key(entry));
    next.disputes = input.kind === 'dispute' ? [...others, entry] : others;
  }
  return next;
}

/**
 * Save the collector's own call, dispute or confirmed identity beside a report.
 * Stored on the server when the report lives there, and always on this device.
 * Returns the report with the updated `review`; its model output is unchanged.
 */
export async function saveGradingReview(
  report: GradingReport,
  input: ReviewInput,
  at: string = new Date().toISOString()
): Promise<GradingReport> {
  let review = applyReview(report.review, input, at);
  if (report.operationId) {
    const headers = { 'X-Operation-Id': report.operationId };
    try {
      if (input.kind === 'dispute' || input.kind === 'confirm') {
        // A verdict on one finding is also feedback on the model; the server
        // files it as such and attaches it to the report as a review.
        await client.post(
          buildApiUrl('/api/grading/feedback'),
          {
            gradingId: report.id,
            cardId: report.cardId || undefined,
            cardName: report.cardName || undefined,
            finishType: report.finishType,
            predictedDefect: input.label,
            predictedCategory: input.axis,
            verdict: input.kind === 'dispute' ? 'not-damage' : 'looks-right',
            reason: input.reason,
          },
          { headers, timeout: 10_000 }
        );
      } else {
        const res = await client.post(
          buildApiUrl(`/api/grading/reports/${encodeURIComponent(report.id)}/reviews`),
          input,
          { headers, timeout: 15_000 }
        );
        if (isRecord(res.data?.data?.review)) review = parseReview(res.data.data.review);
      }
    } catch {
      // Kept on this device; the report on screen still shows it.
    }
  }
  const patch: Partial<GradingReport> = {
    review,
    ...(input.kind === 'identity'
      ? { cardId: input.cardId, cardName: input.cardName, cardConfirmed: true }
      : {}),
  };
  updateLocalHistoryEntry(report.id, patch);
  return { ...report, ...patch };
}

// ── Kept for the market dashboard ────────────────────────────────────────────

export function calculateGradedValue(rawPrice: number, grade: number): number {
  if (!rawPrice || rawPrice <= 0) return 0;
  const mult = GRADE_VALUE_MULTIPLIERS[grade] ?? GRADE_VALUE_MULTIPLIERS[Math.round(grade)] ?? 1;
  return Math.round(rawPrice * mult * 100) / 100;
}

export const gradingService = {
  gradeCard,
  resumeGrade,
  recoverGrade,
  getGradingHistory,
  getGradingReport,
  getGradingStats,
  saveGradingReview,
  calculateGradedValue,
  gradeToVaultCondition,
  updateLocalHistoryEntry,
};
