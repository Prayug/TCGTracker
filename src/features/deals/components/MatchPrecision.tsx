import { useCallback, useEffect, useState } from 'react';
import { fetchMatchPrecision } from '../../../services/dealsApi';
import type { MatchPrecision as Report } from '../../../services/dealsApi';
import { INCORRECT_MATCH_LABELS, INCORRECT_MATCH_REASONS } from '../types';
import { joinWords } from '../qualified';

const CLASS_LABELS: Record<string, string> = {
  exact: 'Exact print and grade',
  proxy_custom: 'Proxy or custom',
  lot: 'Lot',
  sealed: 'Sealed',
  accessory: 'Accessory',
  wrong_language: 'Wrong language',
  wrong_print: 'Wrong print or finish',
  wrong_set: 'Same number, other set',
  grade_unclear: 'Grade unclear',
  unrelated: 'Unrelated',
};

const pct = (value: number | null): string =>
  value == null ? 'none yet' : `${(value * 100).toFixed(value === 1 ? 0 : 1)}%`;

/**
 * How often the listing matcher is right, from the same judge the crawl uses:
 * hand-labelled synthetic listings for everyone, and the matches people
 * confirmed or rejected for signed-in readers.
 */
export function MatchPrecision({ signedIn }: { signedIn: boolean }) {
  const [report, setReport] = useState<Report | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback((signal?: AbortSignal) => {
    setFailed(false);
    fetchMatchPrecision(signal)
      .then((data) => setReport(data))
      .catch((error: unknown) => {
        if ((error as { name?: string })?.name === 'CanceledError') return;
        setFailed(true);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load, signedIn]);

  if (failed) {
    return (
      <div className="text-[13px] text-ink-secondary" role="status">
        The precision report did not load.{' '}
        <button type="button" className="btn-ghost h-11 sm:h-9" onClick={() => load()}>
          Try again
        </button>
      </div>
    );
  }
  if (!report) {
    return <p className="text-[13px] text-ink-muted">Running the benchmark…</p>;
  }

  const { synthetic, tally, reviewed } = report;
  const rejectedReasons = tally
    ? INCORRECT_MATCH_REASONS.filter((reason) => (tally.byReason[reason] ?? 0) > 0).map(
        (reason) => `${tally.byReason[reason]} ${INCORRECT_MATCH_LABELS[reason].toLowerCase()}`
      )
    : [];

  return (
    <div className="space-y-4 text-[13px] text-ink-secondary">
      <p className="max-w-[68ch]">
        On {synthetic.cases} hand-labelled listings, hard negatives included, the matcher accepted{' '}
        {synthetic.accepted} and {synthetic.acceptedCorrect} of those named the exact print and
        grade (precision {pct(synthetic.acceptPrecision)}). {pct(synthetic.exactRecall)} of genuine
        singles were accepted without a person; {pct(synthetic.reviewRate)} of all cases went to
        Review instead of being decided.
      </p>
      <div className="max-w-3xl">
        <table className="ledger ledger-tight">
          <caption className="sr-only">Match precision and recall by class</caption>
          <thead>
            <tr>
              <th scope="col">What the listing really was</th>
              <th scope="col" className="num">
                Cases
              </th>
              <th scope="col" className="num">
                Precision
              </th>
              <th scope="col" className="num">
                Recall
              </th>
              <th scope="col" className="num hidden sm:table-cell">
                To review
              </th>
              <th scope="col" className="num hidden sm:table-cell">
                Wrongly accepted
              </th>
            </tr>
          </thead>
          <tbody>
            {synthetic.classes.map((row) => (
              <tr key={row.class}>
                <th scope="row" className="text-left font-normal">
                  {CLASS_LABELS[row.class] ?? row.class}
                </th>
                <td className="num">{row.support}</td>
                <td className="num">{pct(row.precision)}</td>
                <td className="num">{pct(row.recall)}</td>
                <td className="num hidden sm:table-cell">{row.review}</td>
                <td className="num hidden sm:table-cell">{row.wrongAccepts}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!signedIn ? (
        <p className="text-ink-muted">Sign in to see how the matches people reviewed held up.</p>
      ) : tally && tally.confirmed + tally.rejected > 0 ? (
        <p className="max-w-[68ch]">
          People reviewed {tally.confirmed + tally.rejected} matches: {tally.confirmed} confirmed,{' '}
          {tally.rejected} rejected
          {rejectedReasons.length ? ` (${joinWords(rejectedReasons)})` : ''}. That is{' '}
          {pct(tally.observedPrecision)} right as shown.
          {reviewed
            ? ` Replayed through today's matcher, ${reviewed.accepted} of ${reviewed.cases} would be accepted, ${reviewed.accepted - reviewed.acceptedCorrect} of them wrongly.`
            : ''}
        </p>
      ) : (
        <p className="text-ink-muted">
          No reviewed matches yet. Each “right card” or one-tap reason you give is counted here.
        </p>
      )}
    </div>
  );
}
