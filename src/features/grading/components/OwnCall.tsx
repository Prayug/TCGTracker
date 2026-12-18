import { useState } from 'react';
import type { ReviewInput } from '../../../services/gradingService';
import { AXIS_NAMES, GradingReport, ReviewAxis } from '../../../types/grading';
import { CATEGORY_LABEL, formatScore } from '../gradingPresentation';

const STEPS = Array.from({ length: 19 }, (_, i) => 10 - i * 0.5);
const AXES: ReviewAxis[] = ['overall', ...AXIS_NAMES];

const modelValue = (report: GradingReport, axis: ReviewAxis): number | null =>
  axis === 'overall' ? report.overall.estimate : report.axes[axis].score;

/**
 * The collector's own numbers, recorded beside the model's. The model's
 * estimate is shown unchanged in the next column and is never edited.
 */
export function OwnCall({
  report,
  onReview,
}: {
  report: GradingReport;
  onReview: (input: ReviewInput) => void;
}) {
  const overrides = report.review?.overrides ?? {};
  const [note, setNote] = useState(overrides.overall?.note ?? '');
  const any = Object.keys(overrides).length > 0;

  return (
    <details className="text-[13px]" open={any} data-own-call>
      <summary className="cursor-pointer select-none font-medium text-ink-secondary hover:text-ink-primary">
        {any ? 'Your own call' : 'Record your own call'}
      </summary>
      <p className="mt-1.5 max-w-[52ch] text-meta text-ink-muted">
        You are holding the card; the photos are not. Your numbers are saved next to the estimate.
        The estimate itself stays as it was.
      </p>
      <table className="mt-2 w-full max-w-md text-left">
        <thead>
          <tr className="border-b border-rule text-meta text-ink-muted">
            <th scope="col" className="py-1 font-normal">
              Axis
            </th>
            <th scope="col" className="py-1 font-normal">
              From photos
            </th>
            <th scope="col" className="py-1 font-normal">
              Yours
            </th>
          </tr>
        </thead>
        <tbody>
          {AXES.map((axis) => {
            const model = modelValue(report, axis);
            const label = axis === 'overall' ? 'Overall' : CATEGORY_LABEL[axis];
            return (
              <tr key={axis} className="border-b border-rule">
                <th scope="row" className="py-1.5 font-normal text-ink-primary">
                  {label}
                </th>
                <td className="py-1.5 font-mono tabular-nums text-ink-secondary">
                  {model == null ? (
                    <span className="font-sans text-ink-muted">Not measured</span>
                  ) : (
                    formatScore(model)
                  )}
                </td>
                <td className="py-1.5">
                  <select
                    className="input h-11 w-24 py-0 font-mono tabular-nums sm:h-8"
                    aria-label={`Your ${label.toLowerCase()} call`}
                    value={overrides[axis]?.value ?? ''}
                    onChange={(e) =>
                      onReview({
                        kind: 'override',
                        axis,
                        value: e.target.value === '' ? null : Number(e.target.value),
                        ...(axis === 'overall' && note.trim() ? { note: note.trim() } : {}),
                      })
                    }
                  >
                    <option value="">None</option>
                    {STEPS.map((step) => (
                      <option key={step} value={step}>
                        {formatScore(step)}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {overrides.overall ? (
        <label className="mt-2 block max-w-md">
          <span className="mb-1 block text-meta text-ink-muted">
            Why your overall call differs (optional)
          </span>
          <input
            className="input w-full"
            value={note}
            maxLength={280}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => {
              const current = overrides.overall;
              if (!current || (current.note ?? '') === note.trim()) return;
              onReview({
                kind: 'override',
                axis: 'overall',
                value: current.value,
                ...(note.trim() ? { note: note.trim() } : {}),
              });
            }}
          />
        </label>
      ) : null}
    </details>
  );
}
