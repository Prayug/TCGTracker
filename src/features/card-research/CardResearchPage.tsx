import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Bell, ExternalLink, Heart, Plus, Scale } from 'lucide-react';
import type { PokemonCard } from '../../types/pokemon';
import type { OnePieceCard } from '../../types/onepiece';
import type { CardRouteState } from '../../contexts/CardModalContext';
import { useGame } from '../../contexts/GameContext';
import { useToast } from '../../components/common/Toast';
import { Artwork } from '../../components/exchange/Artwork';
import { EditionCaption } from '../../components/exchange/FeaturedPrint';
import { SpineBand } from '../../components/exchange/PrintStrip';
import { Basis, Delta, Price, Unavailable } from '../../components/exchange/Price';
import { SectionHeader } from '../../components/exchange/Section';
import { LoadingRows } from '../../components/exchange/States';
import { StepPriceChart } from '../../components/exchange/StepPriceChart';
import { PriceReceipt, ReceiptReconcile } from '../../components/exchange/PriceReceipt';
import { cardPath } from '../../components/exchange/paths';
import { SlabPriceHistory } from './SlabPriceHistory';
import { AddToVaultModal } from '../vault/components/AddToVaultModal';
import { vaultService } from '../../services/vaultService';
import { cardWishlistService } from '../../services/cardWishlistService';
import { CardAlertControl } from '../alerts/CardAlertControl';
import { formatCurrency } from '../../utils/cardDisplay';
import { PRICE_RANGES, type PriceRangeKey, slicePriceHistory } from '../../utils/chartDomain';
import { artOf } from '../print-family/frames';
import { useCardResearch, gradeLabel, graderLabel } from './useCardResearch';
import { compareFigures, resolveQuote, thesisFigure } from './quote';
import { GradingCalculator } from './GradingCalculator';
import { InvestmentResearch } from './InvestmentResearch';
import { ExtensionSlot } from './ExtensionSlot';
import type { ResearchExtensionProps } from './extensions';
import { AmbiguousPrint } from './AmbiguousPrint';
import { toVaultCard } from './vaultHandoff';
import { ResearchSheet } from './ResearchSheet';
import type { SheetPick } from './sheetPick';
import { SellerCheck } from './SellerCheck';
import { CollectionLots } from './CollectionLots';
import { latestPaidCents, lotsForPrint } from './collectionLots';
import { useVaultLots } from './useVaultLots';
import { SectionNav } from './SectionNav';
import { goToSection, pageNav } from './researchNav';
import { cn } from '@/lib/utils';

