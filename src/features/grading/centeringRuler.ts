import type { GradingResult } from '../../types/grading';

/**
 * Centering as measured from the outer and inner borders, per side, with the
 * error bounds the vision service fitted. Nothing here is derived from a score:
 * without a measurement there is no reading.
 */
export type CenteringAxisReading = {
  /** Share of the wider border, in percent (50 = perfectly centred). */
  ratio: number;
  low: number;
  high: number;
  /** Which border is the wider one; null when the two are equal or unknown. */
  wider: 'left' | 'right' | 'top' | 'bottom' | null;
  /** Border widths in millimetres, in reading order (left, right) or (top, bottom). */
  mm: [number, number] | null;
};

export type CenteringSideReading = {
  side: 'front' | 'back';
  status: 'measured' | 'withheld' | 'missing';
  reason: string | null;
  leftRight: CenteringAxisReading | null;
  topBottom: CenteringAxisReading | null;
  /** How many standard deviations the bounds span, as the service reported. */
  boundSigmas: number | null;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function axisReading(
  raw: unknown,
  borders: Record<string, unknown> | null,
  a: 'left' | 'top',
  b: 'right' | 'bottom'
): CenteringAxisReading | null {
  const r = rec(raw);
  const ratio = num(r?.ratio);
  if (ratio == null || ratio < 0 || ratio > 100) return null;
  const share = Math.max(ratio, 100 - ratio);
  const low = num(r?.low);
  const high = num(r?.high);
  const ma = num(borders?.[a]);
  const mb = num(borders?.[b]);
  return {
    ratio: share,
    low: low != null ? Math.max(50, Math.min(low, share)) : share,
    high: high != null ? Math.max(high, share) : share,
    wider: ma != null && mb != null ? (ma > mb ? a : mb > ma ? b : null) : null,
    mm: ma != null && mb != null ? [ma, mb] : null,
  };
}

export function centeringReadings(result: GradingResult): CenteringSideReading[] {
  const axis = result.axes?.centering;
  return (['front', 'back'] as const).map((side) => {
    const s = axis?.sides?.[side] ?? null;
    if (!s) {
      return {
        side,
        status: 'missing',
        reason: side === 'back' && !result.backImageUrl ? 'No back photo was sent.' : null,
        leftRight: null,
        topBottom: null,
        boundSigmas: null,
      };
    }
    if (s.status === 'withheld') {
      return {
        side,
        status: 'withheld',
        reason: s.reason,
        leftRight: null,
        topBottom: null,
        boundSigmas: null,
      };
    }
    const m = rec(s.measurement);
    const borders = rec(m?.bordersMm);
    const leftRight = axisReading(m?.leftRight, borders, 'left', 'right');
    const topBottom = axisReading(m?.topBottom, borders, 'top', 'bottom');
    return {
      side,
      status: leftRight || topBottom ? 'measured' : 'missing',
      reason: null,
      leftRight,
      topBottom,
      boundSigmas: num(m?.boundSigmas),
    };
  });
}

/** "52.1/47.9" for a wider-border share. */
export function splitLabel(share: number): string {
  const a = Math.round(share * 10) / 10;
  const b = Math.round((100 - share) * 10) / 10;
  return `${a}/${b}`;
}

/** Where a share sits on a ruler running from 50/50 to `max`/(100-max), 0-1. */
export function rulerPosition(share: number, max: number): number {
  if (max <= 50) return 0;
  return Math.min(1, Math.max(0, (share - 50) / (max - 50)));
}

/** The ruler's far end: 75/25, or further when a reading or bound goes past it. */
export function rulerMax(readings: CenteringSideReading[]): number {
  let max = 75;
  for (const r of readings) {
    for (const a of [r.leftRight, r.topBottom]) {
      if (a) max = Math.max(max, Math.ceil((a.high + 5) / 5) * 5);
    }
  }
  return Math.min(100, max);
}
