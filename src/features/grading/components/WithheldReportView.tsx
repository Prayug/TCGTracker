import type { ReviewInput } from '../../../services/gradingService';
import { AXIS_NAMES, GradingReport, NOT_A_CERTIFICATION } from '../../../types/grading';
import { CATEGORY_LABEL, displayCardName, formatScore } from '../gradingPresentation';
import { OwnCall } from './OwnCall';

/**
 * A report with no overall estimate. It says what could be measured, what
 * could not and why, and what to change in the photos. No number stands in
 * for the missing estimate, and no price or grading advice is derived from it.
 */
export function WithheldReportView({
  report,
  onRetake,
  onReview,
}: {
  report: GradingReport;
  onRetake: () => void;
  onReview: (input: ReviewInput) => void;
}) {
  const measured = AXIS_NAMES.filter((axis) => report.axes[axis].status === 'measured');
  return (
    <section
      data-report="withheld"
      className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"
    >
      <div className="flex flex-wrap items-start gap-3">
        {[report.imageUrl, report.backImageUrl].map((src, index) =>
          src ? (
            <img
              key={index === 0 ? 'front' : 'back'}
              src={src}
              alt={index === 0 ? 'Front of the card' : 'Back of the card'}
              className="max-h-[420px] w-auto max-w-[48%] rounded-md border border-border-subtle bg-surface-inset object-contain"
            />
          ) : null
        )}
      </div>

      <div className="min-w-0 space-y-5">
        <div>
          <h2 className="text-h2 text-ink-primary">{displayCardName(report.cardName)}</h2>
          <p className="mt-3 text-[1.75rem] font-semibold leading-tight text-ink-primary">
            No overall estimate
          </p>
          <p className="mt-1.5 max-w-[52ch] text-[13.5px] text-ink-secondary">
            {report.overall.reason ?? 'Too little could be measured from these photos.'}
          </p>
          <p className="mt-1 text-meta text-ink-muted">{NOT_A_CERTIFICATION}</p>
        </div>

        <table className="w-full text-left text-[13px]">
          <caption className="sr-only">What was measured on each axis</caption>
          <tbody>
            {AXIS_NAMES.map((axis) => {
              const outcome = report.axes[axis];
              return (
                <tr key={axis} className="border-b border-rule align-top first:border-t">
                  <th scope="row" className="w-28 py-2 font-medium text-ink-primary">
                    {CATEGORY_LABEL[axis]}
                  </th>
                  <td className="py-2">
                    {outcome.score != null ? (
                      <span className="font-mono tabular-nums text-ink-primary">
                        {formatScore(outcome.score)}
                        {outcome.uncertainty ? (
                          <span className="text-ink-muted">
                            {' '}
                            ({formatScore(outcome.uncertainty.low)} to{' '}
                            {formatScore(outcome.uncertainty.high)})
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      <>
                        <span className="text-ink-secondary">Not measured</span>
                        <span className="block text-meta text-ink-muted">{outcome.reason}</span>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {measured.length > 0 && (
          <p className="max-w-[52ch] text-meta text-ink-muted">
            The measured axes above stand on their own. They are not averaged into a grade, because
            the missing ones could move it either way.
          </p>
        )}

        {report.cannotRuleOut && report.cannotRuleOut.length > 0 && (
          <div>
            <h3 className="text-h3 text-ink-primary">What these photos cannot rule out</h3>
            <ul className="mt-1 space-y-0.5 text-[13px] text-ink-secondary">
              {report.cannotRuleOut.map((item) => (
                <li key={item.kind}>{item.reason}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onRetake} className="btn-primary h-11 sm:h-9">
            Retake the photos
          </button>
        </div>

        <OwnCall report={report} onReview={onReview} />
      </div>
    </section>
  );
}
