import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, Search } from 'lucide-react';
import { ShelfList, type ShelfItem } from '../../components/exchange/ShelfList';
import { MoverNotice } from '../../components/movers/MoverNotice';
import { openCommandPalette } from '../../components/common/CommandPalette';
import { useGame, type GameType } from '../../contexts/GameContext';
import { usePrivacy } from '../../features/settings/privacy';
import { useMarketMovers } from '../../hooks/useMarketMovers';
import { useVault } from '../../hooks/useVault';
import type { TopMoverEntry } from '../../services/moversApi';
import type { VaultCard } from '../../types/pokemon';
import { getCardQuote } from '../../utils/cardPrice';
import {
  describeMovers,
  formatMarketDay,
  formatVariantLabel,
  moverKey,
  moverToCard,
  toVariantKey,
} from '../../utils/topMovers';
import { FeaturedPanel, type FeatureSource } from './FeaturedPanel';
import { chooseFeature, FEATURE_FLOOR, printKey, rankingFor } from './homeModel';
import { MarketSpread, SPREAD_FLOOR } from './MarketSpread';
import { SinceLastVisit } from './SinceLastVisit';
import { holdingPrint, useTargetWatches, useTodayPrices, type TodayPrices } from './useTodayPrices';

const TRY: Record<GameType, string[]> = {
  pokemon: ['Umbreon 215', 'Charizard 4/102', 'Pikachu Illustrator'],
  onepiece: ['OP05-119', 'Luffy OP05', 'Shanks'],
};
const SHELF = 5;
const pickKey = (game: GameType) => `tcg.home.pick.v1:${game}`;

/** The print the visitor chose on this tab, per game; survives a refresh, not a new session. */
function usePick(game: GameType) {
  const read = () => {
    try {
      return window.sessionStorage.getItem(pickKey(game));
    } catch {
      return null;
    }
  };
  const [state, setState] = useState(() => ({ game, pick: read() }));
  const pick = state.game === game ? state.pick : read();
  const set = (next: string) => {
    setState({ game, pick: next });
    try {
      window.sessionStorage.setItem(pickKey(game), next);
    } catch {
      /* storage unavailable: the choice holds while the page is open */
    }
  };
  return [pick, set] as const;
}

/**
 * A holding's price per copy in dollars: today's quote once it is in, the
 * price saved on the card record until then (or when quotes fail). Unknown is null.
 */
function unitPrice(h: VaultCard, today: TodayPrices): number | null {
  if (today.status === 'ready') {
    const cents = today.cents.get(printKey(holdingPrint(h)));
    return cents != null ? cents / 100 : null;
  }
  return getCardQuote(h.card)?.value ?? null;
}

const finishName = (subTypeName: string | null | undefined) => {
  const finish = formatVariantLabel(subTypeName);
  return finish && finish !== 'Normal' ? finish : null;
};

function moveSource(
  e: TopMoverEntry,
  basisLabel: string,
  now: number,
  reason: string
): FeatureSource {
  const card = moverToCard(e);
  const change = Math.round(e.currentPrice * 100) - Math.round(e.previousPrice * 100);
  return {
    card,
    finishKey: e.subTypeName ? toVariantKey(e.subTypeName) : null,
    finishLabel: finishName(e.subTypeName) ?? 'Raw',
    listPrice: e.currentPrice,
    listBasis: `${basisLabel} · ${formatMarketDay(e.asOfDate ?? null, now)}`,
    listSource: 'The daily movers ranking',
    move: {
      amount: change / 100,
      pct: (change / Math.round(e.previousPrice * 100)) * 100,
      baselineDate: e.baselineDate ?? null,
    },
    reason,
    personal: false,
  };
}

function holdingSource(
  h: VaultCard,
  today: TodayPrices,
  reason: string,
  now: number
): FeatureSource {
  const quote = getCardQuote(h.card);
  const finish = holdingPrint(h).finish ?? quote?.finish ?? null;
  const basis = quote?.basis;
  const live = today.status === 'ready';
  return {
    card: h.card,
    finishKey: finish,
    finishLabel: finish ? formatVariantLabel(finish) || 'Raw' : 'Raw',
    listPrice: unitPrice(h, today),
    listBasis: live
      ? 'Today’s quoted price for this print'
      : basis
        ? [
            'Market price',
            basis.condition === 'near_mint' ? 'Near Mint' : 'mixed conditions',
            basis.day ? formatMarketDay(basis.day, now) : 'undated',
          ].join(' · ')
        : 'No market price on the card record',
    listSource: live ? 'The batch quote for your holdings' : 'The price saved on the card record',
    move: null,
    reason,
    personal: true,
  };
}

/**
 * Home: one question with search and Scan, a featured exact print with its
 * receipt and history, what changed for a collector since the last visit,
 * and the market beneath. Every section loads on its own.
 */
