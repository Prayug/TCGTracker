import { useEffect, useState } from 'react';
import { pricing } from '@tcgtracker/shared';
import { MiniSeries } from '../../../components/exchange/MiniSeries';
import { PriceHistoryApi } from '../../../services/priceHistoryApi';
import { onePieceApi } from '../../../services/onepieceApi';
import type { PokemonCard } from '../../../types/pokemon';
import { finishLabel } from '../finishLabel';
import type { Want } from '../wantModel';

type Obs = { date: string; price: number; source?: string };
type State = { status: 'loading' | 'ready' | 'failed'; points: Obs[] };

/** Observed prices for the want's exact print (its own finish), as the card page reads them. */
async function loadPrintSeries(want: Want): Promise<Obs[]> {
  if (want.game === 'onepiece') {
    const history = await onePieceApi.getPriceHistory(want.cardId);
    return history.map((p) => ({ ...p, source: 'optcg' }));
  }
  const card = want.item.card as PokemonCard;
  return PriceHistoryApi.getPokemonCardPriceHistory({
    id: card.id,
    name: card.name,
    set: card.set,
    number: card.number,
    rarity: card.rarity,
    productId: card.tcgplayer?.productId,
    variant: want.finish ?? undefined,
  });
}

/**
 * The day in the want's timestamp, as written: the day the series below starts at. Read
 * from its digits, so the label names that day in every time zone.
 */
function dayText(iso: string): string {
  return pricing.formatMarketDay(pricing.isoDayOf(iso)) ?? iso.slice(0, 10);
}

/**
 * What the market did since the collector added this want: the observed
 * series from the day it was added, never smoothed or filled. Loads only
 * when the row's details are open.
 */
export function SinceAddedSeries({ want }: { want: Want }) {
  const [state, setState] = useState<State>({ status: 'loading', points: [] });
  const [attempt, setAttempt] = useState(0);
  const from = want.addedAt.slice(0, 10);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading', points: [] });
    loadPrintSeries(want)
      .then((points) => {
        if (cancelled) return;
        setState({
          status: 'ready',
          points: points.filter((p) => p.price > 0 && p.date.slice(0, 10) >= from),
        });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'failed', points: [] });
      });
    return () => {
      cancelled = true;
    };
    // The exact print and the day it was added name the series.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want.cardId, want.game, want.finish, from, attempt]);

  const print = finishLabel(want.game, want.finish);
  return (
    <section aria-label={`Observed prices since ${dayText(want.addedAt)}`} className="min-w-0">
      <p className="mb-1 text-[12.5px] text-ink-muted">
        Observed since added, {dayText(want.addedAt)}
        {print ? ` · ${print}` : ''}
      </p>
      {state.status === 'loading' ? (
        <p className="text-[12.5px] text-ink-secondary" aria-live="polite">
          Loading the observed prices…
        </p>
      ) : state.status === 'failed' ? (
        <p className="text-[12.5px] text-ink-secondary">
          The price history could not be loaded right now.{' '}
          <button
            type="button"
            className="text-accent hover:underline"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </p>
      ) : (
        <MiniSeries
          points={state.points}
          label={`${want.name}${print ? `, ${print}` : ''}, since added`}
          height={72}
          emptyText={`No price has been observed for this print since it was added on ${dayText(want.addedAt)}.`}
        />
      )}
    </section>
  );
}
