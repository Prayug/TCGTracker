import { Suspense, lazy, useEffect, useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ExternalLink, Plus } from 'lucide-react';
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import { fetchGradedPrices, type GradedPriceResult } from '../../../services/gradedPricesApi';
import { vaultService } from '../../../services/vaultService';
import { cardWishlistService } from '../../../services/cardWishlistService';
import { sortGraded } from '../../../features/card-research/useCardResearch';
import { resolveQuote, type Quote } from '../../../features/card-research/quote';
import { getCardPrice } from '../../../utils/cardPrice';
import { Delta, Price } from '../../../components/exchange/Price';
import { cn } from '@/lib/utils';
import {
  catalogueEntry,
  isCondition,
  money,
  parseMoney,
  seriesFacts,
  shortDate,
  sourceLabel,
  toCents,
  type CatalogueEntry,
  type Excluded,
  type SeriesFacts,
} from './model';
import { EntryLine, PlateArt, PriceFigure, StepLine } from './plate';
import {
  Chapter,
  GradedCopies,
  MoneyField,
  ObservedFigure,
  RangeMarker,
  SellerCheck,
} from './research';
import { usePrint, type AnyCard, type FinishOption } from './usePrint';

const AddToVaultModal = lazy(() =>
  import('../../../features/vault/components/AddToVaultModal').then((m) => ({
    default: m.AddToVaultModal,
  }))
);

const DAY = 86_400_000;

function researchPath(id: string) {
  return `/dev/compose/a/card/${encodeURIComponent(id)}`;
}

function toVaultCard(card: AnyCard): PokemonCard {
  if ('tcgplayer' in card || 'releaseDate' in (card.set ?? {})) return card as PokemonCard;
  return {
    id: card.id,
    name: card.name,
    images: card.images,
    set: { id: card.set.id, name: card.set.name, releaseDate: '', total: 0 },
    number: card.number,
    rarity: card.rarity,
    marketPrice: card.marketPrice,
  };
}