export function HomePage() {
  const { game, isOnePiece } = useGame();
  const { cards } = useVault();
  const { hideMoney } = usePrivacy();
  const [pick, setPick] = usePick(game);
  const movers = useMarketMovers({
    game,
    basis: 'raw',
    days: 7,
    limit: 50,
    minPrice: SPREAD_FLOOR,
  });
  const gameLabel = isOnePiece ? 'One Piece' : 'Pokémon';
  const now = Date.now();
  const data = movers.result?.data ?? null;
  const basisLabel =
    data?.basis?.label ?? (isOnePiece ? 'Raw market price' : 'Raw Near Mint market price');
  const ranking = useMemo(() => rankingFor(game, movers.result), [game, movers.result]);
  const gainers = useMemo(
    () => (data && ranking.length ? (data.gainers ?? []) : []),
    [data, ranking]
  );
  const losers = useMemo(
    () => (data && ranking.length ? (data.losers ?? []) : []),
    [data, ranking]
  );
  const view = describeMovers(movers, { gameLabel, shownCount: ranking.length, now });

  const holdings = useMemo(
    () => cards.filter((c) => (c.game ?? 'pokemon') === game),
    [cards, game]
  );
  const watches = useTargetWatches(game);
  const prints = useMemo(
    () => (holdings.length ? [...holdings.map(holdingPrint), ...watches] : []),
    [holdings, watches]
  );
  const today = useTodayPrices(game, prints);
  const shelf = useMemo(() => {
    const value = (h: VaultCard) => {
      const unit = unitPrice(h, today);
      return unit == null ? -1 : unit * h.quantity;
    };
    return [...holdings]
      .sort((a, b) => value(b) - value(a) || (a.id < b.id ? -1 : 1))
      .slice(0, SHELF);
  }, [holdings, today]);
  const moving = useMemo(() => {
    const seen = new Set<string>();
    const moved = (e: TopMoverEntry) =>
      Math.abs(Math.round(e.currentPrice * 100) - Math.round(e.previousPrice * 100));
    return [...ranking]
      .filter((e) => {
        const k = moverKey(e);
        if (seen.has(k) || !e.cardId || !e.cardNumber || !(e.currentPrice >= FEATURE_FLOOR))
          return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => moved(b) - moved(a) || (moverKey(a) < moverKey(b) ? -1 : 1))
      .slice(0, SHELF);
  }, [ranking]);

  const stale = view.kind === 'stale';
  const waiting = view.kind === 'slow' || view.kind === 'computing';
  // An old ranking is never presented as this week's market.
  const span = `${view.span ? `, ${view.span}` : ''}${
    stale ? `; prices as of ${formatMarketDay(view.asOfDate, now)}` : ''
  }`;
  const choice = chooseFeature({
    pick,
    lotIds: holdings.map((h) => h.id),
    topLotId: shelf[0]?.id ?? null,
    ranking,
    rankingLoading: view.kind === 'loading',
  });
  const lotOf = (id: string) => holdings.find((h) => h.id === id) as VaultCard;
  let source: FeatureSource | null = null;
  if (choice?.kind === 'picked-lot') {
    source = holdingSource(lotOf(choice.lotId), today, 'You picked this from your shelf.', now);
  } else if (choice?.kind === 'picked-move') {
    source = moveSource(
      choice.entry,
      basisLabel,
      now,
      `You picked this from the week’s movers${span}.`
    );
  } else if (choice?.kind === 'featured') {
    source = moveSource(
      choice.move.entry,
      basisLabel,
      now,
      `Featured as the largest dollar move among ${gameLabel} singles over $${FEATURE_FLOOR}${span}.`
    );
  } else if (choice?.kind === 'top-holding') {
    source = holdingSource(
      lotOf(choice.lotId),
      today,
      waiting
        ? 'Your most valuable holding, while the market ranking is prepared.'
        : 'Your most valuable holding, while the market ranking is unavailable.',
      now
    );
  }

  const shelfItems: ShelfItem[] = shelf.length
    ? shelf.map((h) => {
        const unit = unitPrice(h, today);
        const finish = holdingPrint(h).finish;
        return {
          id: `lot:${h.id}`,
          art: h.card,
          name: h.card.name,
          meta: [
            h.card.set?.name,
            h.card.number ? `No. ${h.card.number}` : null,
            finish ? finishName(finish) : null,
            h.quantity > 1 ? `×${h.quantity}` : null,
          ]
            .filter(Boolean)
            .join(' · '),
          price: unit != null ? unit * h.quantity : null,
        };
      })
    : moving.map((e) => ({
        id: `move:${moverKey(e)}`,
        art: moverToCard(e),
        name: e.productName,
        meta: [
          e.setName ?? e.groupName,
          e.cardNumber ? `No. ${e.cardNumber}` : null,
          finishName(e.subTypeName),
        ]
          .filter(Boolean)
          .join(' · '),
        price: e.currentPrice,
      }));
  // Past the first few seconds a slow or still-building ranking is said in words,
  // not left as a skeleton. With nothing to feature, the market's notice and its
  // recovery actions sit in the featured slot (the first screen on a phone) and
  // are not repeated below.
  const featureNotice = !source && view.kind !== 'loading';
  const currentShelfId =
    choice?.kind === 'picked-lot'
      ? `lot:${choice.lotId}`
      : choice?.kind === 'picked-move'
        ? `move:${moverKey(choice.entry)}`
        : choice?.kind === 'featured' && !shelf.length
          ? `move:${moverKey(choice.move.entry)}`
          : null;

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 pb-16 pt-6 sm:px-6 lg:px-8 lg:pt-9">
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:grid-rows-[auto_1fr]">
        <section aria-labelledby="home-q" className="min-w-0 lg:col-start-1 lg:row-start-1">
          <h1
            id="home-q"
            className="max-w-[14ch] font-display text-[32px] font-medium leading-[1.05] tracking-[-0.015em] sm:text-[44px] lg:text-[50px]"
          >
            Which print is it, and what is it worth?
          </h1>
          <p className="mt-3 max-w-[44ch] text-[14.5px] text-ink-secondary">
            Look up a {gameLabel} card by name, number or set code, or scan the one in your hand.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={openCommandPalette}
              className="inline-flex h-11 items-center gap-2 rounded-md border border-border-control bg-surface-raised px-4 text-[14px] text-ink-primary hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
            >
              <Search className="h-4 w-4" aria-hidden /> Look up a card
            </button>
            <Link
              to="/scanner"
              className="inline-flex h-11 items-center gap-2 rounded-md bg-ink-primary px-4 text-[14px] font-medium text-surface-base hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
            >
              <Camera className="h-4 w-4" aria-hidden /> Scan a card
            </Link>
          </div>
          <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-meta text-ink-muted">
            <span>Try</span>
            {TRY[game].map((q) => (
              <Link
                key={q}
                to={`/browse?q=${encodeURIComponent(q)}`}
                className="inline-flex min-h-[44px] items-center text-ink-secondary hover:text-ink-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] sm:min-h-[32px]"
              >
                <span className="border-b border-rule">{q}</span>
              </Link>
            ))}
          </p>
        </section>

        {/* On a phone the featured print comes straight after the question; the shelf follows it. */}
        <section
          aria-label="Featured print"
          className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1"
        >
          {source ? (
            <FeaturedPanel game={game} source={source} hideMoney={hideMoney && source.personal} />
          ) : !featureNotice ? (
            <div
              className="grid gap-6 md:grid-cols-[minmax(200px,300px)_minmax(0,1fr)]"
              aria-hidden
            >
              <div className="skeleton aspect-[63/88] w-full max-w-[260px] rounded" />
              <div className="space-y-3">
                <div className="skeleton h-8 w-2/3 rounded" />
                <div className="skeleton h-10 w-1/3 rounded" />
                <div className="skeleton h-24 w-full rounded" />
              </div>
            </div>
          ) : (
            <div className="border-y border-rule-strong py-5">
              {waiting ? null : (
                <p className="mb-3 font-display text-[20px]">
                  No print to feature from today’s market.
                </p>
              )}
              <MoverNotice view={view} onRetry={movers.retry} />
            </div>
          )}
        </section>

        {shelfItems.length > 0 ? (
          <ShelfList
            className="min-w-0 self-start lg:col-start-1 lg:row-start-2"
            title={
              shelf.length
                ? 'On the shelf'
                : stale
                  ? `Moving in the week to ${formatMarketDay(view.asOfDate, now)}`
                  : 'Moving this week'
            }
            items={shelfItems}
            currentId={currentShelfId}
            onPick={setPick}
            // A holding's value is personal; the week's movers are public market prices.
            hideMoney={hideMoney && shelf.length > 0}
          />
        ) : null}
      </div>

      {holdings.length > 0 ? (
        <div className="mt-10">
          <SinceLastVisit game={game} holdings={holdings} watches={watches} prices={today} />
        </div>
      ) : null}

      <div className="mt-10 lg:mt-12">
        <MarketSpread
          gameLabel={gameLabel}
          isOnePiece={isOnePiece}
          view={view}
          basisLabel={basisLabel}
          gainers={gainers}
          losers={losers}
          loading={movers.loading}
          onRetry={movers.retry}
          noticeAbove={featureNotice}
        />
      </div>
    </div>
  );
}
