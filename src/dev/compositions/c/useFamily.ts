import { useEffect, useMemo, useState } from 'react';
import type { PokemonCard, PokemonSet } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import { pokemonApi } from '../../../services/pokemonApi';
import { onePieceApi } from '../../../services/onepieceApi';
import { PriceHistoryApi } from '../../../services/priceHistoryApi';
import {
  fetchAllGradedPriceHistory,
  fetchGradedPrices,
  type AllGradedPriceHistoryResult,
  type GradedPriceEntry,
  type GradedPriceResult,
} from '../../../services/gradedPricesApi';
import { finishLabel, isOnePieceCardLike } from '../../../features/card-research/useCardResearch';
import { resolveQuote, type Quote } from '../../../features/card-research/quote';
import {
  onePieceFamily,
  onePieceNumberFromId,
  pokemonFamily,
  positive,
  type AnyCard,
  type Obs,
  type Sibling,
} from './model';

export interface Family {
  status: 'loading' | 'ready' | 'missing';
  anchor: AnyCard | null;
  isOnePiece: boolean;
  siblings: Sibling[];
  /** Other prints or graded holders are still arriving; the anchor is already readable. */
  pending: boolean;
  /** The sold-listing guide for the raw card, when the graded source carries one. */
  rawGuide: GradedPriceEntry | null;
  gradedFetchedAt: string | null;
}

interface FamilyState {
  id: string;
  anchor: AnyCard | null;
  missing: boolean;
  prints: AnyCard[] | null;
  graded: GradedPriceResult | null;
  gradedDone: boolean;
}

const blank = (id: string): FamilyState => ({
  id,
  anchor: null,
  missing: false,
  prints: null,
  graded: null,
  gradedDone: false,
});

/**
 * One card and its relatives, from the existing services. The anchor paints
 * as soon as it resolves; prints and graded holders join the sheet as they
 * arrive, and a source that fails simply contributes no frames.
 */
