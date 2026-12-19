import React from 'react';
import { GradingHistoryEntry } from '../../../types/grading';
import {
  displayCardName,
  formatScore,
  historyHeadline,
  relativeTime,
} from '../gradingPresentation';

interface GradingHistoryProps {
  history: GradingHistoryEntry[];
  onSelect?: (entry: GradingHistoryEntry) => void;
  selectedId?: string;
  /** Injected so the relative times are testable. */
  now?: number;
}

export const GradingHistory: React.FC<GradingHistoryProps> = ({
  history,
  onSelect,
  selectedId,
  now = Date.now(),
}) => {
  if (history.length === 0) return null;

  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3 border-b border-rule pb-2">
        <h2 className="text-h2 text-ink-primary">Recent estimates</h2>
        <p className="text-meta text-ink-muted">{history.length} saved</p>
      </div>
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {history.slice(0, 12).map((item) => {
          const active = item.id === selectedId;
          return (
            <li key={item.id} className="shrink-0">
              <button
                type="button"
                onClick={() => onSelect?.(item)}
                aria-current={active ? 'true' : undefined}
                className={`flex w-56 cursor-pointer items-center gap-2.5 rounded-md border px-2.5 py-2 text-left transition-colors ${
                  active
                    ? 'border-accent bg-accent-muted'
                    : 'border-border-subtle bg-surface-inset hover:border-border-default'
                }`}
              >
                {item.thumb ? (
                  <img src={item.thumb} alt="" className="h-12 w-9 shrink-0 rounded object-cover" />
                ) : (
                  <span className="block h-12 w-9 shrink-0 rounded bg-surface-hover" aria-hidden />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium text-ink-primary">
                    {displayCardName(item.cardName)}
                  </span>
                  <span className="block truncate text-[13px] text-ink-secondary">
                    {historyHeadline(item)}
                  </span>
                  <span className="block truncate text-meta text-ink-muted">
                    {item.yourGrade != null ? `Your call ${formatScore(item.yourGrade)} · ` : ''}
                    {relativeTime(item.timestamp, now)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
