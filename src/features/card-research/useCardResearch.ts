import { useEffect, useMemo, useRef, useState } from 'react';
import type { PokemonCard } from '../../types/pokemon';
import type { OnePieceCard } from '../../types/onepiece';
import { pokemonApi } from '../../services/pokemonApi';
import { OnePieceAmbiguousIdError, onePieceApi } from '../../services/onepieceApi';
import { PriceHistoryApi } from '../../services/priceHistoryApi';
import { fetchCardPopulation, type PopulationLookupResponse } from '../../services/populationApi';
import {
  fetchAllGradedPriceHistory,
  fetchGradedPrices,
  fetchGradedSpreads,
  type AllGradedPriceHistoryResult,
  type GradedPriceEntry,
  type GradedPriceResult,
  type GradedSpreadSummary,
} from '../../services/gradedPricesApi';
import { fetchBuyThesis } from '../../services/buyThesisApi';
import type { BuyThesisAnalysis } from '../buy-thesis/types';
import { orderedFinishKeys, sameFinish } from '../../utils/cardPrice';
import {
  fetchCardQuote,
  isAmbiguousQuote,
  type AmbiguousCardQuote,
  type ServerCardQuote,
} from './quote';

export type AnyCard = PokemonCard | OnePieceCard;

export function isOnePieceCardLike(card: AnyCard | null | undefined, id?: string): boolean {
  if (card && ('cardColor' in card || 'cardCost' in card || 'attribute' in card)) return true;
  if (card && ('tcgplayer' in card || 'types' in card || 'hp' in card)) return false;
  // One Piece ids look like OP01-001, ST10-005, EB01-012, P-001.
  return Boolean(id && /^(OP|ST|EB|PRB|P)\d*-\d+/i.test(id));
}

export interface FinishOption {
  key: string;
  label: string;
  market: number | null;
  low: number | null;
  mid: number | null;
  high: number | null;
}

export function finishLabel(key: string): string {
  return key
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/^1st/, '1st')
    .replace(/^./, (c) => c.toUpperCase());
}

/** Finishes TCGplayer actually quotes for this card, with their listing fields. */
export function finishOptions(card: AnyCard | null, isOP: boolean): FinishOption[] {
  if (!card || isOP)
    return [{ key: 'normal', label: 'Normal', market: null, low: null, mid: null, high: null }];
  const pokemon = card as PokemonCard;
  const prices = pokemon.tcgplayer?.prices ?? {};
  // Fixed, price-independent order shared with the quote endpoints.
  const ordered = orderedFinishKeys(pokemon);
  const pref = pokemon.preferredVariant;
  if (pref && !ordered.some((key) => sameFinish(key, pref))) ordered.push(pref);
  // One option per print: `holofoil` and `unlimitedHolofoil` name the same
  // print, so keep one, preferring the key that names its edition.
  const keys: string[] = [];
  for (const key of ordered) {
    const at = keys.findIndex((kept) => sameFinish(kept, key));
    if (at < 0) keys.push(key);
    else if (NAMES_EDITION.test(key) && !NAMES_EDITION.test(keys[at])) keys[at] = key;
  }
  if (keys.length === 0) keys.push('normal');
  return keys.map((key) => {
    const p =
      (prices as Record<string, { market?: number; low?: number; mid?: number; high?: number }>)[
        key
      ] ?? {};
    const n = (v?: number) => (v != null && v > 0 ? v : null);
    return {
      key,
      label: finishLabel(key),
      market: n(p.market),
      low: n(p.low),
      mid: n(p.mid),
      high: n(p.high),
    };
  });
}

const NAMES_EDITION = /^(unlimited|1st|first)/i;

/**
 * The finish shown before the collector picks one: the finish the URL names
 * (matched by print, not spelling), else the first in the fixed order the
 * quote resolver defaults to. The record's preferredVariant is not used: the
 * backend has set it from the dearest listing, and a price move must never
 * change which print a page opens on.
 */
export function initialFinish(options: FinishOption[], requested?: string | null): string {
  const named = requested ? options.find((o) => sameFinish(o.key, requested)) : undefined;
  return named?.key ?? options[0]?.key ?? 'normal';
}

/** Identity of everything finish-specific on the page. */
export function researchKey(id: string, finish: string): string {
  return `${id}\u0001${finish}`;
}