export function useFamily(id: string | undefined, stub?: AnyCard): Family {
  const cardId = id ?? '';
  const isOP = isOnePieceCardLike(stub && stub.id === cardId ? stub : undefined, cardId);
  const [state, setState] = useState<FamilyState>(() => ({
    ...blank(cardId),
    anchor: stub && stub.id === cardId ? stub : null,
  }));
  const current = state.id === cardId ? state : blank(cardId);

  useEffect(() => {
    if (!cardId) return;
    let live = true;
    const patch = (p: Partial<FamilyState>) =>
      setState((s) => (s.id === cardId ? { ...s, ...p } : { ...blank(cardId), ...p }));
    setState((s) =>
      s.id === cardId ? s : { ...blank(cardId), anchor: stub && stub.id === cardId ? stub : null }
    );

    const loadGraded = (card: AnyCard) => {
      const pokemon = card as PokemonCard;
      fetchGradedPrices({
        cardId: card.id,
        cardName: card.name,
        setId: card.set?.id,
        setName: card.set?.name,
        cardNumber: card.number,
        language: isOP ? undefined : pokemon.language,
        matchName: isOP ? undefined : pokemon.matchName,
        variant: isOP ? 'normal' : (pokemon.preferredVariant ?? undefined),
        game: isOP ? 'onepiece' : 'pokemon',
        cardImageId: isOP ? (card as OnePieceCard).cardImageId : undefined,
      })
        .then((graded) => live && patch({ graded, gradedDone: true }))
        .catch(() => live && patch({ gradedDone: true }));
    };

    if (isOP) {
      const number = onePieceNumberFromId(cardId);
      onePieceApi
        .searchCards(number)
        .then(async (found) => {
          if (!live) return;
          let cards = found.filter((c) => c.number === number);
          if (cards.length === 0) {
            const single = await onePieceApi.getCardById(cardId);
            cards = single ? [single] : [];
          }
          if (!live) return;
          const { anchor } = onePieceFamily(cardId, cards, []);
          if (!anchor) return patch({ missing: true, prints: [], gradedDone: true });
          patch({ anchor, prints: cards });
          loadGraded(anchor);
        })
        .catch(() => live && patch({ missing: true, prints: [], gradedDone: true }));
    } else {
      pokemonApi
        .getCardById(cardId)
        .then((card) => {
          if (!live) return;
          if (!card) return patch({ missing: true, prints: [], gradedDone: true });
          patch({ anchor: card });
          loadGraded(card);
          const language = card.language === 'ja' ? 'all' : 'en';
          pokemonApi
            .searchCards(card.matchName || card.name, undefined, 60, language)
            .then((prints) => live && patch({ prints }))
            .catch(() => live && patch({ prints: [] }));
        })
        .catch(() => live && patch({ missing: true, prints: [], gradedDone: true }));
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the stub only seeds the first paint
  }, [cardId, isOP]);

  const { anchor, prints, graded, gradedDone, missing } = current;
  const siblings = useMemo(() => {
    if (!anchor) return [];
    const rows = graded?.prices ?? [];
    if (isOP) {
      return onePieceFamily(anchor.id, (prints ?? [anchor]) as OnePieceCard[], rows).siblings;
    }
    return pokemonFamily(anchor as PokemonCard, (prints as PokemonCard[] | null) ?? [], rows);
  }, [anchor, prints, graded, isOP]);

  return {
    status: anchor ? 'ready' : missing ? 'missing' : 'loading',
    anchor,
    isOnePiece: isOP,
    siblings,
    pending: Boolean(anchor) && (prints == null || !gradedDone),
    rawGuide:
      graded?.prices.find((p) => p.grader === 'ungraded' && positive(p.price) != null) ?? null,
    gradedFetchedAt: graded?.fetchedAt ?? null,
  };
}

/* ───────────────────────── Observed series per frame ───────────────────────── */

const seriesCache = new Map<string, Promise<Obs[]>>();
const gradedCache = new Map<string, Promise<AllGradedPriceHistoryResult | null>>();

/** A frame's observed series, fetched once per frame key. A failed source reads as empty. */
export function loadSeries(s: Sibling): Promise<Obs[]> {
  const hit = seriesCache.get(s.key);
  if (hit) return hit;
  let run: Promise<Obs[]>;
  if (s.kind === 'grade' && s.graded) {
    const variant = s.isOnePiece ? 'normal' : s.finishKey;
    const k = `${s.card.id}|${variant ?? ''}`;
    let all = gradedCache.get(k);
    if (!all) {
      all = fetchAllGradedPriceHistory({ cardId: s.card.id, days: 2000, variant });
      gradedCache.set(k, all);
    }
    const { grader, grade } = s.graded;
    run = all.then(
      (res) =>
        res?.series
          .find((x) => x.grader === grader && x.grade === grade)
          ?.points.filter((p) => p.price > 0)
          .map((p) => ({ date: p.date, price: p.price, source: 'pricecharting_sold' })) ?? []
    );
  } else if (s.isOnePiece) {
    run = onePieceApi
      .getPriceHistory(s.card.id)
      .then((h) => h.map((p) => ({ ...p, source: 'optcg' })));
  } else {
    const card = s.card as PokemonCard;
    run = PriceHistoryApi.getPokemonCardPriceHistory({
      id: card.id,
      name: card.name,
      set: card.set,
      number: card.number,
      rarity: card.rarity,
      productId: card.tcgplayer?.productId,
      variant: s.finishKey,
    });
  }
  const safe = run.catch(() => [] as Obs[]);
  seriesCache.set(s.key, safe);
  return safe;
}

/** The observed price series for one frame. Empty means nothing was observed, not zero. */
export function useObserved(sibling: Sibling | null): { points: Obs[]; loading: boolean } {
  const key = sibling?.key ?? '';
  const [state, setState] = useState<{ key: string; points: Obs[]; loading: boolean }>({
    key,
    points: [],
    loading: Boolean(sibling),
  });
  useEffect(() => {
    if (!sibling) return;
    let live = true;
    setState((s) => (s.key === key ? s : { key, points: [], loading: true }));
    loadSeries(sibling).then((points) => live && setState({ key, points, loading: false }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a frame's key identifies its series
  }, [key]);
  return state.key === key ? state : { points: [], loading: Boolean(sibling) };
}

export interface Reading extends Omit<Quote, 'kind'> {
  kind: 'Market estimate' | 'Sold average';
}

/** The headline figure for a frame and exactly what it is. */
export function readingFor(
  sibling: Sibling,
  points: Obs[],
  gradedFetchedAt: string | null,
  now: Date
): Reading {
  if (sibling.kind === 'grade' && sibling.graded) {
    const g = sibling.graded;
    return {
      value: positive(g.price),
      kind: 'Sold average',
      source: 'PriceCharting completed sales',
      detail: sibling.label,
      asOf: gradedFetchedAt ? gradedFetchedAt.slice(0, 10) : null,
      stale: Boolean(g.staleSold),
      note: `Average of the ${g.soldListings} most recent completed sales for this holder. Asking prices are kept out of it.`,
    };
  }
  const finish = sibling.label.replace(/, raw$/, '');
  return resolveQuote({
    history: points,
    finishMarket: sibling.price,
    catalogPrice: positive((sibling.card as { marketPrice?: number }).marketPrice),
    finishLabel: sibling.kind === 'finish' ? finish : finishLabel(sibling.finishKey ?? 'normal'),
    isOnePiece: sibling.isOnePiece,
    now,
  });
}

/* ───────────────────────── Set marks ───────────────────────── */

let setsOnce: Promise<PokemonSet[]> | null = null;

/** Pokémon set records (logo, symbol, era), fetched once. One Piece sets carry no marks. */
export function usePokemonSets(enabled: boolean): Map<string, PokemonSet> {
  const [sets, setSets] = useState<Map<string, PokemonSet>>(() => new Map());
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setsOnce ??= pokemonApi.getSets();
    setsOnce.then((list) => live && setSets(new Map(list.map((s) => [s.id.toLowerCase(), s]))));
    return () => {
      live = false;
    };
  }, [enabled]);
  return sets;
}
