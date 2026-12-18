import type { journal } from '@tcgtracker/shared';
import { money } from '../../components/exchange/rangeMath';
import { FREEZE_SOURCE, instantLabel, mediumDate, splitMadeAtTheTime } from './replayModel';

const centsOrUnknown = (value: number | null) => (value == null ? 'Unknown' : money(value));

/**
 * What the app actually said on or before the day: stored predictions and
 * frozen records, each with the time it was written. Kept apart from the
 * rebuilt view, which the app never said at the time.
 */
export function MadeAtTheTime({
  items,
  day,
  selectedRecordId,
  onOpenRecord,
}: {
  items: journal.ReplayResponse['madeAtTheTime'];
  day: string;
  selectedRecordId: string | null;
  onOpenRecord: (ref: journal.FrozenRecordRef) => void;
}) {
  const { predictions, records } = splitMadeAtTheTime(items);
  return (
    <section aria-labelledby="replay-said-title" className="border-l-2 border-ink-primary pl-4">
      <h2 id="replay-said-title" className="text-[17px] font-medium text-ink-primary">
        Said at the time
      </h2>
      {items.length === 0 ? (
        <p className="mt-1 max-w-[62ch] text-[13.5px] text-ink-secondary">
          Nothing the app said about this print on or before {mediumDate(day)} was stored. The view
          above is a rebuilt experiment, not a prediction made then.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-rule border-y border-rule">
          {records.map((ref) => (
            <li key={ref.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="text-[14px] text-ink-primary">
                  Frozen record about {mediumDate(ref.asOfDay)}
                </p>
                <p className="text-meta text-ink-muted">
                  Written {instantLabel(ref.createdAt)} from {FREEZE_SOURCE[ref.source]}
                </p>
              </div>
              {selectedRecordId === ref.id ? (
                <span className="text-meta text-ink-secondary">Shown above</span>
              ) : (
                <button
                  type="button"
                  className="btn-secondary h-11 text-[13px]"
                  onClick={() => onOpenRecord(ref)}
                >
                  Open this record
                </button>
              )}
            </li>
          ))}
          {predictions.map((p) => (
            <li
              key={`${p.predictionDate}-${p.horizonDays}-${p.modelVersion ?? ''}`}
              className="py-2"
            >
              <p className="text-[14px] text-ink-primary">
                Stored {p.horizonDays}-day prediction for {mediumDate(p.predictionDate)}
              </p>
              <p className="font-mono text-[12.5px] tabular-nums text-ink-secondary">
                {centsOrUnknown(p.lowCents)} to {centsOrUnknown(p.highCents)}, middle{' '}
                {centsOrUnknown(p.midCents)}
                {p.suggestedAction ? ` · ${p.suggestedAction}` : ''}
              </p>
              <p className="text-meta text-ink-muted">
                {p.createdAt ? `Written ${instantLabel(p.createdAt)}` : 'Write time not recorded'}
                {p.modelVersion ? ` · model ${p.modelVersion}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
