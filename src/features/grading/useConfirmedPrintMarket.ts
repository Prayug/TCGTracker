import { useEffect, useState } from 'react';
import { fetchGradedPrices } from '../../services/gradedPricesApi';
import {
  OnePieceAmbiguousIdError,
  OnePiecePrintCandidate,
  onePieceApi,
} from '../../services/onepieceApi';
import { pokemonApi } from '../../services/pokemonApi';
import type { PokemonCard } from '../../types/pokemon';
import { AnyCard, getCardQuote } from '../../utils/cardPrice';
import { GradeMarket, marketFromPrices } from './gradingDecision';

export interface ConfirmedPrintMarket {
  card: AnyCard | null;
  /** Several One Piece printings share the id: nothing is priced until one is chosen. */
  printings: OnePiecePrintCandidate[] | null;
  market: GradeMarket | null;
  loading: boolean;
}

const EMPTY: ConfirmedPrintMarket = { card: null, printings: null, market: null, loading: false };

/**
 * The catalog record and raw and graded prices for a print the collector
 * confirmed (`cardId` null: nothing is looked up). A late answer for an
 * earlier print is dropped. An id shared by several One Piece printings
 * returns the printings to choose from, never one picked by price.
 */
export function useConfirmedPrintMarket(
  cardId: string | null,
  game: 'pokemon' | 'onepiece',
  cardName: string,
  /** The finish (price key) the collector picked; null reads the card's default finish. */
  finish: string | null = null
): ConfirmedPrintMarket {
  const [state, setState] = useState<ConfirmedPrintMarket>(EMPTY);

  useEffect(() => {
    if (!cardId) {
      setState(EMPTY);
      return undefined;
    }
    let cancelled = false;
    setState({ ...EMPTY, loading: true });
    void (async () => {
      let card: AnyCard | null = null;
      try {
        card = await (game === 'onepiece'
          ? onePieceApi.getCardById(cardId)
          : pokemonApi.getCardById(cardId));
      } catch (err) {
        if (cancelled) return;
        if (err instanceof OnePieceAmbiguousIdError && err.candidates.length > 0) {
          // Graded comps for a shared id would mix printings.
          setState({ ...EMPTY, printings: err.candidates });
          return;
        }
      }
      if (cancelled) return;
      // The record is usable (vault, card art) while graded comps load.
      setState({ ...EMPTY, card, loading: true });
      const pokemon = card && game === 'pokemon' ? (card as PokemonCard) : null;
      const graded = await fetchGradedPrices({
        cardId,
        cardName,
        setId: pokemon?.set?.id,
        setName: pokemon?.set?.name,
        cardNumber: pokemon?.number,
        language: pokemon?.language,
        matchName: pokemon?.matchName,
        variant: pokemon?.preferredVariant,
      }).catch(() => null);
      if (cancelled) return;
      const raw = card ? getCardQuote(card, game === 'pokemon' ? finish : null).value : null;
      setState({
        card,
        printings: null,
        market: marketFromPrices(raw != null && raw > 0 ? raw : null, graded?.prices),
        loading: false,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [cardId, game, cardName, finish]);

  return state;
}
