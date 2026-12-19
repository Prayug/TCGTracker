import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { journal } from '@tcgtracker/shared';
import { PageShell } from '../../components/layout/PageShell';
import { Artwork, type ArtworkSource } from '../../components/exchange/Artwork';
import { EditionCaption } from '../../components/exchange/FeaturedPrint';
import { cardPath } from '../../components/exchange/paths';
import { pokemonApi } from '../../services/pokemonApi';
import { onePieceApi } from '../../services/onepieceApi';
import { ReplayWorkspace } from './ReplayWorkspace';
import { marketDayOf, parseReplayAddress } from './replayModel';

interface CardFace {
  art: ArtworkSource;
  setName: string | null;
}

function useCardFace(print: journal.PrintRef): CardFace | null {
  const [face, setFace] = useState<CardFace | null>(null);
  useEffect(() => {
    let live = true;
    setFace(null);
    const load =
      print.game === 'onepiece'
        ? onePieceApi.getCardById(print.cardId)
        : pokemonApi.getCardById(print.cardId);
    load.then(
      (card) => {
        if (!live || !card) return;
        setFace({
          art: {
            id: card.id,
            name: card.name,
            images: card.images,
            number: card.number,
            set: { id: card.set?.id, name: card.set?.name },
          },
          setName: card.set?.name ?? null,
        });
      },
      // Without the catalog entry the plate still carries the id; the replay works regardless.
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [print.game, print.cardId]);
  return face;
}

/**
 * /replay/:id — market replay for one print, addressed by the URL so a
 * journal entry or a shared link opens the same day, horizon and record.
 */
export function ReplayPage() {
  const { id = '' } = useParams();
  const [search, setSearch] = useSearchParams();
  const today = useMemo(() => marketDayOf(new Date()), []);
  const address = useMemo(() => parseReplayAddress(id, search, today), [id, search, today]);
  const { game, cardId, finish } = address.print;
  const print = useMemo<journal.PrintRef>(() => ({ game, cardId, finish }), [game, cardId, finish]);
  const face = useCardFace(print);

  const update = useCallback(
    (change: (next: URLSearchParams) => void, replace: boolean) => {
      setSearch(
        (prev) => {
          const next = new URLSearchParams(prev);
          change(next);
          return next;
        },
        { replace }
      );
    },
    [setSearch]
  );
  const onDateChange = useCallback(
    (day: string) => update((next) => next.set('date', day), true),
    [update]
  );
  const onHorizonChange = useCallback(
    (h: journal.ReplayHorizon) =>
      update((next) => (h === 30 ? next.delete('horizon') : next.set('horizon', String(h))), true),
    [update]
  );
  const onOpenRecord = useCallback(
    (ref: journal.FrozenRecordRef) =>
      update((next) => {
        next.set('record', ref.id);
        next.set('date', ref.asOfDay);
      }, false),
    [update]
  );

  const name = face?.art.name ?? cardId;
  const parts = [face?.setName, face?.art.number ? `#${face.art.number}` : null, finish].filter(
    (p): p is string => Boolean(p)
  );

  return (
    <PageShell wide>
      <ReplayWorkspace
        print={print}
        date={address.date}
        today={today}
        horizonDays={address.horizonDays}
        recordId={address.recordId}
        onDateChange={onDateChange}
        onHorizonChange={onHorizonChange}
        onOpenRecord={onOpenRecord}
        header={
          <>
            <p className="text-meta text-ink-secondary">
              <Link to={cardPath(cardId)} className="text-accent hover:underline">
                Card research
              </Link>{' '}
              / Market replay
            </p>
            <div className="mt-3 flex gap-4 lg:block">
              <div className="w-28 shrink-0 sm:w-36 lg:w-56">
                <Artwork card={face?.art ?? { id: cardId, name }} priority />
              </div>
              <EditionCaption
                as="h1"
                size="lg"
                name={name}
                parts={parts}
                className="min-w-0 lg:mt-4"
              />
            </div>
          </>
        }
      />
    </PageShell>
  );
}