export default function Card({ cardId }: { cardId?: string }) {
  const id = cardId ?? '';
  const [params, setParams] = useSearchParams();
  // The page's one reading of the clock.
  const now = useMemo(() => new Date(), []);
  // Requests go out in reading order: the print, its price series, then neighbours and graded sales.
  const [seriesSeen, setSeriesSeen] = useState<string | null>(null);
  const print = usePrint(id || null, {
    finish: params.get('finish'),
    withSiblings: seriesSeen === id,
    now,
  });
  const { card, isOP } = print;
  const seriesReady = Boolean(card) && print.historyStatus === 'ready';
  useEffect(() => {
    if (seriesReady) setSeriesSeen(id);
  }, [seriesReady, id]);
  const game = isOP ? 'onepiece' : 'pokemon';

  const setParam = (key: string, value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );

  const facts = useMemo(() => seriesFacts(print.history), [print.history]);
  const finish = print.finishes.find((f) => f.key === print.finish);
  const quote = resolveQuote({
    history: print.history,
    finishMarket: finish?.market ?? null,
    catalogPrice: card?.marketPrice ?? null,
    finishLabel: finish?.label ?? 'Normal',
    isOnePiece: isOP,
    now,
  });
  const currentCents = quote.value != null && quote.value > 0 ? toCents(quote.value) : null;
  const entry = card
    ? catalogueEntry(card as Parameters<typeof catalogueEntry>[0], {
        onePiece: isOP,
        finishLabel: finish?.label,
      })
    : null;

  // Graded sales and the any-condition guide: evidence, loaded after the plate.
  const gradedKey = card ? `${card.id}|${print.finish}` : '';
  const [graded, setGraded] = useState<{ key: string; result: GradedPriceResult | null }>({
    key: '',
    result: null,
  });
  useEffect(() => {
    if (!card || seriesSeen !== id) return;
    let live = true;
    const pokemon = card as PokemonCard;
    void fetchGradedPrices({
      cardId: card.id,
      cardName: card.name,
      setId: card.set?.id,
      setName: card.set?.name,
      cardNumber: card.number,
      language: isOP ? undefined : pokemon.language,
      matchName: isOP ? undefined : pokemon.matchName,
      variant: isOP ? 'normal' : print.finish,
      game,
      cardImageId: isOP ? (card as OnePieceCard).cardImageId : undefined,
    }).then((result) => live && setGraded({ key: gradedKey, result }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on print and finish
  }, [gradedKey, seriesSeen]);
  const gradedReady = graded.key === gradedKey;
  const gradedRows = useMemo(
    () =>
      (gradedReady ? (graded.result?.prices ?? []) : [])
        .filter((g) => g.grader !== 'ungraded' && g.grader !== 'generic' && (g.price ?? 0) > 0)
        .sort(sortGraded)
        .slice(0, 6),
    [graded, gradedReady]
  );
  const anyCondition = gradedReady
    ? (graded.result?.prices ?? []).find((g) => g.grader === 'ungraded' && (g.price ?? 0) > 0)
    : undefined;
  const anyConditionCents = anyCondition?.price ? toCents(anyCondition.price) : null;

  // What the collector already told the app: lots in the vault, a wishlist target.
  const [vaultTick, setVaultTick] = useState(0);
  const [vaultOpen, setVaultOpen] = useState(false);
  const owned = useMemo(
    () => (card ? vaultService.getVaultEntriesForCard(card.id, game) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read after a save
    [card?.id, game, vaultTick]
  );
  const ownedCopies = owned.reduce((n, lot) => n + lot.quantity, 0);
  const vaultPaid = owned.find((lot) => lot.costKnown !== false && lot.purchasePrice > 0);
  const wished = useMemo(
    () => (card ? cardWishlistService.getItem(card.id, game)?.targetPrice : undefined),
    [card, game]
  );

  const paidText = params.get('paid') ?? '';
  const targetText = params.get('target') ?? '';
  const paidCents = parseMoney(paidText) ?? (vaultPaid ? toCents(vaultPaid.purchasePrice) : null);
  const targetCents = parseMoney(targetText) ?? (wished && wished > 0 ? toCents(wished) : null);
  const ask = params.get('ask') ?? '';
  const shipping = params.get('ship') ?? '';
  const cond = params.get('cond');
  const condition = isCondition(cond) ? cond : 'NM';
  const askCents = parseMoney(ask);
  const offerCents =
    askCents != null && askCents > 0 ? askCents + (parseMoney(shipping) ?? 0) : null;

  useEffect(() => {
    if (!card || !entry) return;
    const previous = document.title;
    document.title = `${entry.title} · ${card.set?.name ?? ''} · TCGTracker`;
    return () => {
      document.title = previous;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the title follows the print
  }, [card?.id]);

  if (!card && print.cardStatus === 'missing') {
    return (
      <div className="mx-auto max-w-[44rem] px-4 py-14 sm:px-8">
        <div className="mx-auto w-40">
          <PlateArt card={{ id, name: 'Print not found', number: null }} broken />
        </div>
        <h1 className="mt-6 font-display text-h1">No print matches this address</h1>
        <p className="mt-2 max-w-[56ch] text-[14px] text-ink-secondary">
          Nothing in the catalog has the id <span className="font-mono">{id || '(empty)'}</span>.
          The link may be old, or the card may belong to the other game.
        </p>
        <Link to="/dev/compose/a/home" className="btn-secondary mt-5">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Back to search
        </Link>
      </div>
    );
  }

  const pokemon = card as PokemonCard | null;
  const productId = card
    ? isOP
      ? (card as OnePieceCard).tcgplayerProductId
      : pokemon?.tcgplayer?.productId
    : undefined;
  const listingsUrl =
    !isOP && pokemon?.tcgplayer?.url
      ? pokemon.tcgplayer.url
      : productId
        ? `https://www.tcgplayer.com/product/${productId}`
        : null;
  const oneLine = receiptLine({ quote, finish, entry, isOP });
  const focusSeller = () => {
    const field = document.getElementById('seller-price');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document
      .getElementById('seller')
      ?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    field?.focus({ preventScroll: true });
  };

  return (
    <article
      className="mx-auto w-full max-w-[1280px] px-4 pb-24 pt-3 sm:px-8 md:pb-16 lg:px-12 lg:pt-6"
      aria-labelledby="print-title"
      data-research-state={seriesReady && gradedReady ? 'ready' : 'loading'}
    >
      <div className="lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-x-14">
        {/* ── Plate and identity: pinned beside the article on desktop ── */}
        <aside className="scrollbar-none lg:sticky lg:top-[calc(var(--header-h)+1rem)] lg:max-h-[calc(100vh-var(--header-h)-1.5rem)] lg:self-start lg:overflow-y-auto">
          <Link
            to="/dev/compose/a/home"
            className="btn-ghost -ml-2.5 h-8 text-[13px]"
            aria-label="Back to search"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden /> Search
          </Link>
          <div className="mt-2 grid grid-cols-[minmax(0,42%)_minmax(0,1fr)] gap-x-4 lg:block">
            <figure className="m-0 self-start border border-rule bg-surface-raised p-2 sm:p-4 lg:max-w-[min(22rem,calc((100vh-25.5rem)*0.716+2.5rem))] lg:p-5">
              {card ? (
                <PlateArt
                  card={card}
                  title={entry?.title}
                  priority
                  broken={params.get('art') === 'missing'}
                />
              ) : (
                <div className="skeleton aspect-[63/88] w-full rounded" aria-hidden />
              )}
            </figure>
            <div className="min-w-0 lg:mt-4">
              {card && entry ? (
                <>
                  <h1
                    id="print-title"
                    className="line-clamp-4 font-display text-[24px] font-medium leading-[1.08] tracking-[-0.012em] sm:text-[34px] lg:line-clamp-3 lg:text-[clamp(1.75rem,2.5vw,2.375rem)]"
                  >
                    {entry.title}
                  </h1>
                  <EntryLine parts={entry.line} className="mt-1.5 text-[12.5px] sm:text-[13.5px]" />
                </>
              ) : (
                <>
                  <h1 id="print-title" className="sr-only">
                    Loading print
                  </h1>
                  <div className="skeleton h-8 w-3/4 rounded" aria-hidden />
                  <div className="skeleton mt-2 h-4 w-1/2 rounded" aria-hidden />
                </>
              )}
              {/* Phone: the price sits with the art and the print, before anything else. */}
              <div className="mt-3 lg:hidden">
                <PriceFigure
                  cents={currentCents}
                  loading={!card || (print.historyStatus === 'loading' && currentCents == null)}
                  className="text-[30px] leading-none sm:text-[40px]"
                />
                <p className={`mt-1.5 text-meta ${quote.stale ? 'text-warn' : 'text-ink-muted'}`}>
                  {oneLine}
                </p>
              </div>
            </div>
          </div>
          {card ? (
            <Variants
              card={card}
              siblings={print.siblings}
              finishes={print.finishes}
              finish={print.finish}
              isOP={isOP}
              currentCents={currentCents}
              onFinish={(key) => setParam('finish', key)}
            />
          ) : null}
        </aside>

        {/* ── The article: quote, range, the seller's price, evidence ── */}
        <div className="mt-6 min-w-0 space-y-9 lg:mt-10 lg:border-l lg:border-rule lg:pl-14">
          <section id="quote" aria-labelledby="quote-h" className="scroll-mt-24">
            <h2 id="quote-h" className="sr-only">
              Quote
            </h2>
            <div className="flex flex-col">
              <div className="order-2 gap-x-10 sm:flex sm:items-end sm:justify-between lg:order-1">
                <div className="hidden min-w-0 lg:block">
                  <PriceFigure
                    cents={currentCents}
                    loading={!card || (print.historyStatus === 'loading' && currentCents == null)}
                    className="text-[clamp(2.75rem,4.6vw,4.25rem)] leading-none"
                  />
                  <div className="mt-3 w-10 border-t border-rule-strong" aria-hidden />
                </div>
                {facts.points.length > 0 ? (
                  <div className="mt-4 w-full shrink-0 sm:w-[17rem] lg:mt-0">
                    <StepLine
                      facts={facts}
                      height={48}
                      label={`Observed price of ${entry?.title ?? 'this print'}`}
                    />
                    <p className="mt-2 text-meta text-ink-muted">
                      {facts.flat ? (
                        `Unchanged across ${facts.points.length} observations.`
                      ) : facts.points.length > 1 ? (
                        <Delta
                          pct={facts.changePct}
                          amount={facts.changeCents != null ? facts.changeCents / 100 : null}
                          period={`since ${shortDate(facts.first?.t ?? 0)}`}
                        />
                      ) : (
                        'One observation on file.'
                      )}
                    </p>
                  </div>
                ) : null}
              </div>
              <div className="order-1 lg:order-2">
                <Receipt
                  line={oneLine}
                  quote={quote}
                  finish={finish}
                  facts={facts}
                  excluded={print.excluded}
                  card={card}
                  entry={entry}
                  isOP={isOP}
                  now={now}
                  anyConditionCents={anyConditionCents}
                />
              </div>
            </div>
            <div className="mt-6 hidden flex-wrap items-center gap-2 md:flex">
              <button type="button" className="btn-primary h-10 px-4" onClick={focusSeller}>
                Check a seller’s price
              </button>
              <button
                type="button"
                className="btn-secondary h-10"
                onClick={() => setVaultOpen(true)}
                disabled={!card}
              >
                <Plus className="h-4 w-4" aria-hidden />
                {ownedCopies > 0 ? 'Add another copy' : 'Add to collection'}
              </button>
              {listingsUrl ? (
                <a
                  href={listingsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-ghost h-10"
                >
                  Listings <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              ) : null}
              {ownedCopies > 0 ? (
                <span className="text-meta text-ink-muted">
                  You own {ownedCopies} {ownedCopies === 1 ? 'copy' : 'copies'}.
                </span>
              ) : null}
            </div>
          </section>

          <Chapter id="range" title="Where the price sits">
            <RangeMarker
              facts={facts}
              currentCents={currentCents}
              paidCents={paidCents}
              targetCents={targetCents}
              offerCents={offerCents}
              paidNote={!paidText && vaultPaid ? 'from your vault' : undefined}
              targetNote={!targetText && wished ? 'from your wishlist' : undefined}
            />
            <div className="mt-4 grid max-w-[26rem] grid-cols-2 gap-x-4">
              <MoneyField
                label="You paid"
                value={paidText}
                onChange={(v) => setParam('paid', v)}
                placeholder={vaultPaid ? vaultPaid.purchasePrice.toFixed(2) : 'not entered'}
              />
              <MoneyField
                label="Your target"
                value={targetText}
                onChange={(v) => setParam('target', v)}
                placeholder={wished ? wished.toFixed(2) : 'not entered'}
              />
            </div>
          </Chapter>

          <Chapter id="seller" title="Is the seller’s price good for this copy?">
            <SellerCheck
              ask={ask}
              shipping={shipping}
              condition={condition}
              onAsk={(v) => setParam('ask', v)}
              onShipping={(v) => setParam('ship', v)}
              onCondition={(v) => setParam('cond', v === 'NM' ? '' : v)}
              basisCents={currentCents}
              basisStale={quote.stale}
              facts={facts}
              anyConditionCents={anyConditionCents}
            />
          </Chapter>

          <Chapter id="evidence" title="Evidence">
            <ObservedFigure
              facts={facts}
              loading={!card || print.historyStatus === 'loading'}
              title={entry?.title ?? 'this print'}
              finishNote={
                isOP
                  ? (entry?.finish ?? 'this print')
                  : `${finish?.label ?? 'this finish'}, Near Mint`
              }
            />
            <h3 className="mt-8 text-h3">Graded copies</h3>
            <GradedCopies
              graded={gradedReady ? graded.result : null}
              rows={gradedRows}
              loading={!card || !gradedReady}
              rawCents={currentCents}
            />
            {card ? <Details card={card} isOP={isOP} finishLabel={entry?.finish ?? null} /> : null}
          </Chapter>
        </div>
      </div>

      {/* Phone: one anchored bar above the tab bar. */}
      <div className="fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-30 flex items-center gap-2 border-t border-border-default bg-surface-chrome px-4 py-2 md:hidden">
        <button type="button" className="btn-primary h-11 flex-1 px-3" onClick={focusSeller}>
          Check a seller’s price
        </button>
        <button
          type="button"
          className="btn-secondary h-11 px-3"
          onClick={() => setVaultOpen(true)}
          disabled={!card}
        >
          <Plus className="h-4 w-4" aria-hidden /> {ownedCopies > 0 ? 'Add copy' : 'Add'}
        </button>
      </div>

      {vaultOpen && card ? (
        <Suspense fallback={null}>
          <AddToVaultModal
            card={toVaultCard(card)}
            game={game}
            isOpen
            onClose={() => setVaultOpen(false)}
            onSuccess={() => setVaultTick((t) => t + 1)}
            initialPurchasePrice={paidCents != null ? paidCents / 100 : undefined}
          />
        </Suspense>
      ) : null}
    </article>
  );
}

/* ───────────────────────── The price receipt ───────────────────────── */

function receiptLine({
  quote,
  finish,
  entry,
  isOP,
}: {
  quote: Quote;
  finish: FinishOption | undefined;
  entry: CatalogueEntry | null;
  isOP: boolean;
}): string {
  if (quote.value == null) return 'No price on file';
  const what = isOP ? (entry?.finish ?? 'Market') : `${finish?.label ?? 'Standard'} · NM`;
  const when = quote.asOf
    ? `${quote.stale ? 'stale, last ' : ''}${shortDate(quote.asOf)}`
    : 'undated';
  return `${what} · ${when}`;
}

function ageWords(asOf: string, now: Date): string {
  const t = Date.parse(`${asOf.split('T')[0]}T12:00:00Z`);
  if (!Number.isFinite(t)) return '';
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const days = Math.round((today - t) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/**
 * One line at rest; opened, it accounts for the number: what was selected and
 * why, where it was observed, which print it matched, how much history backs
 * it, what was left out, and how it reconciles with the other guide price.
 */
function Receipt({
  line,
  quote,
  finish,
  facts,
  excluded,
  card,
  entry,
  isOP,
  now,
  anyConditionCents,
}: {
  line: string;
  quote: Quote;
  finish: FinishOption | undefined;
  facts: SeriesFacts;
  excluded: Excluded;
  card: AnyCard | null;
  entry: CatalogueEntry | null;
  isOP: boolean;
  now: Date;
  anyConditionCents: number | null;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const valueCents = quote.value != null ? toCents(quote.value) : null;
  const fromSeries = Boolean(quote.asOf);
  const pokemon = card as PokemonCard | null;
  const productId = card
    ? isOP
      ? (card as OnePieceCard).tcgplayerProductId
      : pokemon?.tcgplayer?.productId
    : undefined;

  const left: Array<{ label: string; cents?: number; why: string }> = [];
  if (excluded.carriedRows > 0) {
    const rows = excluded.carriedRows;
    const days = excluded.silentDays;
    left.push({
      label: `${rows} carried-forward row${rows === 1 ? '' : 's'}`,
      why: `a feed repeating an earlier day’s price under a new date, not a new observation${
        days > 0
          ? `; ${days} day${days === 1 ? '' : 's'} had nothing else and count as unobserved`
          : ''
      }`,
    });
  }
  if (finish?.market && fromSeries) {
    left.push({
      label: 'TCGplayer market',
      cents: toCents(finish.market),
      why: 'undated, so the dated observation wins',
    });
  }
  if (!fromSeries && facts.last) {
    left.push({
      label: `Last observation, ${shortDate(facts.last.t, true)}`,
      cents: facts.last.cents,
      why: 'more than 14 days old',
    });
  }
  for (const [label, value] of [
    ['Lowest listing', finish?.low],
    ['Listing midpoint', finish?.mid],
    ['Highest listing', finish?.high],
  ] as const) {
    if (value) left.push({ label, cents: toCents(value), why: 'an asking price, not a sale' });
  }
  if (isOP && card && (card as OnePieceCard).inventoryPrice) {
    left.push({
      label: 'Inventory price',
      cents: toCents((card as OnePieceCard).inventoryPrice as number),
      why: 'a seller’s asking level, not a sale',
    });
  }

  const rows: Array<[string, React.ReactNode]> = [];
  if (valueCents != null) {
    rows.push([
      'This quote',
      <>
        <span className="font-mono tabular-nums text-ink-primary">{money(valueCents)}</span> ·{' '}
        {quote.kind.toLowerCase()}. {quote.note}
      </>,
    ]);
    rows.push([
      'Source',
      [
        isOP && fromSeries ? sourceLabel(facts.last?.source) : quote.source,
        quote.detail,
        !isOP && fromSeries && facts.last?.source ? `via ${sourceLabel(facts.last.source)}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    ]);
    rows.push([
      'Observed',
      quote.asOf ? (
        <span className={quote.stale ? 'text-warn' : undefined}>
          {shortDate(quote.asOf, true)}, {ageWords(quote.asOf, now)}
          {quote.stale ? '. No newer observation exists, so treat it as stale.' : ''}
        </span>
      ) : (
        'No date: this figure comes from current listings, not a dated record.'
      ),
    ]);
  } else {
    rows.push([
      'This quote',
      'No source has priced this print. It is shown as unknown and left out of every comparison; it is not treated as zero.',
    ]);
  }
  if (card) {
    rows.push([
      'Matched print',
      <>
        <span className="break-all font-mono text-[12px]">{card.id}</span>
        {entry ? ` · ${entry.line.slice(0, 3).join(' · ')}` : ''}
        {productId ? ` · TCGplayer product ${productId}` : ''}
      </>,
    ]);
  }
  rows.push([
    'Coverage',
    facts.points.length === 0
      ? 'No dated observations on file.'
      : `${facts.points.length} observation${facts.points.length === 1 ? '' : 's'} across ${facts.spanDays + 1} day${facts.spanDays === 0 ? '' : 's'}${
          facts.gaps.length
            ? `, with ${facts.gaps.length} gap${facts.gaps.length === 1 ? '' : 's'} longer than ${facts.gapDays} days`
            : ''
        }. ${facts.sources.map((s) => `${sourceLabel(s.source)} ${s.count}`).join(', ')}.`,
  ]);
  if (left.length > 0) {
    rows.push([
      'Left out',
      <ul className="space-y-0.5">
        {left.map((l) => (
          <li key={l.label}>
            {l.label}
            {l.cents != null ? (
              <>
                {' '}
                <span className="font-mono tabular-nums">{money(l.cents)}</span>
              </>
            ) : null}
            <span className="text-ink-muted">: {l.why}</span>
          </li>
        ))}
      </ul>,
    ]);
  }
  if (valueCents != null && anyConditionCents != null) {
    const diff = valueCents - anyConditionCents;
    rows.push([
      'Against the other guide',
      <>
        PriceCharting’s sold average for ungraded copies is{' '}
        <span className="font-mono tabular-nums">{money(anyConditionCents)}</span>, {money(diff)}{' '}
        {diff >= 0 ? 'below' : 'above'} this quote. It averages sales in any condition; this quote
        is for {isOP ? 'the market price of the print' : 'Near Mint copies'}, so the two are not the
        same measure.
      </>,
    ]);
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-receipt`}
        onClick={() => setOpen((o) => !o)}
        className="group inline-flex min-h-9 flex-wrap items-center gap-x-1.5 text-left text-[13.5px] text-ink-secondary hover:text-ink-primary"
      >
        <span className={cn('hidden whitespace-nowrap lg:inline', quote.stale && 'text-warn')}>
          {line}
        </span>
        <span className="whitespace-nowrap underline decoration-[color:var(--border-strong)] underline-offset-[3px] group-hover:decoration-accent lg:ml-1.5">
          {open ? 'Hide the sources' : 'Where this price comes from'}
        </span>
        <ChevronDown
          aria-hidden
          className={cn('h-4 w-4 transition-transform duration-150', open && 'rotate-180')}
        />
      </button>
      {open ? (
        <dl
          id={`${id}-receipt`}
          className="mt-2 max-w-[38rem] border-t border-rule-strong text-[13px] text-ink-secondary"
        >
          {rows.map(([label, value]) => (
            <div
              key={label}
              className="grid gap-x-4 border-b border-rule py-2 sm:grid-cols-[9.5rem_minmax(0,1fr)]"
            >
              <dt className="text-ink-muted">{label}</dt>
              <dd className="min-w-0">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

/* ───────────────────────── Variant switcher ───────────────────────── */

function Variants({
  card,
  siblings,
  finishes,
  finish,
  isOP,
  currentCents,
  onFinish,
}: {
  card: AnyCard;
  siblings: AnyCard[];
  finishes: FinishOption[];
  finish: string;
  isOP: boolean;
  /** The page's own quote: the open print's thumbnail must not show a second figure. */
  currentCents: number | null;
  onFinish: (key: string) => void;
}) {
  const prints = useMemo(() => {
    const list = siblings.some((s) => s.id === card.id) ? siblings : [card, ...siblings];
    const num = (c: AnyCard) => parseInt((c.number ?? '').replace(/\D+/g, ''), 10) || 0;
    return [...list]
      .sort((a, b) =>
        isOP
          ? (b.marketPrice ?? 0) - (a.marketPrice ?? 0)
          : Number(b.set?.id === card.set?.id) - Number(a.set?.id === card.set?.id) ||
            (a.set?.name ?? '').localeCompare(b.set?.name ?? '') ||
            num(a) - num(b)
      )
      .slice(0, 12);
  }, [card, siblings, isOP]);

  if (finishes.length < 2 && prints.length < 2) return null;

  return (
    <section aria-label="Other prints and finishes" className="mt-4 lg:mt-5">
      {finishes.length > 1 ? (
        <div role="radiogroup" aria-label="Finish" className="segmented mb-3 flex-wrap">
          {finishes.map((f) => (
            <button
              key={f.key}
              type="button"
              role="radio"
              aria-checked={f.key === finish}
              onClick={() => onFinish(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
      ) : null}
      {prints.length > 1 ? (
        <>
          <p className="text-meta text-ink-muted">
            {isOP
              ? `${prints.length} prints share ${card.number}`
              : `${prints.length} prints of ${card.name}`}
          </p>
          <ul className="scrollbar-none -mx-1 mt-1.5 flex gap-2 overflow-x-auto px-1 pb-1 pt-1 lg:flex-wrap lg:gap-y-3 lg:overflow-visible">
            {prints.map((p) => {
              const e = catalogueEntry(p as Parameters<typeof catalogueEntry>[0], {
                onePiece: isOP,
              });
              const current = p.id === card.id;
              const price = current && currentCents != null ? currentCents / 100 : getCardPrice(p);
              return (
                <li key={p.id} className="w-[3.75rem] shrink-0">
                  <Link
                    to={researchPath(p.id)}
                    aria-current={current ? 'page' : undefined}
                    aria-label={`${e.title}, ${e.line.join(', ')}`}
                    className="group block rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
                  >
                    <span
                      className={cn(
                        'block rounded-[3px] p-[3px]',
                        current
                          ? 'bg-accent'
                          : 'bg-transparent group-hover:bg-[var(--border-strong)]'
                      )}
                    >
                      <PlateArt card={p} title={e.title} size="small" compact />
                    </span>
                    <span
                      className={cn(
                        'mt-1 line-clamp-2 block text-[10.5px] leading-[1.25]',
                        current ? 'font-semibold text-ink-primary' : 'text-ink-secondary'
                      )}
                    >
                      {isOP ? e.finish : `${e.setCode ?? ''} ${e.number ?? ''}`.trim()}
                    </span>
                    <Price
                      value={price > 0 ? price : null}
                      size="sm"
                      className="block text-[11px]"
                    />
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/* ───────────────────────── Catalogue details ───────────────────────── */

function Details({
  card,
  isOP,
  finishLabel,
}: {
  card: AnyCard;
  isOP: boolean;
  finishLabel: string | null;
}) {
  const pokemon = card as PokemonCard;
  const op = card as OnePieceCard;
  const rows: Array<[string, string | undefined | null]> = isOP
    ? [
        ['Set', card.set?.name],
        ['Number', card.number],
        ['Treatment', finishLabel],
        ['Rarity', card.rarity],
        ['Colour', op.cardColor],
        ['Type', op.cardType],
      ]
    : [
        ['Set', card.set?.name],
        ['Number', card.number],
        ['Finish', finishLabel],
        ['Rarity', card.rarity],
        ['Language', pokemon.language === 'ja' ? 'Japanese' : 'English'],
        ['Illustrator', pokemon.artist],
        ['Released', pokemon.set?.releaseDate?.replace(/\//g, '-')],
      ];
  return (
    <>
      <h3 className="mt-8 text-h3">Catalogue entry</h3>
      <dl className="mt-2 grid gap-x-10 border-t border-rule text-[13.5px] sm:grid-cols-2">
        {rows
          .filter(([, v]) => Boolean(v))
          .map(([k, v]) => (
            <div
              key={k}
              className="grid grid-cols-[6.5rem_minmax(0,1fr)] border-b border-rule py-1.5"
            >
              <dt className="text-ink-muted">{k}</dt>
              <dd className="min-w-0">{v}</dd>
            </div>
          ))}
      </dl>
    </>
  );
}
