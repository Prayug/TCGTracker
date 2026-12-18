import { useEffect, useMemo, useState } from 'react';
import { cardWishlistService } from '../../../services/cardWishlistService';
import { pokemonApi } from '../../../services/pokemonApi';
import {
  OnePieceAmbiguousIdError,
  onePieceApi,
  type OnePiecePrintCandidate,
} from '../../../services/onepieceApi';
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import { Artwork } from '../../../components/exchange/Artwork';
import { fetchCardQuotes } from '../../card-research/quote';
import { finishName } from '../../vault/lots/lotModel';
import { parseHandoff, type Handoff, type HandoffPrint } from '../handoff';
import { finishLabel } from '../finishLabel';

const CONCURRENCY = 4;
const QUOTE_BATCH = 100;
const THUMBS = 8;

type AnyCard = PokemonCard | OnePieceCard;

interface Loaded {
  print: HandoffPrint;
  card: AnyCard | null;
  /** Several One Piece printings share this id; the collector chooses, price never does. */
  candidates?: OnePiecePrintCandidate[];
  choosing?: boolean;
}

async function lookUp(game: Handoff['game'], print: HandoffPrint): Promise<Loaded> {
  try {
    const card =
      game === 'onepiece'
        ? await onePieceApi.getCardById(print.cardId)
        : await pokemonApi.getCardById(print.cardId);
    return { print, card };
  } catch (err) {
    if (err instanceof OnePieceAmbiguousIdError) {
      return { print, card: null, candidates: err.candidates };
    }
    return { print, card: null };
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * A set checklist (or another surface) sent exact prints here to want. Shows
 * what would be added and adds nothing until the collector confirms; prints
 * already wanted are left as they are, and an id several One Piece printings
 * share waits for the collector to choose the printing.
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
  const signature = handoff
    ? `${handoff.game}:${handoff.prints.map((p) => `${p.cardId}|${p.finish ?? ''}`).join(',')}`
    : '';

  useEffect(() => {
    if (!handoff) return;
    let cancelled = false;
    setLoaded(null);
    const prints = handoff.prints;
    const out: Loaded[] = prints.map((print) => ({ print, card: null }));
    let next = 0;
    const worker = async () => {
      while (!cancelled && next < prints.length) {
        const i = next++;
        out[i] = await lookUp(handoff.game, prints[i]);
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
    // The signature names the game and every print; re-run only when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (!handoff) return null;
  const game = handoff.game;
  const rows = loaded ?? [];
  const found = rows.filter((l): l is Loaded & { card: AnyCard } => l.card != null);
  const ambiguous = rows.filter((l) => !l.card && l.candidates && l.candidates.length > 0);
  const missing = rows.length - found.length - ambiguous.length;
  const stored = cardWishlistService.getItems(game);
  const fresh = found.filter(
    (l) =>
      !stored.some(
        (i) =>
          !i.acquired &&
          i.card.id === l.card.id &&
          (i.finish ?? '').toLowerCase() === (l.print.finish ?? '').toLowerCase()
      )
  );
  const already = found.length - fresh.length;
  // Name the set the prints share once they are looked up; the link carries only its id.
  const setNames = new Set(
    found.map((l) => (l.card as { set?: { name?: string } }).set?.name).filter(Boolean)
  );
  const setName = setNames.size === 1 ? ([...setNames][0] as string) : null;
  const origin = { ...handoff.origin, label: setName ?? handoff.origin.label };
  const from = origin.label ?? 'a set checklist';

  const choose = async (index: number, catalogId: string) => {
    if (!catalogId) return;
    setLoaded((prev) =>
      prev ? prev.map((l, i) => (i === index ? { ...l, choosing: true } : l)) : prev
    );
    const picked = await lookUp(game, { ...rows[index].print, cardId: catalogId });
    setLoaded((prev) =>
      prev
        ? prev.map((l, i) =>
            i === index
              ? picked.card
                ? { print: rows[index].print, card: picked.card }
                : { ...l, choosing: false }
              : l
          )
        : prev
    );
  };

  const add = async () => {
    setBusy(true);
    // Today's quote for each exact print becomes its price when added; unknown stays unknown.
    const cents: Array<number | null> = fresh.map(() => null);
    for (let start = 0; start < fresh.length; start += QUOTE_BATCH) {
      const chunk = fresh.slice(start, start + QUOTE_BATCH);
      try {
        const answers = await fetchCardQuotes(
          chunk.map((l) => ({ cardId: l.card.id, game, finish: l.print.finish }))
        );
        chunk.forEach((_, j) => {
          const answer = answers[j];
          const price = answer?.found ? answer.quote?.price : null;
          cents[start + j] =
            typeof price === 'number' && price > 0 ? Math.round(price * 100) : null;
        });
      } catch {
        // No quote reachable: these wants are added with no price on file, never $0.
      }
    }
    fresh.forEach((l, i) => {
      cardWishlistService.add(l.card, {
        game,
        finish: l.print.finish,
        origin,
        priceWhenAddedCents: cents[i],
      });
    });
    setBusy(false);
    onDone(fresh.length ? `Added ${plural(fresh.length, 'print')} from ${from}` : null);
  };

  const thumbs = fresh.slice(0, THUMBS);

  return (
    <section
      aria-labelledby="handoff-title"
      className="border-b border-rule-strong bg-surface-raised px-4 py-4 sm:px-5"
    >
      <h2 id="handoff-title" className="font-display text-[19px] leading-tight text-ink-primary">
        Want {plural(handoff.prints.length, 'print')} from {from}
        {handoff.scope ? ` (${handoff.scope})` : ''}?
      </h2>
      {loaded == null ? (
        <p className="mt-1 text-[13px] text-ink-secondary" aria-live="polite">
          Looking up the prints…
        </p>
      ) : (
        <div aria-live="polite">
          <p className="mt-1 text-[13px] text-ink-secondary">
            {fresh.length === 0
              ? ambiguous.length
                ? 'Choose the printing below to add it.'
                : 'Every one of these prints is already on your wishlist.'
              : `${plural(fresh.length, 'new print')}, each wanted in its exact finish, with today’s price kept as the price when added.`}
            {already > 0 && fresh.length > 0 ? ` ${already} already wanted stay as they are.` : ''}
            {missing > 0
              ? ` ${missing} could not be found in the catalog and ${missing === 1 ? 'is' : 'are'} left out.`
              : ''}
            {handoff.dropped > 0
              ? ` The link named ${handoff.dropped} more than one list takes; add them from the set page in parts.`
              : ''}
          </p>
          {thumbs.length > 0 ? (
            <ul
              className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-8 sm:gap-3"
              aria-label="New prints"
            >
              {thumbs.map((l) => (
                <li key={`${l.card.id}|${l.print.finish ?? ''}`} className="min-w-0">
                  <Artwork
                    card={l.card}
                    flat
                    printName={l.print.finish ? finishName(l.print.finish) : undefined}
                    alt={`${l.card.name}${l.print.finish ? `, ${finishName(l.print.finish)}` : ''}`}
                  />
                  <p className="mt-1 truncate text-[12px] leading-tight text-ink-primary">
                    {l.card.name}
                  </p>
                  <p className="truncate text-[11.5px] leading-tight text-ink-muted">
                    {finishLabel(game, l.print.finish) ??
                      (l.card as { set?: { name?: string } }).set?.name}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
          {fresh.length > THUMBS ? (
            <p className="mt-2 text-[12.5px] text-ink-muted">
              and {plural(fresh.length - THUMBS, 'more print')}
            </p>
          ) : null}
          {ambiguous.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {ambiguous.map((l) => {
                const index = rows.indexOf(l);
                const id = `handoff-pick-${index}`;
                return (
                  <li key={id} className="flex flex-wrap items-center gap-2 text-[13px]">
                    <label htmlFor={id} className="text-ink-secondary">
                      <span className="font-mono text-ink-primary">{l.print.cardId}</span> is
                      printed in {l.candidates?.length} sets. Which one do you want?
                    </label>
                    <select
                      id={id}
                      className="input h-11 w-full sm:h-10 sm:w-auto"
                      defaultValue=""
                      disabled={l.choosing}
                      onChange={(e) => void choose(index, e.target.value)}
                    >
                      <option value="" disabled>
                        Choose a printing
                      </option>
                      {l.candidates?.map((c) => (
                        <option key={c.catalogId} value={c.catalogId}>
                          {c.cardName} · {c.setName || c.setId}
                        </option>
                      ))}
                    </select>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary h-11 sm:h-10"
          disabled={loaded == null || fresh.length === 0 || busy}
          onClick={() => void add()}
        >
          {busy
            ? 'Adding…'
            : fresh.length
              ? `Add ${plural(fresh.length, 'print')} to wishlist`
              : 'Add to wishlist'}
        </button>
        <button type="button" className="btn-secondary h-11 sm:h-10" onClick={() => onDone(null)}>
          Not now
        </button>
      </div>
    </section>
  );
}