const GRADER_ORDER = ['psa', 'cgc', 'bgs', 'sgc', 'tag', 'ace'];
const GRADE_ORDER = [
  '10 black',
  '10 pristine',
  '10',
  '9.5',
  '9',
  '8.5',
  '8',
  '7',
  '6',
  '5',
  '4',
  '3',
  '2',
  '1',
];

export function sortGraded(a: GradedPriceEntry, b: GradedPriceEntry): number {
  const ga = GRADER_ORDER.indexOf(a.grader);
  const gb = GRADER_ORDER.indexOf(b.grader);
  if (ga !== gb) return (ga === -1 ? 99 : ga) - (gb === -1 ? 99 : gb);
  const oa = GRADE_ORDER.indexOf(a.grade.toLowerCase());
  const ob = GRADE_ORDER.indexOf(b.grade.toLowerCase());
  return (oa === -1 ? 99 : oa) - (ob === -1 ? 99 : ob);
}

export function graderLabel(grader: string): string {
  const map: Record<string, string> = {
    psa: 'PSA',
    cgc: 'CGC',
    bgs: 'BGS',
    sgc: 'SGC',
    tag: 'TAG',
    ace: 'ACE',
    beckett: 'BGS',
  };
  return map[grader] ?? grader.toUpperCase();
}

export function gradeLabel(entry: { grader: string; grade: string }): string {
  const g = entry.grade
    .split(/\s+/)
    .map((p) => (/^\d/.test(p) ? p : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()))
    .join(' ');
  return `${graderLabel(entry.grader)} ${g}`;
}

interface ResearchState {
  card: AnyCard | null;
  cardLoading: boolean;
  cardMissing: boolean;
  /** Chart points; a restated point carries the day its figure was really read. */
  history: Array<{ date: string; price: number; carriedForward?: boolean; observedDay?: string }>;
  historyLoading: boolean;
  graded: GradedPriceResult | null;
  spreads: GradedSpreadSummary | null;
  gradedLoading: boolean;
  gradedHistory: AllGradedPriceHistoryResult | null;
  population: PopulationLookupResponse | null;
  populationLoading: boolean;
  thesis: BuyThesisAnalysis | null;
  thesisLoading: boolean;
  thesisError: string | null;
  /** /api/quotes answer for the card and finish named by `quoteKey`. */
  serverQuote: ServerCardQuote | null;
  /** The id is shared by several printings; nothing is chosen by price. */
  quoteAmbiguous: boolean;
  /** Printings that share the image id when the quote was ambiguous (One Piece parallels). */
  quoteCandidates: AmbiguousCardQuote['candidates'];
  /** Printings that share the id itself (a bare One Piece number); `identityFor` names the id. */
  identityCandidates: AmbiguousCardQuote['candidates'];
  identityFor: string | null;
  /**
   * Which identity each slice was loaded for. A slice whose key is not the
   * current card (and finish) is never returned, so an old chart, guide or
   * analysis cannot appear under a new identity even for one render.
   */
  historyKey: string | null;
  gradedKey: string | null;
  gradedHistoryKey: string | null;
  populationKey: string | null;
  thesisKey: string | null;
  quoteKey: string | null;
}

/**
 * Loads everything the research page shows for one card + finish.
 * Each source is independent: one failing never blanks the others, and
 * nothing is synthesised when a source is empty.
 */
