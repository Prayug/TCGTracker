export interface CropImage {
  label: string;
  image: string;
  location?: { x: number; y: number; width: number; height: number };
}

export interface CenteringMm {
  leftMm: number;
  rightMm: number;
  topMm: number;
  bottomMm: number;
  leftRight: string;
  topBottom: string;
}

export type AxisName = 'centering' | 'corners' | 'edges' | 'surface';
export const AXIS_NAMES: AxisName[] = ['centering', 'corners', 'edges', 'surface'];

/**
 * `measured` carries a score. `withheld` means the photos could not support a
 * score: it is `null` with a reason, never 0 and never a perfect score.
 */
export type AxisStatus = 'measured' | 'withheld';

export interface AxisUncertainty {
  low: number;
  high: number;
  /** Where the bound came from: border-fit, heuristic-band or calibration. */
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

export const NOT_A_CERTIFICATION =
  'This is an estimate from photos. It is not a grade from a grading company.';

export type Region = { x: number; y: number; width: number; height: number };

/** One instruction the collector can act on, with where it applies on the photo. */
export interface CaptureCorrection {
  code: string;
  side: 'front' | 'back';
  message: string;
  region: Region | null;
  regionSpace: 'original' | 'rectified' | null;
}

/** One finding, with the crop that shows it. */
export interface GradingClaim {
  id: string;
  kind: string;
  category: AxisName | string;
  side: 'front' | 'back';
  severity: string;
  confidence: number | null;
  label: string;
  region: Region | null;
  regionSpace: 'original' | 'rectified' | null;
  crop: string | null;
  mergedFrom: number | null;
  affectsScore: boolean;
}

export type ReviewAxis = 'overall' | AxisName;
export type ReviewKind = 'override' | 'dispute' | 'confirm' | 'identity';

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

/** The collector's own input, kept beside the model output and never replacing it. */
export interface ReviewSummary {
  entries: ReviewEntry[];
  overrides: Partial<Record<ReviewAxis, { value: number; note: string | null; createdAt: string }>>;
  disputes: ReviewEntry[];
  identity: { cardId: string; cardName: string; confirmedAt: string } | null;
}

export const EMPTY_REVIEW: ReviewSummary = {
  entries: [],
  overrides: {},
  disputes: [],
  identity: null,
};

export interface CenteringDetails {
  /** PSA-style 1.0–10.0 half-point score. Null when this category was not scored. */
  score: number | null;
  status?: AxisStatus;
  reason?: string | null;
  details: string;
  deviations: {
    leftRight: number;
    topBottom: number;
    mm?: CenteringMm;
    borders?: Record<string, number>;
  };
  defects: string[];
  crops?: CropImage[];
  detections?: DefectDetection[];
  withheld?: boolean;
  withheldReason?: string;
  confidence?: number;
  confidenceBand?: 'low' | 'moderate' | 'high';
  scoreLow?: number;
  scoreHigh?: number;
}

export interface CornerDetail {
  name: string;
  /** PSA-style 1.0–10.0 */
  fray: number;
  fill: number;
  angle: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface DefectDetection {
  label: string;
  kind?: string;
  category?: string;
  severity?: string;
  confidence?: number;
  coverage?: number;
  location?: { x: number; y: number; width: number; height: number };
}

export interface QualityCheck {
  id: string;
  status: 'pass' | 'warn' | 'fail' | string;
  message: string;
  value?: number;
}

export interface CategoryDetails {
  /** PSA-style 1.0–10.0 half-point score. Null when this category was not scored. */
  score: number | null;
  status?: AxisStatus;
  reason?: string | null;
  details: string;
  defects: string[];
  crops?: CropImage[];
  deviations?: Record<string, unknown>;
  withheld?: boolean;
  withheldReason?: string;
  confidence?: number;
  confidenceBand?: 'low' | 'moderate' | 'high';
  detections?: DefectDetection[];
  scoreLow?: number;
  scoreHigh?: number;
}

export interface DefectRegion {
  category: 'centering' | 'corners' | 'edges' | 'surface';
  side?: 'front' | 'back';
  label: string;
  severity: 'minor' | 'moderate' | 'severe';
  cropImage: string;
  location?: { x: number; y: number; width: number; height: number };
}

export interface SideGrading {
  centering: CenteringDetails;
  corners: CategoryDetails;
  edges: CategoryDetails;
  surface: CategoryDetails;
}

/**
 * A photo estimate as the API returns it. Everything here except `review` is
 * what the model said; `review` is the collector's own input beside it.
 */
export interface GradingReport {
  id: string;
  /** Present for estimates stored on the server; also a guest's key to their own report. */
  operationId?: string | null;
  cardId: string;
  cardName: string;
  /** True once the collector has confirmed which print this is. */
  cardConfirmed?: boolean;
  game: 'pokemon' | 'onepiece';
  axes: Record<AxisName, AxisOutcome>;
  overall: OverallOutcome;
  centering: CenteringDetails;
  corners: CategoryDetails;
  edges: CategoryDetails;
  surface: CategoryDetails;
  /** grade * 100 (e.g. 9.5 → 950). Null when no overall estimate was given. */
  totalScore: number | null;
  /** PSA-style 1.0–10.0. Null when the model withheld an overall estimate. */
  grade: number | null;
  gradeLabel: string | null;
  imageUrl: string;
  backImageUrl?: string;
  timestamp: string;
  /** Always null from the API: a value is attached only after the print is confirmed. */
  estimatedGradedValue?: number | null;
  suggestedCondition?: string;
  review?: ReviewSummary;
  claims?: GradingClaim[];
  reflections?: Array<{ side: 'front' | 'back'; region: Region; note?: string }>;
  /** What two straight-on photos cannot rule out, in plain words. */
  cannotRuleOut?: Array<{ kind: string; reason: string }>;
  rectified?: { front?: string | null; back?: string | null };
  defectRegions?: DefectRegion[];
  /** Full front/back data from Python backend */
  front?: SideGrading;
  back?: SideGrading;
  /** 0–1 pipeline confidence */
  confidence?: number;
  retakeRecommended?: boolean;
  limitations?: string;
  quality?: {
    ok?: boolean;
    metrics?: Record<string, number>;
    code?: string;
    message?: string;
    surfaceOk?: boolean;
    surfaceMessage?: string;
    glareRatio?: number;
    finishHint?: string;
    checks?: QualityCheck[];
  };
  backQuality?: GradingResult['quality'];
  extraction?: {
    found?: boolean;
    method?: string;
    confidence?: number;
    overlay?: string;
    tiltDeg?: number;
  };
  provider?: {
    onnxRuntime?: boolean;
    usingHeuristics?: boolean;
    models?: Record<string, boolean>;
  };
  surfaceRefused?: boolean;
  surfaceRetakeRecommended?: boolean;
  psaRange?: { low: number; high: number };
  psaDistribution?: Array<{ grade: number; pct: number }>;
  /** Immutable model estimate. User Yes/No does not overwrite this. */
  modelGrade?: number;
  finishType?: string;
  scanMode?: 'quick' | 'precision';
  tcgScore?: {
    overall: number;
    categories: {
      centering?: number | null;
      corners?: number | null;
      edges?: number | null;
      surface?: number | null;
    };
  };
  multiFrame?: {
    frameCount?: number;
    glareRatio?: number;
    persistentDefectCoverage?: number;
    surfaceConfirmed?: boolean;
    unconfirmedLikelyGlare?: boolean;
    message?: string;
    front?: Record<string, unknown>;
    back?: Record<string, unknown>;
  };
  frameCount?: number;
}

/** A report that carries an overall estimate. Code that does grade math takes this. */
export interface GradingResult extends GradingReport {
  totalScore: number;
  grade: number;
  gradeLabel: string;
}

/** Narrow a report to one with an overall number. A withheld estimate never passes. */
export function hasOverallEstimate(report: GradingReport): report is GradingResult {
  return (
    report.overall?.status !== 'withheld' &&
    typeof report.grade === 'number' &&
    Number.isFinite(report.grade) &&
    report.grade > 0
  );
}

/** One row of the history list: enough to recognise an estimate, without its photos. */
export interface GradingHistoryEntry {
  id: string;
  cardId: string;
  cardName: string;
  cardConfirmed: boolean;
  game: 'pokemon' | 'onepiece';
  grade: number | null;
  gradeStatus: AxisStatus;
  gradeLabel: string | null;
  gradeLow: number | null;
  gradeHigh: number | null;
  axes: Record<AxisName, { score: number | null; status: AxisStatus }>;
  thumb: string | null;
  hasBack: boolean;
  yourGrade: number | null;
  timestamp: string;
  /** Where the full report lives. */
  source: 'account' | 'device';
}

export interface GradingStats {
  total: number;
  /** How many have an overall estimate, and how many were withheld. */
  estimated?: number;
  withheld?: number;
  avgGrade: number | null;
  avgTotalScore: number | null;
  bestScore: number | null;
  worstScore: number | null;
  distribution: Array<{ gradeLabel: string; count: number }>;
}

/** Multipliers used to estimate slab value from raw market price. */
export const GRADE_VALUE_MULTIPLIERS: Record<number, number> = {
  10: 3.5,
  9.5: 3.0,
  9: 2.5,
  8.5: 2.0,
  8: 1.75,
  7.5: 1.5,
  7: 1.3,
  6.5: 1.15,
  6: 1.1,
  5.5: 1.05,
  5: 1.0,
  4.5: 0.9,
  4: 0.85,
  3.5: 0.75,
  3: 0.7,
  2.5: 0.6,
  2: 0.5,
  1.5: 0.4,
  1: 0.35,
};

export function gradeToVaultCondition(grade: number): import('./pokemon').CardCondition {
  if (grade >= 9) return 'near-mint';
  if (grade >= 7) return 'lightly-played';
  if (grade >= 5) return 'moderately-played';
  if (grade >= 3) return 'heavily-played';
  return 'damaged';
}

/**
 * Normalize legacy TAG-style scores (0–250) to PSA-style (1–10).
 * Call this when rendering gauge values from stored history.
 */
export function normalizeScore(score: number): number {
  if (score > 10 || score > 100) {
    // Legacy TAG: 0–250 scale → divide by 25
    if (score <= 250) return Math.round((score / 25) * 10) / 10;
    // TAG 0–1000 → divide by 100
    return Math.round((score / 100) * 10) / 10;
  }
  return score;
}