function ageLabel(days?: number | null): string {
  if (days == null) return '';
  if (days <= 1) return 'today';
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.round(days / 30)}mo ago`;
  return `${(days / 365).toFixed(1)}y ago`;
}

function SectionHeading({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children?: React.ReactNode;
}) {
  return <SectionHeader id={`${id}-h`} title={title} action={children} strong />;
}

export function CardResearchPage() {
  const { id: rawId = '' } = useParams();
  const id = decodeURIComponent(rawId);
  const location = useLocation();
  const navigate = useNavigate();
  const routeState = (location.state ?? {}) as CardRouteState;
  const { game } = useGame();
  const { showToast } = useToast();
  const [params, setParams] = useSearchParams();
  const r = useCardResearch(id, routeState.card, params.get('finish'));
  const card = r.card;
  const cardGame = r.isOP ? 'onepiece' : 'pokemon';

  const [range, setRange] = useState<PriceRangeKey>('6M');
  const [vaultOpen, setVaultOpen] = useState(false);
  const [ownedTick, setOwnedTick] = useState(0);
  const [wished, setWished] = useState(false);
  const [alertOpen, setAlertOpen] = useState(false);
  // The graded holder picked on the sheet, for this card only: another print starts unmarked.
  const [picked, setPicked] = useState<{ cardId: string; key: string } | null>(null);
  const holder = picked && picked.cardId === id ? picked.key : null;

  useEffect(() => {
    if (card) setWished(cardWishlistService.isWishlisted(card.id, cardGame));
  }, [card, cardGame]);

  useEffect(() => {
    if (card) document.title = `${card.name} · ${card.set?.name ?? ''} — TCGTracker`;
    return () => {
      document.title = 'TCGTracker — the collector’s exchange';
    };
  }, [card]);

  const owned = useMemo(
    () => (card ? vaultService.getVaultEntriesForCard(card.id, cardGame) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [card?.id, cardGame, ownedTick]
  );
  const ownedCopies = owned.reduce((s, e) => s + e.quantity, 0);
  const lots = useVaultLots(cardGame);

  const finish = r.finishes.find((f) => f.key === r.finish) ?? r.finishes[0];
  const quote = resolveQuote({
    history: r.history,
    finishMarket: finish?.market ?? null,
    catalogPrice: card?.marketPrice ?? null,
    finishLabel: finish?.label ?? 'Normal',
    isOnePiece: r.isOP,
    finishKey: r.finish,
    server: r.serverQuote,
  });
  // Restated (carried-forward) rows repeat an older reading; they are not observations, so the
  // chart and the range read only observed days and a run of missing days shows as a gap.
  // One object per print and price: the vault form resets whenever its card changes, so a fresh
  // object on every render would wipe a price typed while the quote or the vault re-renders.
  const vaultFinish = r.isOP ? null : r.finish;
  const vaultCard = useMemo(
    () => (card ? toVaultCard(card, vaultFinish, quote.value) : null),
    [card, vaultFinish, quote.value]
  );
  const ranged = useMemo(
    () => slicePriceHistory(r.history, range).filter((p) => p.price > 0 && !p.carriedForward),
    [r.history, range]
  );
  const first = ranged.find((p) => p.price > 0)?.price ?? null;
  const last = [...ranged].reverse().find((p) => p.price > 0)?.price ?? null;
  const changePct = first && last ? ((last - first) / first) * 100 : null;
  const lo = ranged.length ? Math.min(...ranged.map((p) => p.price).filter((v) => v > 0)) : null;
  const hi = ranged.length ? Math.max(...ranged.map((p) => p.price)) : null;
  // Restated (carried-forward) points are not observations; the seller check reads only real days.
  const observed90 = useMemo(
    () =>
      slicePriceHistory(r.history, '3M')
        .filter((p) => p.price > 0 && !p.carriedForward)
        .map((p) => ({ date: p.date, price: p.price })),
    [r.history]
  );

  const rawForGrading = quote.value;
  // Reconciled by what each number measures (finish, kind, condition, day),
  // never by how far apart they are.
  const thesisBasis = thesisFigure(r.thesis);
  const thesisComparison = thesisBasis ? compareFigures(quote.basis, thesisBasis) : null;
  const thesisDisagrees = Boolean(
    thesisComparison &&
      thesisComparison.comparable &&
      (thesisComparison.sameBasisDisagreement ||
        thesisComparison.differences.some((d) => d.code !== 'observed_day'))
  );

  // The URL names the finish, so a reload or a shared link opens the same print.
  const pickFinish = (key: string) => {
    r.setFinish(key);
    const next = new URLSearchParams(params);
    next.set('finish', key);
    setParams(next, { replace: true, preventScrollReset: true, state: location.state });
  };

  // Any in-app page before this one (search, a set, Home) is one step back, where scroll memory
  // puts the reader on the row they left; prints, finishes and anchors replace this entry, so it
  // stays one step. Only a page opened directly falls back to the catalog.
  const canStepBack =
    Boolean(routeState.from) || ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;
  const goBack = () => {
    if (canStepBack) navigate(-1);
    else navigate('/browse');
  };
  const backLabel = routeState.from?.pathname.startsWith('/vault')
    ? 'Vault'
    : routeState.from?.pathname === '/'
      ? 'Home'
      : routeState.from?.pathname.startsWith('/sets')
        ? 'Set'
        : canStepBack
          ? 'Back'
          : 'Catalog';

  const toggleWish = () => {
    if (!card) return;
    const on = cardWishlistService.toggle(card, cardGame);
    setWished(on);
    showToast(on ? 'Added to wishlist' : 'Removed from wishlist', on ? 'success' : 'info');
  };

  if (!card && r.cardLoading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8" aria-busy="true">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div className="skeleton aspect-[63/88] w-full max-w-[360px] rounded-lg" />
          <div className="space-y-4">
            <div className="skeleton h-9 w-2/3 rounded" />
            <div className="skeleton h-5 w-1/3 rounded" />
            <div className="skeleton h-12 w-1/2 rounded" />
          </div>
        </div>
      </div>
    );
  }

  if (!card && r.cardCandidates.length > 0) {
    return (
      <div className="mx-auto max-w-[720px] px-4 py-16 sm:px-6">
        <h1 className="mb-4 font-display text-[26px] leading-tight text-ink-primary">{id}</h1>
        <AmbiguousPrint candidates={r.cardCandidates} />
      </div>
    );
  }

  if (!card) {
    return (
      <div className="mx-auto max-w-[720px] px-4 py-16 sm:px-6">
        <Unavailable
          title="We couldn’t find this card"
          action={
            <Link to="/browse" className="btn-secondary">
              Search the catalog
            </Link>
          }
        >
          No catalog record matches “{id}”. The link may be from an older version, or the card may
          belong to the other game.
        </Unavailable>
      </div>
    );
  }

  const pokemon = card as PokemonCard;
  const op = card as OnePieceCard;
  const extContext: ResearchExtensionProps = {
    cardId: card.id,
    game: cardGame,
    finish: r.isOP ? null : r.finish,
    cardName: card.name,
    setId: card.set?.id ?? null,
  };
  const nav = pageNav(cardGame);
  const productId = r.isOP ? op.tcgplayerProductId : pokemon.tcgplayer?.productId;
  const tcgUrl =
    !r.isOP && pokemon.tcgplayer?.url
      ? pokemon.tcgplayer.url
      : productId
        ? `https://www.tcgplayer.com/product/${productId}`
        : null;
  const language = !r.isOP && pokemon.language === 'ja' ? 'Japanese' : 'English';
  const psaPop = r.population?.companies?.psa;
  const finishName = r.isOP ? null : (finish?.label ?? null);
  const printLabel = [card.name, finishName].filter(Boolean).join(', ');
  const released = !r.isOP && pokemon.set?.releaseDate ? pokemon.set.releaseDate : null;

  // The caption carries set, number, finish and language once; nothing below repeats them.
  const caption = [
    card.set?.name ?? '',
    card.number
      ? `No. ${card.number}${!r.isOP && pokemon.set?.total ? `/${pokemon.set.total}` : ''}`
      : '',
    finishName ?? '',
    card.rarity ?? '',
    language,
  ].filter(Boolean);

  // Only what the caption and spine band do not already say.
  const detailRows: Array<[string, React.ReactNode]> = [
    ...(!r.isOP && pokemon.artist
      ? ([['Illustrator', pokemon.artist]] as Array<[string, React.ReactNode]>)
      : []),
    ...(!r.isOP && pokemon.types?.length
      ? ([['Type', pokemon.types.join(', ')]] as Array<[string, React.ReactNode]>)
      : []),
    ...(r.isOP && op.cardColor
      ? ([['Colour', op.cardColor]] as Array<[string, React.ReactNode]>)
      : []),
    ...(r.isOP && op.cardType ? ([['Type', op.cardType]] as Array<[string, React.ReactNode]>) : []),
    ...(r.isOP && op.cardCost ? ([['Cost', op.cardCost]] as Array<[string, React.ReactNode]>) : []),
    ...(r.isOP && op.cardPower
      ? ([['Power', op.cardPower]] as Array<[string, React.ReactNode]>)
      : []),
    [
      'Catalog ID',
      <span key="id" className="font-mono text-[12.5px]">
        {card.id}
      </span>,
    ],
    ...(productId
      ? ([
          [
            'TCGplayer product',
            <span key="p" className="font-mono text-[12.5px]">
              {productId}
            </span>,
          ],
        ] as Array<[string, React.ReactNode]>)
      : []),
  ];

  // Every figure on file for this finish, each saying what kind of figure it is.
  const sources: Array<{
    label: string;
    kind: string;
    value: number | null;
    note?: string;
    warn?: boolean;
  }> = [];
  if (finish?.market)
    sources.push({
      label: `TCGplayer market · ${finish.label}`,
      kind: 'Market estimate',
      value: finish.market,
    });
  if (finish?.low)
    sources.push({
      label: 'Lowest listing',
      kind: 'Asking price',
      value: finish.low,
      note: 'An offer, not a sale',
    });
  if (r.ungradedGuide?.price)
    sources.push({
      label: 'PriceCharting ungraded',
      kind: 'Sold average',
      value: r.ungradedGuide.price,
      note: 'eBay sales in any condition, so usually below Near Mint',
    });
  if (r.thesis?.currentPrice)
    sources.push({
      label: 'Analysis reference',
      kind: 'Model input',
      value: r.thesis.currentPrice,
      note: thesisDisagrees
        ? (thesisComparison?.headline ?? 'Does not match this finish. See the recommendation.')
        : 'Used by the recommendation below',
      warn: thesisDisagrees,
    });

  const sellerBasis =
    quote.value != null && quote.value > 0
      ? { cents: Math.round(quote.value * 100), date: quote.asOf, stale: quote.stale }
      : null;
  const finishForLots = r.isOP ? null : r.finish;
  const lotLines = lotsForPrint(lots, card.id, finishForLots);
  const paidCents = latestPaidCents(lots, card.id, finishForLots);

  const sellerComps = [
    ...(finish?.low && finish.low > 0
      ? [
          {
            key: 'ask',
            label: 'Lowest ask',
            cents: Math.round(finish.low * 100),
            detail: `Lowest listing for ${printLabel}: an asking price, not a sale.`,
          },
        ]
      : []),
    ...(r.ungradedGuide?.price && r.ungradedGuide.price > 0
      ? [
          {
            key: 'sold',
            label: 'Sold, any condition',
            cents: Math.round(r.ungradedGuide.price * 100),
            detail: 'PriceCharting ungraded sold average: eBay sales in any condition.',
          },
        ]
      : []),
  ];

  // Raw against graded at the seller's price: one grader's priced grades, best first (PSA when
  // it has prices, since it is the only grader with a fee schedule on file).
  const pricedGraded = r.gradedRows.filter((g) => g.price != null && g.price > 0);
  const slabGrader = pricedGraded.some((g) => g.grader === 'psa')
    ? 'psa'
    : (pricedGraded[0]?.grader ?? 'psa');
  const sellerSlabs = pricedGraded
    .filter((g) => g.grader === slabGrader)
    .slice(0, 3)
    .map((g) => ({
      key: `${g.grader}:${g.grade}`,
      label: gradeLabel(g),
      cents: Math.round((g.price ?? 0) * 100),
    }));

  const onPick = (pick: SheetPick) => {
    if (pick.kind === 'finish') pickFinish(pick.finishKey);
    else if (pick.kind === 'print') {
      // Replace, so Back still returns to search in one step.
      navigate(cardPath(pick.cardId), { replace: true, state: location.state });
    } else {
      setPicked({ cardId: id, key: `${pick.grader}:${pick.grade}` });
      goToSection('sales');
    }
  };
  const toSeller = () => {
    goToSection('seller');
    document
      .getElementById('seller')
      ?.querySelector<HTMLInputElement>('input')
      ?.focus({ preventScroll: true });
  };

  const priceBlock = (large: boolean) =>
    r.quoteAmbiguous ? (
      <AmbiguousPrint candidates={r.quoteCandidates} />
    ) : r.quoteLoading && !quote.receipt ? (
      <div role="status" aria-busy="true" aria-label="Loading the price for this print">
        <div className={cn('skeleton rounded', large ? 'h-11 w-48' : 'h-8 w-36')} />
        <div className="skeleton mt-2 h-4 w-60 max-w-full rounded" />
      </div>
    ) : quote.value == null ? (
      <div>
        <p className={cn('font-display text-ink-secondary', large ? 'text-[28px]' : 'text-[20px]')}>
          No price on file
        </p>
        <p className="mt-1 max-w-[52ch] text-[13px] text-ink-muted">
          No source has reported this {finishName ? `${finishName.toLowerCase()} ` : ''}print yet.
          Unknown is not $0: it stays off every total and scale until a price is observed.
        </p>
      </div>
    ) : (
      <div className="flex flex-wrap items-end gap-x-5 gap-y-1">
        <Price value={quote.value} size={large ? 'xl' : 'lg'} unavailableLabel="No market price" />
        {changePct != null ? (
          <Delta
            pct={changePct}
            amount={last && first ? last - first : null}
            period={`over ${range}`}
            size={large ? 'md' : 'sm'}
          />
        ) : null}
      </div>
    );

  // On a phone the anchored bar carries the seller check and Add; the rest stay one tap away here.
  const actions = (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn-primary hidden md:inline-flex" onClick={toSeller}>
        Check a seller’s price
      </button>
      <button
        type="button"
        className="btn-secondary hidden md:inline-flex"
        onClick={() => setVaultOpen(true)}
      >
        <Plus className="h-4 w-4" /> {ownedCopies > 0 ? 'Add another copy' : 'Add to collection'}
      </button>
      <button
        type="button"
        className="btn-secondary h-11 md:h-9"
        aria-expanded={alertOpen}
        aria-controls="price-alert"
        onClick={() => setAlertOpen((open) => !open)}
      >
        <Bell className="h-4 w-4" aria-hidden /> Price alert
      </button>
      <button
        type="button"
        className="btn-secondary h-11 md:h-9"
        onClick={toggleWish}
        aria-pressed={wished}
      >
        <Heart className={cn('h-4 w-4', wished && 'fill-current text-loss')} aria-hidden />{' '}
        {wished ? 'On wishlist' : 'Wishlist'}
      </button>
      <Link to="/trade" className="btn-ghost h-11 md:h-9">
        <Scale className="h-4 w-4" aria-hidden /> Compare in trade
      </Link>
      {tcgUrl ? (
        <a
          href={tcgUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-ghost h-11 md:h-9"
        >
          <ExternalLink className="h-4 w-4" aria-hidden /> View listings
        </a>
      ) : null}
    </div>
  );

  return (
    <article className="mx-auto max-w-[1440px] pb-36 md:pb-16" aria-labelledby="card-title">
      <SpineBand
        code={card.set?.id ?? ''}
        name={card.set?.name ?? ''}
        released={released ? formatReleased(released) : null}
        game={r.isOP ? 'One Piece Card Game' : null}
      >
        <button
          type="button"
          onClick={goBack}
          className="inline-flex h-11 items-center gap-1.5 px-1 text-[13px] text-ink-secondary hover:text-ink-primary md:h-9"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> {backLabel}
        </button>
      </SpineBand>

      <div className="px-4 pt-5 sm:px-6 lg:grid lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)] lg:gap-12 lg:px-8 lg:pt-7">
        {/* Art and identity: first on a phone, held in view on desktop. */}
        <section
          aria-label="Collectible identity"
          className="lg:sticky lg:top-[calc(var(--header-h)+1.25rem)] lg:self-start"
        >
          <div className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] lg:block">
            <div className="lg:max-w-[min(21rem,calc((100vh-16rem)*0.716))]">
              <Artwork
                card={artOf(card)}
                printName={finishName ?? undefined}
                size="large"
                priority
              />
            </div>
            <div className="min-w-0 lg:mt-4">
              <EditionCaption as="h1" name={card.name} parts={caption} />
              <span id="card-title" className="sr-only">
                {printLabel}
              </span>
              <div className="mt-3 lg:hidden">{priceBlock(false)}</div>
              <div className="mt-3">
                <CollectionLots lines={lotLines} />
              </div>
            </div>
          </div>
          {game !== cardGame ? (
            <p className="mt-3 text-meta text-ink-muted">
              This is a {r.isOP ? 'One Piece' : 'Pokémon'} card. Your active game is{' '}
              {game === 'onepiece' ? 'One Piece' : 'Pokémon'}.
            </p>
          ) : null}
        </section>

        {/* The research column, in reading order. */}
        <section aria-label="Market and actions" className="mt-4 min-w-0 lg:mt-0">
          <div className="hidden lg:block">{priceBlock(true)}</div>
          {quote.receipt && !r.quoteAmbiguous ? (
            <PriceReceipt
              receipt={quote.receipt}
              finishLabel={finishName ?? undefined}
              className="mt-2"
            />
          ) : !r.quoteAmbiguous && !(r.quoteLoading && !quote.receipt) && quote.value != null ? (
            <Basis
              className="mt-2"
              kind={quote.kind}
              source={quote.source}
              detail={quote.detail}
              asOf={quote.asOf}
              stale={quote.stale}
            />
          ) : null}
          {thesisComparison && thesisDisagrees && r.thesis?.currentPrice ? (
            <ReceiptReconcile
              className="mt-3"
              comparison={{
                a: { label: 'This price', amount: formatCurrency(quote.value ?? 0) },
                b: {
                  label: 'Analysis reference',
                  amount: formatCurrency(r.thesis.currentPrice),
                },
                result: thesisComparison,
              }}
            />
          ) : null}
          {!r.isOP && r.finishes.length > 1 ? (
            <div className="mt-4">
              <p id="finish-label" className="mb-1.5 text-[12.5px] font-medium text-ink-secondary">
                Finish
              </p>
              <div role="radiogroup" aria-labelledby="finish-label" className="segmented flex-wrap">
                {r.finishes.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    role="radio"
                    aria-checked={f.key === r.finish}
                    onClick={() => pickFinish(f.key)}
                    className="min-h-11 md:min-h-0"
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="mt-5">
            {actions}
            {alertOpen ? (
              <div id="price-alert" className="mt-3 max-w-[34rem] border-t border-rule pt-3">
                {/* The alert is for exactly the print on screen: this card, game and finish. */}
                <CardAlertControl
                  card={{
                    id: card.id,
                    name: card.name,
                    game: cardGame,
                    finish: r.isOP ? null : r.finish,
                  }}
                  referenceCents={quote.value != null ? Math.round(quote.value * 100) : null}
                />
              </div>
            ) : null}
          </div>

          <SectionNav
            links={nav}
            className="sticky top-[96px] z-20 -mx-4 mt-6 lg:top-[var(--header-h)] border-y border-border-default bg-surface-base px-2 sm:-mx-6 sm:px-4 lg:mx-0 lg:px-0"
          />

          <div className="mt-8 space-y-14">
            <section id="sheet" aria-labelledby="sheet-h" className="scroll-mt-40 lg:scroll-mt-32">
              <SectionHeading id="sheet" title="The sheet" />
              <div className="mt-4">
                <ResearchSheet card={card} finishKey={r.isOP ? null : r.finish} onPick={onPick} />
              </div>
            </section>

            <section
              id="seller"
              aria-labelledby="seller-h"
              className="scroll-mt-40 lg:scroll-mt-32"
            >
              <SectionHeading id="seller" title="Is the seller’s price good for this copy?" />
              <div className="mt-4">
                <SellerCheck
                  key={`${card.id}:${r.finish}`}
                  printKey={`${card.id}:${r.isOP ? 'op' : r.finish}`}
                  printLabel={printLabel}
                  basis={sellerBasis}
                  observed={observed90}
                  paidCents={paidCents}
                  comps={sellerComps}
                  grader={slabGrader}
                  slabs={sellerSlabs}
                  onLogPurchase={() => setVaultOpen(true)}
                />
              </div>
            </section>
            <ExtensionSlot placement="after-seller" context={extContext} />

            <section
              id="history"
              aria-labelledby="history-h"
              className="scroll-mt-40 lg:scroll-mt-32"
            >
              <SectionHeading id="history" title="Observed prices">
                <div className="segmented" role="group" aria-label="Time range">
                  {PRICE_RANGES.map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={range === k}
                      onClick={() => setRange(k)}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              </SectionHeading>
              <p className="mt-2 text-meta text-ink-muted">
                {r.isOP ? 'Market' : `TCGplayer ${finish?.label ?? ''}`} market estimates for Near
                Mint copies, one point per observed day, USD. Gaps over a week are marked; a lowest
                listing is an asking price and is not drawn as a sale.
              </p>
              <div className="mt-4">
                {r.historyLoading && ranged.length === 0 ? (
                  <div className="skeleton h-[240px] rounded" />
                ) : ranged.length > 1 && lo != null && lo === hi ? (
                  <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
                    Flat: all {ranged.length} observations from {ranged[0].date} to{' '}
                    {ranged[ranged.length - 1].date} were{' '}
                    <span className="font-mono text-ink-primary">{formatCurrency(lo)}</span>. That
                    is what was observed; it more likely means one quote was repeated than that a
                    copy sold at this price every day.
                  </p>
                ) : ranged.length > 1 ? (
                  <StepPriceChart
                    gapDays={7}
                    title={`${printLabel} market estimate, ${range}`}
                    series={[
                      {
                        key: 'raw',
                        label: finish?.label
                          ? `${finish.label} market estimate`
                          : 'Market estimate',
                        color: 'var(--ink-primary)',
                        points: ranged,
                      },
                    ]}
                  />
                ) : (
                  <Unavailable title="Not enough price history to chart">
                    {ranged.length === 1
                      ? `One observation in this range: ${formatCurrency(ranged[0].price)} on ${ranged[0].date}. A single point is not a history.`
                      : 'No snapshots have been recorded for this finish yet. The market estimate above is the only current figure.'}
                  </Unavailable>
                )}
              </div>
              {ranged.length > 1 && lo != null && hi != null && lo !== hi ? (
                <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
                  {[
                    ['Low', formatCurrency(lo)],
                    ['High', formatCurrency(hi)],
                    ['First observation', ranged[0]?.date ?? '—'],
                    ['Latest observation', ranged[ranged.length - 1]?.date ?? '—'],
                  ].map(([k, v]) => (
                    <div key={k} className="border-t border-rule pt-2">
                      <dt className="text-meta text-ink-muted">{k}</dt>
                      <dd className="font-mono text-[14px] tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}

              <h3 className="mt-10 text-h3">Slab prices</h3>
              <p className="mt-1 text-meta text-ink-muted">
                Daily PriceCharting quotes per grade. Pick up to four grades to compare.
              </p>
              <div className="mt-3">
                <SlabPriceHistory history={r.gradedHistory} range={range} cardName={card.name} />
              </div>
            </section>
            <ExtensionSlot placement="after-history" context={extContext} />

            <section
              id="grading"
              aria-labelledby="grading-h"
              className="scroll-mt-40 lg:scroll-mt-32"
            >
              <SectionHeading id="grading" title="Grading economics">
                <Link to="/grading" className="text-[13px] text-accent hover:underline">
                  Estimate your copy’s grade from photos
                </Link>
              </SectionHeading>
              {/* Population sits beside the calculator only when its outcome table still fits. */}
              <div className="mt-5 grid gap-10 2xl:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
                <GradingCalculator
                  key={`${card.id}-${r.finish}-${rawForGrading ?? 0}-${r.gradedRows.length}`}
                  rawPrice={rawForGrading}
                  gradedRows={r.gradedRows}
                />
                <div className="max-w-[28rem] 2xl:max-w-none">
                  <h3 className="text-h3">Population</h3>
                  {r.populationLoading ? (
                    <div className="skeleton mt-2 h-24 rounded" />
                  ) : !psaPop || psaPop.status !== 'ok' || !psaPop.pop?.some((n) => n > 0) ? (
                    <p className="mt-2 text-meta text-ink-muted">
                      {psaPop?.message || 'No population report matched this card.'}
                    </p>
                  ) : (
                    <PopulationBars pop={psaPop.pop} total={psaPop.total ?? null} />
                  )}
                  {r.population?.fetchedAt ? (
                    <Basis
                      className="mt-2"
                      kind="Population report"
                      source="PSA"
                      asOf={r.population.fetchedAt}
                      stale={r.population.stale}
                    />
                  ) : null}
                  {r.population ? (
                    <ul className="mt-4 space-y-1 text-[13px]">
                      {(['cgc', 'beckett'] as const).map((k) => {
                        const c = r.population?.companies?.[k];
                        return (
                          <li key={k} className="flex justify-between border-b border-rule py-1">
                            <span className="text-ink-secondary">
                              {graderLabel(k)} total graded
                            </span>
                            <span className="font-mono tabular-nums">
                              {c?.total != null ? c.total.toLocaleString() : 'Not reported'}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              </div>
            </section>

            <section id="sales" aria-labelledby="sales-h" className="scroll-mt-40 lg:scroll-mt-32">
              <SectionHeading id="sales" title="Sales and other figures" />
              <p className="mt-2 text-meta text-ink-muted">
                Sold-guide prices and the most recent recorded sale per grade, with the raw copy’s
                multiple beside each. Listings are shown separately because an asking price is not a
                sale.
              </p>
              {r.gradedLoading ? (
                <LoadingRows className="mt-4" rows={4} label="Loading recent sales" />
              ) : r.gradedRows.length === 0 ? (
                <Unavailable className="mt-4" title="No comparable sales recorded">
                  We don’t have verified sold data for this card and finish. Treat the market
                  estimate as the only reference.
                </Unavailable>
              ) : (
                <div
                  className="mt-3 overflow-x-auto"
                  role="region"
                  aria-label="Recent sales by grade"
                  tabIndex={0}
                >
                  {/* Focusable so the table can be scrolled from the keyboard on a phone. */}
                  <table className="ledger min-w-[640px]">
                    <thead>
                      <tr>
                        <th>Grade</th>
                        <th className="num">Sold guide</th>
                        <th className="num">× raw</th>
                        <th className="num">Last sale</th>
                        <th>When</th>
                        <th className="num">Sales counted</th>
                        <th className="num">Lowest listing</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.gradedRows.map((g) => {
                        const key = `${g.grader}:${g.grade}`;
                        return (
                          <tr
                            key={key}
                            aria-current={holder === key ? 'true' : undefined}
                            className={cn(holder === key && 'bg-surface-selected')}
                          >
                            <td className="font-medium">{gradeLabel(g)}</td>
                            <td className="num">{g.price ? formatCurrency(g.price) : '—'}</td>
                            <td className="num text-ink-secondary">
                              {g.price && quote.value
                                ? `${(g.price / quote.value).toFixed(1)}×`
                                : '—'}
                            </td>
                            <td className="num">
                              {g.lastSoldPrice ? formatCurrency(g.lastSoldPrice) : '—'}
                            </td>
                            <td
                              className={cn(
                                'whitespace-nowrap',
                                g.staleSold ? 'text-warn' : 'text-ink-secondary'
                              )}
                            >
                              {g.lastSoldDate
                                ? `${ageLabel(g.lastSoldAgeDays)}${g.staleSold ? ' · stale' : ''}`
                                : '—'}
                            </td>
                            <td className="num text-ink-secondary">
                              {g.soldListings > 0 ? g.soldListings.toLocaleString() : '—'}
                            </td>
                            <td className="num text-ink-secondary">
                              {g.listedLow
                                ? `${formatCurrency(g.listedLow)}${g.listedCount ? ` · ${g.listedCount}` : ''}`
                                : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <Basis
                    className="mt-2"
                    kind="Sold guide"
                    source="PriceCharting"
                    detail="listings from eBay where available"
                    asOf={r.graded?.fetchedAt}
                    stale={r.graded?.stale}
                  />
                </div>
              )}
              {sources.length > 0 ? (
                <table className="ledger mt-6">
                  <caption className="mb-1 text-left text-h3">Figures on file</caption>
                  <thead>
                    <tr>
                      <th>Source</th>
                      <th className="hidden sm:table-cell">Kind</th>
                      <th className="num">Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sources.map((s) => (
                      <tr key={s.label}>
                        <td>
                          <span className="block">{s.label}</span>
                          {s.note ? (
                            <span
                              className={cn(
                                'text-meta',
                                s.warn ? 'font-medium text-warn' : 'text-ink-muted'
                              )}
                            >
                              {s.note}
                            </span>
                          ) : null}
                        </td>
                        <td className="hidden text-ink-secondary sm:table-cell">{s.kind}</td>
                        <td className="num">{s.value ? formatCurrency(s.value) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </section>
            <ExtensionSlot placement="after-evidence" context={extContext} />

            {!r.isOP ? (
              <section
                id="research"
                aria-labelledby="research-h"
                className="scroll-mt-40 lg:scroll-mt-32"
              >
                <SectionHeading id="research" title="Recommendation" />
                <InvestmentResearch
                  thesis={r.thesis}
                  loading={r.thesisLoading}
                  error={r.thesisError}
                  headline={quote.value}
                  finishLabel={finish?.label ?? 'this finish'}
                  disagrees={thesisDisagrees}
                />
              </section>
            ) : null}

            <section
              id="details"
              aria-labelledby="details-h"
              className="scroll-mt-40 lg:scroll-mt-32"
            >
              <SectionHeading id="details" title="Details" />
              <dl className="mt-4 grid gap-x-10 gap-y-2 text-[13.5px] sm:grid-cols-2 lg:grid-cols-3">
                {detailRows.map(([k, v]) => (
                  <div
                    key={String(k)}
                    className="flex justify-between gap-4 border-b border-rule py-1.5"
                  >
                    <dt className="text-ink-muted">{k}</dt>
                    <dd className="text-right">{v}</dd>
                  </div>
                ))}
              </dl>
              {r.isOP && op.cardText && op.cardText !== 'NULL' ? (
                <p className="mt-4 max-w-[68ch] whitespace-pre-wrap text-[14px] text-ink-secondary">
                  {op.cardText}
                </p>
              ) : null}
              {r.finishes.length > 1 ? (
                <p className="mt-4 text-meta text-ink-muted">
                  Finishes are priced separately. {r.finishes.map((f) => f.label).join(', ')} are
                  distinct listings and are never merged.
                </p>
              ) : null}
            </section>
            <ExtensionSlot placement="end" context={extContext} />
          </div>
          {/* Phone: the price stays in reach with the one action that matters at a table. */}
          <div className="fixed inset-x-0 bottom-[calc(3.6rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-2 border-t border-rule-strong bg-surface-base px-4 py-2 md:hidden">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11.5px] text-ink-muted">
                {finishName ?? card.number ?? card.set?.name}
              </span>
              <Price value={quote.value} size="md" unavailableLabel="No price on file" />
            </span>
            <button
              type="button"
              onClick={() => setVaultOpen(true)}
              aria-label={ownedCopies > 0 ? 'Add another copy' : 'Add to collection'}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border-control text-ink-primary"
            >
              <Plus className="h-5 w-5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={toSeller}
              className="inline-flex h-11 shrink-0 items-center rounded-md bg-ink-primary px-4 text-[14px] font-medium text-surface-base"
            >
              Check a seller’s price
            </button>
          </div>
        </section>
      </div>

      <AddToVaultModal
        card={vaultCard}
        finish={r.isOP ? null : r.finish}
        marketReferenceCents={quote.value != null ? Math.round(quote.value * 100) : null}
        isOpen={vaultOpen}
        onClose={() => setVaultOpen(false)}
        onSuccess={() => setOwnedTick((t) => t + 1)}
        game={cardGame}
      />
    </article>
  );
}

/** "2021/08/27" → "Aug 27, 2021". */
function formatReleased(date: string): string {
  const d = new Date(`${date.replace(/\//g, '-')}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function PopulationBars({ pop, total }: { pop: number[]; total: number | null }) {
  const rows = pop
    .map((count, i) => ({ grade: i + 1, count }))
    .filter((r) => r.grade >= 6)
    .reverse();
  const max = Math.max(1, ...rows.map((r) => r.count));
  const sum = total ?? pop.reduce((s, n) => s + n, 0);
  return (
    <div className="mt-2">
      <table className="w-full text-[12.5px]">
        <caption className="sr-only">PSA population by grade</caption>
        <tbody>
          {rows.map((r) => (
            <tr key={r.grade}>
              <th scope="row" className="w-14 py-0.5 pr-2 text-left font-normal text-ink-secondary">
                PSA {r.grade}
              </th>
              <td className="py-0.5">
                <div
                  className="h-2.5 rounded-sm bg-gold-line/70"
                  style={{ width: `${Math.max(1.5, (r.count / max) * 100)}%` }}
                />
              </td>
              <td className="w-20 py-0.5 text-right font-mono tabular-nums">
                {r.count.toLocaleString()}
                <span className="ml-1 text-ink-muted">
                  {sum > 0 ? `${Math.round((r.count / sum) * 100)}%` : ''}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-meta text-ink-muted">{sum.toLocaleString()} graded in total</p>
    </div>
  );
}
