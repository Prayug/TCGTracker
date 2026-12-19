import { useEffect, useMemo, useRef, useState } from 'react';
import { SectionHeader } from '../../../components/exchange/Section';
import { Unavailable } from '../../../components/exchange/Price';
import { StepPriceChart } from '../../../components/exchange/StepPriceChart';
import {
  setTrackerService,
  VALUE_HISTORY_RANGES,
  type SetScopeHistory,
  type ValueHistoryRange,
} from '../../../services/setTrackerService';
import {
  centsToDollars,
  parseScope,
  scopeLabel,
  scopeToParams,
  type BasketHistory,
  type ScopeSummary,
} from '../scope/setScope';
import { RULE_PCT, historyNotes } from '../scope/historyNotes';
import { cn } from '@/lib/utils';

const RANGES = VALUE_HISTORY_RANGES.filter((r) => r.key !== '1d');

/**
 * Price history under the page's scope. Two stable baskets: every slot of
 * the scope, and the slots missing today. The second line answers "what did
 * my shopping list cost before", so buying a card never bends it.
 */
export function ScopeHistory({
  setId,
  setName,
  game,
  summary,
}: {
  setId: string;
  setName: string;
  game: 'pokemon' | 'onepiece';
  summary: ScopeSummary;
}) {
  const [range, setRange] = useState<ValueHistoryRange>('90d');
  // An answer is kept with what it was asked for, so a late or previous answer
  // (another scope, set or game) is never drawn under this one's label, and the
  // missing-slots line of an older basket is never drawn as today's.
  const [answer, setAnswer] = useState<{
    key: string;
    basketKey: string;
    history: SetScopeHistory;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0);

  const scope = summary.scope;
  const scopeKey = JSON.stringify(scopeToParams(scope));
  // With nothing owned the missing basket is the whole scope; with nothing missing there is none.
  const partial = summary.owned > 0 && summary.missing > 0;
  const basketKey = useMemo(
    () =>
      partial
        ? summary.statuses
            .filter((s) => !s.owned)
            .map((s) => s.slot.slotId)
            .join('\n')
        : '',
    [partial, summary.statuses]
  );

  const answerKey = `${game}|${setId}|${scopeKey}`;
  const data = answer && answer.key === answerKey ? answer.history : null;
  // While a new basket loads after holdings change, the scope's own line stays (dimmed).
  const completion = data && answer?.basketKey === basketKey ? data.completion : null;

  useEffect(() => {
    // Every change supersedes the request in flight, including one to an empty scope.
    const id = ++request.current;
    if (summary.required === 0) {
      setAnswer(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    // Rebuilt from its key: the scope object changes identity whenever the URL does.
    const params = JSON.parse(scopeKey) as Record<string, string>;
    setTrackerService
      .getScopeHistory(
        setId,
        range,
        parseScope((key) => params[key] ?? null),
        basketKey ? basketKey.split('\n') : null,
        game
      )
      .then((h) => {
        if (id === request.current) setAnswer({ key: answerKey, basketKey, history: h });
      })
      .catch(() => {
        if (id !== request.current) return;
        setAnswer(null);
        setFailed(true);
      })
      .finally(() => {
        if (id === request.current) setLoading(false);
      });
  }, [setId, game, range, scopeKey, basketKey, answerKey, attempt, summary.required]);

  const label = scopeLabel(scope);
  const series = useMemo(() => {
    if (!data) return [];
    const toPoints = (b: BasketHistory) =>
      b.points.map((p) => ({ date: p.date, price: centsToDollars(p.valueCents) }));
    // A line that follows fewer slots than its basket says so, so its last point is
    // never read as the figure above it (which sums every priced slot today).
    const slotsOf = (b: BasketHistory) =>
      b.stableCount < b.basketCount ? `, ${b.stableCount} of ${b.basketCount} slots` : '';
    const out = [];
    if (data.value.meetsCoverageRule) {
      out.push({
        key: 'value',
        label: `Set value (${label.toLowerCase()}${slotsOf(data.value)})`,
        color: 'var(--chart-series-1)',
        points: toPoints(data.value),
      });
    }
    if (completion?.meetsCoverageRule) {
      const slots = slotsOf(completion);
      out.push({
        key: 'completion',
        label: slots ? `Today's missing slots (${slots.slice(2)})` : "Today's missing slots",
        color: 'var(--chart-series-2)',
        points: toPoints(completion),
      });
    }
    return out;
  }, [data, completion, label]);

  return (
    <section aria-labelledby="hist-h">
      <SectionHeader
        id="hist-h"
        title="Price history"
        note={`${label}. Each line follows a fixed basket of slots, so it moves with prices and not with what was counted.`}
        action={
          <div className="segmented" role="radiogroup" aria-label="Range">
            {RANGES.map((r) => (
              <button
                key={r.key}
                type="button"
                role="radio"
                aria-checked={range === r.key}
                onClick={() => setRange(r.key)}
              >
                {r.label}
              </button>
            ))}
          </div>
        }
      />

      {summary.required === 0 ? (
        <p className="mt-3 text-meta text-ink-muted">This scope asks for nothing in this set.</p>
      ) : loading && !data ? (
        <div className="skeleton mt-4 h-60 rounded" aria-busy="true" />
      ) : failed ? (
        <Unavailable
          title="Price history did not load"
          className="mt-4"
          action={
            <button
              type="button"
              className="text-[13px] text-accent hover:underline"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </button>
          }
        >
          The figures above are today's prices and are not affected.
        </Unavailable>
      ) : data ? (
        <div className={cn('mt-4', loading && 'opacity-60')}>
          {series.length > 0 ? (
            <StepPriceChart
              title={`${setName} price history, ${label}`}
              series={series}
              height={220}
              gapDays={7}
            />
          ) : (
            <Unavailable title="Not enough price history to draw a line for this scope" compact>
              A line is drawn only when at least {RULE_PCT}% of the slots, carrying at least{' '}
              {RULE_PCT}% of today&apos;s value, have prices from the same day on.
            </Unavailable>
          )}
          <ul className="mt-3 space-y-1 text-meta text-ink-muted" data-testid="history-notes">
            {historyNotes({
              value: data.value,
              completion,
              required: summary.required,
              owned: summary.owned,
              missing: summary.missing,
              game,
            }).map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
