import { useId, useMemo } from 'react';
import type { GradingResult } from '../../../types/grading';
import {
  CenteringAxisReading,
  centeringReadings,
  rulerMax,
  rulerPosition,
  splitLabel,
} from '../centeringRuler';

const SIDE_WORD = { front: 'front', back: 'back' } as const;

/**
 * The measured left/right and top/bottom centering for one side, each on a
 * ruler from 50/50 with the fitted error band. Follows the loupe's side toggle.
 */
export function CenteringRuler({
  result,
  side,
  className = '',
}: {
  result: GradingResult;
  side: 'front' | 'back';
  className?: string;
}) {
  const headingId = useId();
  const readings = useMemo(() => centeringReadings(result), [result]);
  const reading = readings.find((r) => r.side === side);
  const max = useMemo(() => rulerMax(readings), [readings]);
  if (!reading) return null;

  return (
    <section
      aria-labelledby={headingId}
      data-centering-ruler={reading.status}
      className={`border-t border-rule pt-3 ${className}`}
    >
      <h4 id={headingId} className="text-[13.5px] font-medium text-ink-primary">
        Centering on the {SIDE_WORD[side]}
      </h4>
      {reading.status === 'measured' ? (
        <>
          <div className="mt-2 space-y-3">
            {reading.leftRight ? (
              <AxisRuler label="Left and right" reading={reading.leftRight} max={max} />
            ) : null}
            {reading.topBottom ? (
              <AxisRuler label="Top and bottom" reading={reading.topBottom} max={max} />
            ) : null}
          </div>
          <p className="mt-2 text-meta text-ink-muted">
            Measured from the borders after straightening the photo. The shaded band is the
            measurement’s error range
            {reading.boundSigmas != null ? ` (${reading.boundSigmas} standard deviations)` : ''}.
          </p>
        </>
      ) : (
        <p className="mt-1 text-meta text-ink-secondary">
          {reading.status === 'withheld'
            ? `Not measured${reading.reason ? `: ${reading.reason}` : '.'}`
            : (reading.reason ?? 'No border measurement came with this estimate.')}
        </p>
      )}
    </section>
  );
}

function AxisRuler({
  label,
  reading,
  max,
}: {
  label: string;
  reading: CenteringAxisReading;
  max: number;
}) {
  const at = (share: number) => `${rulerPosition(share, max) * 100}%`;
  const lowPos = rulerPosition(reading.low, max);
  const highPos = rulerPosition(reading.high, max);
  return (
    <div>
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px]">
        <span className="text-ink-secondary">{label}</span>
        <span className="font-mono tabular-nums text-ink-primary">
          {splitLabel(reading.ratio)}
          <span className="ml-1.5 font-sans text-meta text-ink-muted">
            {reading.low !== reading.high
              ? `between ${splitLabel(reading.low)} and ${splitLabel(reading.high)}`
              : 'no bound reported'}
          </span>
        </span>
      </p>
      <span aria-hidden className="relative mt-1.5 block h-2 bg-surface-inset">
        <span
          className="absolute top-0 h-full bg-rule-strong"
          style={{ left: `${lowPos * 100}%`, width: `${Math.max(0.5, (highPos - lowPos) * 100)}%` }}
        />
        <span
          className="absolute -top-1 h-4 w-0.5 -translate-x-1/2 bg-ink-primary"
          style={{ left: at(reading.ratio) }}
        />
      </span>
      <span
        aria-hidden
        className="mt-0.5 flex justify-between font-mono text-[11px] tabular-nums text-ink-muted"
      >
        <span>50/50</span>
        <span>{splitLabel(max)}</span>
      </span>
      {reading.mm ? (
        <p className="mt-0.5 text-meta text-ink-muted">
          Borders {reading.mm[0].toFixed(2)} and {reading.mm[1].toFixed(2)} mm
          {reading.wider ? `, ${reading.wider} wider` : ', equal'}
        </p>
      ) : null}
    </div>
  );
}
