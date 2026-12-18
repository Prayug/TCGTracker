import { useEffect, useMemo, useState } from 'react';
import { cardWishlistService } from '../../../services/cardWishlistService';
import { pokemonApi } from '../../../services/pokemonApi';
import { onePieceApi } from '../../../services/onepieceApi';
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import { fetchCardQuotes } from '../../card-research/quote';
import { finishName } from '../../vault/lots/lotModel';
import { parseHandoff, type Handoff } from '../handoff';

const CONCURRENCY = 4;

type Loaded = { print: Handoff['prints'][number]; card: PokemonCard | OnePieceCard | null };

/**
 * A set checklist (or another surface) sent exact prints here to want. Shows
 * what would be added and adds nothing until the collector confirms; prints
 * already wanted are left as they are.
 */
export function AddFromHandoff({
  search,
  onDone,
}: {
  search: URLSearchParams;
  onDone: (message: string | null) => void;
}) {
  const handoff = useMemo(() => parseHandoff(search), [search]);
  const [loaded, setLoaded] = useState<Loaded[] | null>(null);
  const [busy, setBusy] = useState(false);
  const signature = handoff ? handoff.prints.map((p) => `${p.cardId}|${p.finish ?? ''}`).join(',') : '';

  useEffect(() => {
    if (!handoff) return;
    let cancelled = false;
    const prints = handoff.prints;
    const out: Loaded[] = prints.map((print) => ({ print, card: null }));
    let next = 0;
    const worker = async () => {
      while (!cancelled && next < prints.length) {
        const i = next++;
        try {
          out[i].card =
            handoff.game === 'onepiece'
              ? await onePieceApi.getCardById(prints[i].cardId)
              : await pokemonApi.getCardById(prints[i].cardId);
        } catch {
          out[i].card = null;
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, prints.length) }, worker)).then(
      () => {
        if (!cancelled) setLoaded([...out]);
      }
    );
    return () => {
      cancelled = true;
    };
    // The signature names every print; re-run only when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (!handoff) return null;
  const game = handoff.game;
  const found = (loaded ?? []).filter((l) => l.card);
  const missing = (loaded ?? []).length - found.length;
  const fresh = found.filter(
    (l) =>
      !cardWishlistService
        .getItems(game)
        .some(
          (i) =>
            !i.acquired &&
            i.card.id === l.print.cardId &&
            (i.finish ?? '').toLowerCase() === (l.print.finish ?? '').toLowerCase()
        )
  );

  const add = async () => {
    setBusy(true);
    // Today's quote for each exact print becomes its price when added; unknown stays unknown.
    let cents: Array<number | null> = fresh.map(() => null);
    try {
      const answers = await fetchCardQuotes(
        fresh.slice(0, 100).map((l) => ({ cardId: l.print.cardId, game, finish: l.print.finish }))
      );
      cents = fresh.map((_, i) => {
        const price = answers[i]?.quote?.price;
        return typeof price === 'number' && price > 0 ? Math.round(price * 100) : null;
      });
    } catch {
      // No quote reachable: the wants are added with no price on file, never $0.
    }
    fresh.forEach((l, i) => {
      cardWishlistService.add(l.card as PokemonCard | OnePieceCard, {
        game,
        finish: l.print.finish,
        origin: handoff.origin,
        priceWhenAddedCents: cents[i],
      });
    });
    setBusy(false);
    onDone(
      fresh.length
        ? `Added ${fresh.length} print${fresh.length === 1 ? '' : 's'} from ${handoff.origin.label ?? 'the set'}`
        : null
    );
  };

  return (
    <section
      aria-label="Add prints sent from another page"
      className="border-y border-dashed border-rule-strong py-4"
    >
      <h2 className="font-display text-[19px] leading-tight text-ink-primary">
        Want {handoff.prints.length} print{handoff.prints.length === 1 ? '' : 's'} from{' '}
        {handoff.origin.label ?? 'a set checklist'}
      </h2>
      {loaded == null ? (
        <p className="mt-1 text-[13px] text-ink-secondary" aria-live="polite">
          Looking up the prints…
        </p>
      ) : (
        <>
          <p className="mt-1 text-[13px] text-ink-secondary">
            {fresh.length === 0
              ? 'Every one of these prints is already on your wishlist.'
              : `${fresh.length} new; each is wanted in its exact finish.`}
            {found.length - fresh.length > 0 && fresh.length > 0
              ? ` ${found.length - fresh.length} already wanted are left as they are.`
              : ''}
            {missing > 0 ? ` ${missing} could not be found in the catalog and are left out.` : ''}
          </p>
          {fresh.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-ink-secondary">
              {fresh.slice(0, 12).map((l) => (
                <li key={`${l.print.cardId}|${l.print.finish ?? ''}`}>
                  <span className="text-ink-primary">{l.card?.name}</span>
                  {l.card && 'number' in l.card && l.card.number ? ` No. ${l.card.number}` : ''}
                  {l.print.finish ? ` · ${finishName(l.print.finish)}` : ''}
                </li>
              ))}
              {fresh.length > 12 ? <li>and {fresh.length - 12} more</li> : null}
            </ul>
          ) : null}
        </>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary"
          disabled={loaded == null || fresh.length === 0 || busy}
          onClick={() => void add()}
        >
          {busy ? 'Adding…' : `Add ${fresh.length || ''} to wishlist`.replace('  ', ' ')}
        </button>
        <button type="button" className="btn-secondary" onClick={() => onDone(null)}>
          Not now
        </button>
      </div>
    </section>
  );
}
