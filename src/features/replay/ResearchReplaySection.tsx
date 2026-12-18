import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { journal } from '@tcgtracker/shared';
import type { ResearchExtensionProps } from '../card-research/extensions';
import { ReplayWorkspace } from './ReplayWorkspace';
import { marketDayOf, replayPath } from './replayModel';

/**
 * Market replay as a card research section, for the print on screen. The day
 * starts at today and lives in the section; "Open on its own page" carries it
 * to /replay/:id with an address that can be shared or bookmarked.
 */
export default function ResearchReplaySection({ cardId, game, finish }: ResearchExtensionProps) {
  const today = useMemo(() => marketDayOf(new Date()), []);
  const print = useMemo<journal.PrintRef>(() => ({ game, cardId, finish }), [game, cardId, finish]);
  const [date, setDate] = useState(today);
  const [horizonDays, setHorizonDays] = useState<journal.ReplayHorizon>(30);
  // An opened record belongs to the print it was opened on; switching finish or
  // card drops it rather than showing one print's record under another.
  const printKey = `${game}|${cardId}|${finish ?? ''}`;
  const [opened, setOpened] = useState<{ printKey: string; id: string } | null>(null);
  const recordId = opened && opened.printKey === printKey ? opened.id : null;

  const onOpenRecord = useCallback(
    (ref: journal.FrozenRecordRef) => {
      setOpened({ printKey, id: ref.id });
      setDate(ref.asOfDay);
    },
    [printKey]
  );

  return (
    <ReplayWorkspace
      embedded
      print={print}
      date={date}
      today={today}
      horizonDays={horizonDays}
      recordId={recordId}
      onDateChange={setDate}
      onHorizonChange={setHorizonDays}
      onOpenRecord={onOpenRecord}
      footer={
        <p className="mt-4 text-meta text-ink-secondary">
          Move the date back to see what this print looked like then, without hindsight.{' '}
          <Link
            to={replayPath(print, { date, horizonDays, recordId })}
            className="text-accent underline-offset-2 hover:underline"
          >
            Open on its own page
          </Link>
        </p>
      }
    />
  );
}
