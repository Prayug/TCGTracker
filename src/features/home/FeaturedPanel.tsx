import { useEffect, useMemo, useRef, useState } from 'react';
import { FeaturedPrint, type FeaturedPrintItem } from '../../components/exchange/FeaturedPrint';
import { PriceReceipt } from '../../components/exchange/PriceReceipt';
import { cardPath } from '../../components/exchange/paths';
import type { Obs } from '../../components/exchange/rangeMath';
import type { GameType } from '../../contexts/GameContext';
import {
  fetchCardQuote,
  isAmbiguousQuote,
  type ServerCardQuote,
} from '../../features/card-research/quote';
import { onePieceApi } from '../../services/onepieceApi';
import { PriceHistoryApi } from '../../services/priceHistoryApi';
import type { PokemonCard } from '../../types/pokemon';
import { formatMarketDay } from '../../utils/topMovers';
import { forKey, quoteIsForFinish, type Keyed } from './homeModel';

/** What the panel features and why: everything it needs to say where the print came from. */
export interface FeatureSource {
  card: PokemonCard;
  /** Finish the print is priced in, as a variant key ("holofoil", "reverseHolofoil"). */
  finishKey: string | null;
  finishLabel: string;
  /** Price from the list that put the print here (dollars), shown until the quote answers. */
  listPrice: number | null;
  /** What `listPrice` measures, with its day: "Raw Near Mint market price · Dec 18". */
  listBasis: string;
  /** Where `listPrice` came from, for the receipt when no quote answers. */
  listSource: string;
  /** A measured move from the ranking, when the print came from one. */
  move?: { amount: number; pct: number; baselineDate: string | null } | null;
  reason: string;
  /** The print is one of the collector's holdings: Hide my values hides its figures. */
  personal: boolean;
}

/** Quote and observed history for one print, masked to it: a late answer for another print is ignored. */
function useFeatureData(game: GameType, source: FeatureSource) {
  const { card, finishKey } = source;
  const key = `${game}:${card.id}:${finishKey ?? ''}`;
  // The key names the print; the ref carries the card record for the history lookup.
  const cardRef = useRef(card);
  cardRef.current = card;
  const [quote, setQuote] = useState<Keyed<ServerCardQuote | null> | null>(null);
  const [series, setSeries] = useState<Keyed<Obs[]> | null>(null);

  useEffect(() => {
    const card = cardRef.current;
    const controller = new AbortController();
    let alive = true;
    fetchCardQuote(card.id, {
      game,
      finish: game === 'pokemon' ? finishKey : null,
      signal: controller.signal,
    })
      .then((q) => {
        if (!alive) return;
        // Only a quote for this exact print (edition and finish) may stand as its headline.
        const usable =
          q &&
          !isAmbiguousQuote(q) &&
          (game !== 'pokemon' || quoteIsForFinish(q.quote.identity, finishKey))
            ? q
            : null;
        setQuote({ key, value: usable });
      })
      .catch(() => alive && setQuote({ key, value: null }));

    const history =
      game === 'onepiece'
        ? onePieceApi.getPriceHistory(card.id)
        : PriceHistoryApi.getPokemonCardPriceHistory({
            id: card.id,
            name: card.name,
            set: card.set,
            number: card.number,
            rarity: card.rarity,
            productId: card.tcgplayer?.productId,
            variant: finishKey ?? undefined,
          });
    history
      .then((points) => {
        if (!alive) return;
        const clean = (Array.isArray(points) ? points : []).filter(
          (p) => Number.isFinite(p.price) && p.price > 0
        );
        setSeries({ key, value: clean });
      })
      .catch(() => alive && setSeries({ key, value: [] }));

    return () => {
      alive = false;
      controller.abort();
    };
  }, [key, game, finishKey]);

  return { quote: forKey(quote, key), series: forKey(series, key) };
}

/**
 * The featured exact print: art at size, the edition caption, the headline
 * from the shared quote with its receipt, the observed history and one line
 * saying why this print is here.
 */
export function FeaturedPanel({
  game,
  source,
  hideMoney,
}: {
  game: GameType;
  source: FeatureSource;
  hideMoney: boolean;
}) {
  const { quote, series } = useFeatureData(game, source);
  const { card } = source;
  const [now] = useState(() => Date.now());

  const item = useMemo<FeaturedPrintItem>(() => {
    const amount = quote?.quote.amount;
    const quoted = amount ? amount.minor / 10 ** amount.scale : null;
    const price = quoted ?? source.listPrice;
    const receiptBasis = quote
      ? [
          `${quote.receipt.source?.marketplaceLabel ?? ''} ${quote.receipt.source?.kindLabel.toLowerCase() ?? ''}`.trim(),
          quote.receipt.line.condition,
          quote.receipt.line.date ?? 'no date',
        ]
          .filter(Boolean)
          .join(' · ')
      : source.listBasis;
    const first = series && series.length > 1 ? series[0] : null;
    const last = series && series.length > 1 ? series[series.length - 1] : null;
    const change = source.move
      ? {
          amount: source.move.amount,
          pct: source.move.pct,
          since: formatMarketDay(source.move.baselineDate, now),
        }
      : first && last && first.date !== last.date && first.price > 0
        ? {
            amount: Math.round((last.price - first.price) * 100) / 100,
            pct: ((last.price - first.price) / first.price) * 100,
            since: formatMarketDay(first.date, now),
          }
        : null;
    return {
      frame: {
        key: `${card.id}:${source.finishKey ?? ''}`,
        kind: 'print',
        art: card,
        label: source.finishLabel,
        price,
        band: { id: card.set?.id ?? '', name: card.set?.name ?? '' },
        title: `${card.name}, ${card.set?.name ?? ''} No. ${card.number ?? ''}`,
      },
      name: card.name,
      caption: [
        card.set?.name,
        card.number ? `No. ${card.number}` : null,
        source.finishLabel,
        game === 'onepiece' ? 'One Piece' : null,
      ].filter((p): p is string => Boolean(p)),
      basis: receiptBasis,
      series,
      change,
    };
  }, [card, game, now, quote, series, source]);

  const asOf = source.listBasis;
  return (
    <FeaturedPrint
      items={[item]}
      selectedKey={item.frame.key}
      onSelect={() => undefined}
      label={`${card.name} prints`}
      action={{ label: 'Open research', to: cardPath(card.id) }}
      reason={source.reason}
      hideMoney={hideMoney}
    >
      {quote === undefined ? (
        <div className="skeleton h-9 w-full max-w-[34rem] rounded" aria-hidden />
      ) : (
        <PriceReceipt
          className="max-w-[34rem]"
          receipt={quote?.receipt ?? null}
          fallback={{
            line: asOf,
            rows: [
              ['Source', source.listSource],
              ['Measures', asOf],
              ['Why this number', 'No quote record answered for this exact print yet.'],
            ],
          }}
        />
      )}
    </FeaturedPrint>
  );
}