export function useCardResearch(
  id: string,
  stub: AnyCard | undefined,
  /** Finish named by the URL (`?finish=`); used until the collector picks one. */
  requestedFinish?: string | null
) {
  const isOP = isOnePieceCardLike(stub, id);
  const [state, setState] = useState<ResearchState>(() => ({
    card: stub && stub.id === id ? stub : null,
    cardLoading: true,
    cardMissing: false,
    history: [],
    historyLoading: true,
    graded: null,
    spreads: null,
    gradedLoading: true,
    gradedHistory: null,
    population: null,
    populationLoading: true,
    thesis: null,
    thesisLoading: !isOP,
    thesisError: null,
    serverQuote: null,
    quoteAmbiguous: false,
    quoteCandidates: [],
    identityCandidates: [],
    identityFor: null,
    historyKey: null,
    gradedKey: null,
    gradedHistoryKey: null,
    populationKey: null,
    thesisKey: null,
    quoteKey: null,
  }));
  const patch = (p: Partial<ResearchState>) => setState((s) => ({ ...s, ...p }));

  // Card identity (enrich the stub)
  useEffect(() => {
    let cancelled = false;
    setState((s) => ({
      ...s,
      card: stub && stub.id === id ? stub : s.card?.id === id ? s.card : null,
      cardLoading: true,
      cardMissing: false,
    }));
    const load = isOP ? onePieceApi.getCardById(id) : pokemonApi.getCardById(id);
    load
      .then((fetched) => {
        if (cancelled) return;
        if (fetched) patch({ card: fetched as AnyCard, cardLoading: false });
        else setState((s) => ({ ...s, cardLoading: false, cardMissing: !s.card }));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // A bare One Piece number shared by several printings: the collector
        // picks one; it is never chosen by price, and it is not "not found".
        if (err instanceof OnePieceAmbiguousIdError) {
          patch({ cardLoading: false, identityCandidates: err.candidates, identityFor: id });
          return;
        }
        setState((s) => ({ ...s, cardLoading: false, cardMissing: !s.card }));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stub only seeds the first paint
  }, [id, isOP]);

  // The card for THIS id only. While the new card loads, the previous card's
  // record is not used for anything.
  const card: AnyCard | null =
    state.card && state.card.id === id ? state.card : stub && stub.id === id ? stub : null;
  const finishes = useMemo(() => finishOptions(card, isOP), [card, isOP]);
  // A finish choice belongs to the card it was made on.
  const [choice, setChoice] = useState<{ id: string; finish: string }>({ id, finish: '' });
  const finish = choice.id === id ? choice.finish : '';
  const setFinish = (next: string) => setChoice({ id, finish: next });
  const finishKnown = finishes.some((f) => f.key === finish);
  const activeFinish = finishKnown
    ? finish
    : card && !isOP
      ? initialFinish(finishes, requestedFinish)
      : 'normal';
  const key = researchKey(id, activeFinish);
  const cardId = card?.id ?? null;

  // Price history for the selected finish
  const historyReq = useRef(0);
  useEffect(() => {
    const req = ++historyReq.current;
    if (!card) return;
    patch({ historyLoading: true });
    const load = isOP
      ? onePieceApi.getPriceHistory(card.id, card.marketPrice)
      : PriceHistoryApi.getPokemonCardPriceHistory({
          id: card.id,
          name: card.name,
          set: card.set as PokemonCard['set'],
          number: card.number,
          rarity: card.rarity,
          productId: (card as PokemonCard).tcgplayer?.productId,
          variant: activeFinish,
        });
    load
      .then((h) => {
        if (req === historyReq.current)
          patch({ history: Array.isArray(h) ? h : [], historyLoading: false, historyKey: key });
      })
      .catch(() => {
        if (req === historyReq.current)
          patch({ history: [], historyLoading: false, historyKey: key });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, activeFinish, isOP]);

  // Resolved quote and receipt for this card and finish (the headline).
  useEffect(() => {
    if (!cardId) return;
    const ac = new AbortController();
    fetchCardQuote(cardId, {
      game: isOP ? 'onepiece' : 'pokemon',
      finish: isOP ? null : activeFinish,
      purpose: 'market_mark',
      signal: ac.signal,
    })
      .then((result) => {
        if (ac.signal.aborted) return;
        const ambiguous = isAmbiguousQuote(result);
        patch({
          serverQuote: result && !isAmbiguousQuote(result) ? result : null,
          quoteAmbiguous: ambiguous,
          quoteCandidates: result && isAmbiguousQuote(result) ? result.candidates : [],
          quoteKey: key,
        });
      })
      .catch(() => {
        // The page falls back to the finish's own series; nothing is invented.
        if (!ac.signal.aborted)
          patch({ serverQuote: null, quoteAmbiguous: false, quoteCandidates: [], quoteKey: key });
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, activeFinish, isOP]);

  // Graded prices, spreads, graded history, population
  useEffect(() => {
    if (!card) return;
    let cancelled = false;
    const pokemon = card as PokemonCard;
    const op = card as OnePieceCard;
    const common = {
      cardId: card.id,
      cardName: card.name,
      setId: card.set?.id,
      setName: card.set?.name,
      cardNumber: card.number,
      language: isOP ? undefined : pokemon.language,
      matchName: isOP ? undefined : pokemon.matchName,
      variant: isOP ? 'normal' : activeFinish,
      game: (isOP ? 'onepiece' : 'pokemon') as 'onepiece' | 'pokemon',
      cardImageId: isOP ? op.cardImageId : undefined,
    };
    patch({ gradedLoading: true, populationLoading: true });
    Promise.all([fetchGradedPrices(common), fetchGradedSpreads(card.id, common.variant)])
      .then(([graded, spreads]) => {
        if (!cancelled) patch({ graded, spreads, gradedLoading: false, gradedKey: key });
      })
      .catch(
        () =>
          !cancelled && patch({ graded: null, spreads: null, gradedLoading: false, gradedKey: key })
      );
    fetchAllGradedPriceHistory({ cardId: card.id, days: 2000, variant: common.variant })
      .then(
        (gradedHistory) =>
          !cancelled &&
          patch({
            gradedHistory: gradedHistory ?? { cardId: card.id, series: [] },
            gradedHistoryKey: key,
          })
      )
      .catch(() => !cancelled && patch({ gradedHistory: null, gradedHistoryKey: key }));
    fetchCardPopulation(common)
      .then(
        (population) =>
          !cancelled && patch({ population, populationLoading: false, populationKey: key })
      )
      .catch(
        () =>
          !cancelled && patch({ population: null, populationLoading: false, populationKey: key })
      );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, activeFinish, isOP]);

  // Buy thesis (Pokémon only), for the finish the page shows.
  useEffect(() => {
    if (isOP || !cardId) return;
    const ac = new AbortController();
    patch({ thesisLoading: true, thesisError: null });
    fetchBuyThesis(cardId, { finish: activeFinish, signal: ac.signal })
      .then(
        (thesis) => !ac.signal.aborted && patch({ thesis, thesisLoading: false, thesisKey: key })
      )
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        const status = (err as { response?: { status?: number } })?.response?.status;
        patch({
          thesis: null,
          thesisKey: key,
          thesisLoading: false,
          thesisError:
            status === 404
              ? 'Not enough market history for an analysis yet.'
              : 'The analysis service did not respond.',
        });
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, activeFinish, isOP]);

  // Identity masks: a slice is shown only for the card and finish it was loaded for.
  const historyCurrent = state.historyKey === key;
  const gradedCurrent = state.gradedKey === key;
  const thesisCurrent = !isOP && state.thesisKey === key;
  const history = useMemo(
    () => (historyCurrent ? state.history : []),
    [historyCurrent, state.history]
  );
  const graded = gradedCurrent ? state.graded : null;
  const spreads = gradedCurrent ? state.spreads : null;
  const gradedHistory = state.gradedHistoryKey === key ? state.gradedHistory : null;
  const populationCurrent = state.populationKey === key;
  const serverQuote = state.quoteKey === key ? state.serverQuote : null;

  const gradedRows = useMemo(
    () =>
      (graded?.prices ?? [])
        .filter((p) => p.grader !== 'ungraded' && p.grader !== 'generic')
        .sort(sortGraded),
    [graded]
  );
  const ungradedGuide = useMemo(
    () => (graded?.prices ?? []).find((p) => p.grader === 'ungraded' && (p.price ?? 0) > 0) ?? null,
    [graded]
  );

  const missing = state.cardMissing && !card;

  return {
    card,
    cardLoading: state.cardLoading,
    cardMissing: missing,
    history,
    historyLoading: card ? !historyCurrent : !missing,
    graded,
    spreads,
    gradedLoading: card ? !gradedCurrent : !missing,
    gradedHistory,
    population: populationCurrent ? state.population : null,
    populationLoading: card ? !populationCurrent : !missing,
    thesis: thesisCurrent ? state.thesis : null,
    thesisLoading: isOP ? false : card ? !thesisCurrent : !missing,
    thesisError: thesisCurrent ? state.thesisError : null,
    serverQuote,
    quoteLoading: Boolean(card) && state.quoteKey !== key,
    quoteAmbiguous: state.quoteKey === key && state.quoteAmbiguous,
    quoteCandidates: state.quoteKey === key ? state.quoteCandidates : [],
    /** Printings the id itself names when it is shared (no card is chosen for it). */
    cardCandidates: !card && state.identityFor === id ? state.identityCandidates : [],
    /** `${id}|${finish}` identity the returned slices belong to. */
    researchKey: key,
    isOP,
    finishes,
    finish: activeFinish,
    setFinish,
    gradedRows,
    ungradedGuide,
  };
}
