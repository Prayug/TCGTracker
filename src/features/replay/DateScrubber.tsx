import { useId, useMemo, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  addDays,
  clampDay,
  dayForKey,
  daysBetween,
  isDay,
  longDate,
  mediumDate,
  type ScrubRange,
} from './replayModel';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The first day of every month inside the range, as a share of its length. */
function monthTicks(range: ScrubRange): Array<{ day: string; label: string; pct: number }> {
  const span = Math.max(1, daysBetween(range.min, range.max));
  const ticks: Array<{ day: string; label: string; pct: number }> = [];
  let year = Number(range.min.slice(0, 4));
  let month = Number(range.min.slice(5, 7));
  for (let i = 0; i < 400; i += 1) {
    const day = `${year}-${String(month).padStart(2, '0')}-01`;
    if (day > range.max) break;
    if (day >= range.min) {
      ticks.push({
        day,
        label: month === 1 ? `${MONTHS[0]} ${String(year).slice(2)}` : MONTHS[month - 1],
        pct: (daysBetween(range.min, day) / span) * 100,
      });
    }
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return ticks;
}

/**
 * The replay date as a slider over days. Arrow keys move one day (a week with
 * Shift), PageUp and PageDown a week, Home and End to the ends, and the value
 * is announced as a full date. The step buttons and the date field reach the
 * same days without dragging.
 */
export function DateScrubber({
  value,
  range,
  onChange,
  label = 'Replay date',
  className,
}: {
  /** `YYYY-MM-DD`, inside `range`. */
  value: string;
  range: ScrubRange;
  onChange: (day: string) => void;
  label?: string;
  className?: string;
}) {
  const id = useId();
  const span = Math.max(1, daysBetween(range.min, range.max));
  const offset = Math.min(span, Math.max(0, daysBetween(range.min, value)));
  const ticks = useMemo(() => monthTicks(range), [range]);
  // Month names on every other tick when a year of them would collide; the
  // scrubber sits in a narrow column on desktop as well as on a phone.
  const sparse = ticks.length > 7;

  const move = (day: string) => {
    const next = clampDay(day, range);
    if (next !== value) onChange(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const next = dayForKey(event.key, value, range, event.shiftKey);
    if (next == null) return;
    // The browser's own step would move by its idea of a page; ours is in days.
    event.preventDefault();
    move(next);
  };

  return (
    <div className={cn('min-w-0', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <label htmlFor={id} className="text-meta text-ink-secondary">
          {label}
        </label>
        <output
          htmlFor={id}
          className="font-mono text-[15px] font-medium tabular-nums text-ink-primary"
        >
          {longDate(value)}
        </output>
      </div>

      <div className="mt-1 flex items-center gap-2">
        <button
          type="button"
          className="btn-icon h-11 w-11 shrink-0"
          aria-label="Previous day"
          disabled={value <= range.min}
          onClick={() => move(addDays(value, -1))}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <input
            id={id}
            type="range"
            className="h-11 w-full"
            min={0}
            max={span}
            step={1}
            value={offset}
            aria-valuetext={longDate(value)}
            aria-describedby={`${id}-keys`}
            onChange={(event) => move(addDays(range.min, Number(event.target.value)))}
            onKeyDown={onKeyDown}
          />
          <div aria-hidden className="relative mx-2 h-4">
            {ticks.map((tick, index) => (
              <span
                key={tick.day}
                className="absolute top-0 -translate-x-1/2 whitespace-nowrap font-mono text-[10.5px] text-ink-muted"
                style={{ left: `${tick.pct}%` }}
              >
                <span className="mx-auto block h-1 w-px bg-rule-strong" />
                <span className={cn(sparse && index % 2 === 1 && 'invisible')}>{tick.label}</span>
              </span>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="btn-icon h-11 w-11 shrink-0"
          aria-label="Next day"
          disabled={value >= range.max}
          onClick={() => move(addDays(value, 1))}
        >
          <ChevronRight className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-2 text-meta text-ink-secondary">
          Jump to
          <input
            type="date"
            className="input h-9 w-auto font-mono text-[13px]"
            value={value}
            max={range.max}
            onChange={(event) => {
              const day = event.target.value;
              if (isDay(day) && day <= range.max) onChange(day);
            }}
          />
        </label>
        <button
          type="button"
          className="btn-ghost h-9 text-[13px]"
          disabled={value === range.max}
          onClick={() => move(range.max)}
        >
          Today
        </button>
        <p id={`${id}-keys`} className="text-meta text-ink-muted">
          {mediumDate(range.min)} to {mediumDate(range.max)}. Arrow keys move a day, Page Up and
          Page Down a week, Home and End to either end.
        </p>
      </div>
    </div>
  );
}
