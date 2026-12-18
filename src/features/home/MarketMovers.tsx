import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TopMoverEntry } from '../../services/moversApi';
import { useMarketMovers } from '../../hooks/useMarketMovers';
import {
  describeMovers,
  formatMarketDay,
  moverKey,
  moverSpan,
  moverSubtitle,
  moverToCard,
} from '../../utils/topMovers';
import { useCardModal } from '../../contexts/CardModalContext';
import { useGame } from '../../contexts/GameContext';
import { CardArt } from '../../components/exchange/CardArt';
import { InteractiveCardFan } from '../../components/collectible/InteractiveCardFan';
import { MoverNotice } from '../../components/movers/MoverNotice';
import { useIsMobileViewport } from '../../hooks/useMotionPreferences';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Delta, Price } from '../../components/exchange/Price';
import { cn } from '@/lib/utils';

const PERIODS = [
  { days: 1, label: '24h', noun: 'day' },
  { days: 7, label: '7d', noun: 'week' },
  { days: 30, label: '30d', noun: 'month' },
  { days: 90, label: '90d', noun: 'quarter' },
] as const;

const MIN_PRICE = 2;
const LIMIT = 50;

/**
 * Market snapshot: a hand of the period's movers with their art, then every
 * mover of the chosen side. The header states the game, the price basis, the
 * two dates compared and the floor; anything late, partial or failed is said
 * above the lists rather than shown as an empty market.
 */
export function MarketMovers() {
  const { game, isOnePiece } = useGame();
  const { openCard } = useCardModal();
  const [days, setDays] = useState<number>(7);
  const movers = useMarketMovers({ game, basis: 'raw', days, limit: LIMIT, minPrice: MIN_PRICE });
  const data = movers.result?.data ?? null;
  const [fanSide, setFanSide] = useState<'up' | 'down'>('up');
  const [selected, setSelected] = useState<string | null>(null);

  // A card picked under one game or period means nothing under the next.
  useEffect(() => {
    setSelected(null);
  }, [movers.key]);

  const { gainers, losers, lead } = useMemo(() => {
    const clean = (list: TopMoverEntry[]) => {
      const seen = new Set<string>();
      return list.filter((e) => {
        const k = moverKey(e);
        if (seen.has(k) || !(e.currentPrice >= MIN_PRICE) || !Number.isFinite(e.changePercent))
          return false;
        seen.add(k);
        return true;
      });
    };
    const g = clean(data?.gainers ?? [])
      .filter((e) => e.changePercent > 0)
      .sort((a, b) => b.changePercent - a.changePercent);
    const l = clean(data?.losers ?? [])
      .filter((e) => e.changePercent < 0)
      .sort((a, b) => a.changePercent - b.changePercent);
    // Lead: the biggest dollar mover with artwork, so the anchor is meaningful, not a $3 card doubling.
    const withArt = [...g, ...l].filter((e) => e.imageSmall || e.imageLarge);
    const leadEntry = withArt.sort(
      (a, b) =>
        Math.abs(b.currentPrice - b.previousPrice) - Math.abs(a.currentPrice - a.previousPrice)
    )[0];
    return { gainers: g.slice(0, 12), losers: l.slice(0, 12), lead: leadEntry ?? null };
  }, [data]);

  const gameLabel = isOnePiece ? 'One Piece' : 'Pokémon';
  const now = Date.now();
  const view = describeMovers(movers, {
    gameLabel,
    shownCount: gainers.length + losers.length,
    now,
  });
  const period = PERIODS.find((p) => p.days === days) ?? PERIODS[1];
  const basisLabel =
    data?.basis?.label ?? (isOnePiece ? 'Raw market price' : 'Raw Near Mint market price');
  const hasRows = gainers.length > 0 || losers.length > 0;
  const sourceLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const snapshot of data?.market?.snapshots ?? []) labels[snapshot.source] = snapshot.label;
    return labels;
  }, [data]);
  // "This week" is only true while the prices are current.
  const handTitle =
    view.kind === 'healthy' || view.kind === 'partial' || !view.asOfDate
      ? `The hand this ${period.noun} dealt`
      : `The hand dealt in the ${period.noun} to ${formatMarketDay(view.asOfDate, now)}`;

  return (
    <section aria-labelledby="movers-h" data-mover-state={view.kind}>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-rule-strong pb-2">
        <div className="min-w-0">
          <h2 id="movers-h" className="text-[22px] font-medium leading-tight">
            Market movers
          </h2>
          <p className="text-meta text-ink-muted">
            {gameLabel} · {basisLabel} · cards over ${MIN_PRICE}
            {view.span
              ? ` · ${view.span}`
              : view.asOfDate
                ? ` · as of ${formatMarketDay(view.asOfDate, now)}`
                : ''}
            {movers.revalidating && data ? ' · checking for newer prices' : ''}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="segmented" role="group" aria-label="Period">
            {PERIODS.map((p) => (
              <button
                key={p.days}
                type="button"
                aria-pressed={p.days === days}
                onClick={() => setDays(p.days)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Link
            to="/money-flow"
            className="hidden text-[13px] text-accent hover:underline sm:inline"
          >
            Market overview →
          </Link>
        </div>
      </div>

      {view.kind === 'loading' ? (
        <div
          className="mt-5 grid gap-6 lg:grid-cols-[14rem_1fr_1fr]"
          role="status"
          aria-label="Loading market movers"
        >
          <div className="skeleton aspect-[63/88] w-full rounded-lg" />
          <div className="skeleton h-64 rounded" />
          <div className="skeleton h-64 rounded" />
        </div>
      ) : !hasRows ? (
        <MoverNotice view={view} onRetry={movers.retry} className="mt-4">
          {view.floorNote ? (
            <p className="mt-0.5 text-meta text-ink-muted">{view.floorNote}</p>
          ) : null}
        </MoverNotice>
      ) : (
        <div className="mt-5 space-y-6">
          <MoverNotice view={view} onRetry={movers.retry} explore={view.tone === 'problem'} />
          {lead ? (
            <MoverFanPanel
              entries={fanSide === 'up' ? gainers : losers}
              side={fanSide}
              onSide={(v) => {
                setFanSide(v);
                setSelected(null);
              }}
              selected={selected}
              onSelect={setSelected}
              title={handTitle}
              basisLabel={basisLabel}
              sourceLabels={sourceLabels}
              now={now}
              onOpen={(e) => openCard(moverToCard(e))}
            />
          ) : null}
          <MoverGallery
            entries={fanSide === 'up' ? gainers : losers}
            side={fanSide}
            period={period.label}
            selected={selected}
            onSelect={(k) => {
              setSelected(k);
              document
                .getElementById('movers-h')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          />
          {view.floorNote ? <p className="text-meta text-ink-muted">{view.floorNote}</p> : null}
        </div>
      )}
    </section>
  );
}

/**
 * Every mover of the chosen side as a card, not a row: art first, then the
 * move drawn as two bars. Selecting one brings it to the front of the hand.
 */
function MoverGallery({
  entries,
  side,
  period,
  selected,
  onSelect,
}: {
  entries: TopMoverEntry[];
  side: 'up' | 'down';
  period: string;
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const reduce = useReducedMotion();
  if (entries.length === 0)
    return (
      <p className="text-meta text-ink-muted">
        No {side === 'up' ? 'rising' : 'falling'} cards over the threshold this period.
      </p>
    );
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <h3 className="text-h3">
          {side === 'up' ? 'Rising' : 'Falling'} · {period}
        </h3>
        <Link to="/money-flow" className="text-[13px] text-accent hover:underline">
          All of the market →
        </Link>
      </div>
      <motion.ul
        key={side}
        className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6"
        initial={reduce ? false : { opacity: 0, x: side === 'up' ? -16 : 16 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}
      >
        {(entries.length > 6 ? entries.slice(0, Math.floor(entries.length / 6) * 6) : entries).map(
          (e) => {
            const k = moverKey(e);
            const max = Math.max(e.currentPrice, e.previousPrice, 0.01);
            const active = selected === k;
            return (
              <li key={k}>
                <button
                  type="button"
                  onClick={() => onSelect(k)}
                  aria-pressed={active}
                  aria-label={`${e.productName}, ${e.changePercent > 0 ? 'up' : 'down'} ${Math.abs(e.changePercent).toFixed(1)}% to $${e.currentPrice.toFixed(2)}. Show in the hand.`}
                  className={cn(
                    'group block w-full rounded-xl p-1.5 text-left transition-colors',
                    active ? 'bg-surface-hover ring-1 ring-ink-muted' : 'hover:bg-surface-hover/70'
                  )}
                >
                  <span className="relative block">
                    <CardArt
                      card={moverToCard(e)}
                      alt=""
                      className="transition-transform duration-200 group-hover:-translate-y-0.5"
                    />
                    <span
                      className={cn(
                        'absolute right-1.5 top-1.5 rounded-full px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-ink-primary shadow',
                        e.changePercent >= 0 ? 'bg-gain' : 'bg-loss'
                      )}
                    >
                      {e.changePercent > 0 ? '+' : ''}
                      {e.changePercent.toFixed(1)}%
                    </span>
                  </span>
                  <span className="mt-2 block truncate text-[12.5px] font-medium">
                    {e.productName}
                  </span>
                  <span className="block truncate text-[11px] text-ink-muted">
                    {moverSubtitle(e)}
                  </span>
                  <span className="mt-1.5 block space-y-1" aria-hidden>
                    <span
                      className="block h-1 rounded-full bg-rule-strong"
                      style={{ width: `${(e.previousPrice / max) * 100}%` }}
                    />
                    <span
                      className={cn(
                        'block h-1 rounded-full',
                        e.changePercent >= 0 ? 'bg-gain' : 'bg-loss'
                      )}
                      style={{ width: `${(e.currentPrice / max) * 100}%` }}
                    />
                  </span>
                  <span className="mt-1 flex items-baseline justify-between font-mono text-[11px] tabular-nums">
                    <span className="text-ink-muted">${e.previousPrice.toFixed(2)}</span>
                    <span>${e.currentPrice.toFixed(2)}</span>
                  </span>
                </button>
              </li>
            );
          }
        )}
      </motion.ul>
    </div>
  );
}

/** A hand of this period's movers; the selected card's move is drawn beside it. */
function MoverFanPanel({
  entries,
  side,
  onSide,
  title,
  basisLabel,
  sourceLabels,
  now,
  onOpen,
  selected,
  onSelect,
}: {
  entries: TopMoverEntry[];
  side: 'up' | 'down';
  onSide: (s: 'up' | 'down') => void;
  selected: string | null;
  onSelect: (key: string | null) => void;
  title: string;
  basisLabel: string;
  sourceLabels: Record<string, string>;
  now: number;
  onOpen: (e: TopMoverEntry) => void;
}) {
  const mobile = useIsMobileViewport(640);
  const all = entries.filter((e) => e.imageSmall || e.imageLarge);
  const head = all.slice(0, mobile ? 5 : 7);
  // A card picked in the gallery joins the hand if it is not already in it.
  const extra =
    selected && !head.some((e) => moverKey(e) === selected)
      ? all.find((e) => moverKey(e) === selected)
      : undefined;
  const withArt = extra ? [...head.slice(0, -1), extra] : head;
  const current = withArt.find((e) => moverKey(e) === selected) ?? withArt[0] ?? null;
  const items = withArt.map((e) => ({
    key: moverKey(e),
    card: { ...moverToCard(e), subTypeName: e.subTypeName },
    label: `${e.productName}, ${e.changePercent > 0 ? 'up' : 'down'} ${Math.abs(e.changePercent).toFixed(1)}%`,
  }));
  const max = current ? Math.max(current.currentPrice, current.previousPrice) : 1;

  return (
    <div className="col-span-full border-b border-rule pb-6">
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[20px] font-semibold">{title}</p>
        <div className="segmented" role="group" aria-label="Show">
          <button type="button" aria-pressed={side === 'up'} onClick={() => onSide('up')}>
            Rising
          </button>
          <button type="button" aria-pressed={side === 'down'} onClick={() => onSide('down')}>
            Falling
          </button>
        </div>
      </div>
      {items.length === 0 ? (
        <p className="mt-6 text-ink-secondary">
          No {side === 'up' ? 'rising' : 'falling'} cards with artwork this period.
        </p>
      ) : (
        <div className="mt-10 grid items-end gap-8 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <InteractiveCardFan
            items={items}
            selectedKey={current ? moverKey(current) : null}
            onSelect={onSelect}
            cardWidth={mobile ? 104 : 150}
            spread={mobile ? 34 : 44}
            className="mx-auto w-full max-w-[640px]"
          />
          <AnimatePresence mode="wait">
            {current ? (
              <motion.div
                key={moverKey(current)}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.22 }}
                className="pb-2"
                aria-live="polite"
              >
                <p className="text-[13px] text-ink-muted">{moverSubtitle(current)}</p>
                <p className="mt-1 text-[clamp(1.25rem,2vw,1.6rem)] font-semibold leading-tight">
                  {current.productName}
                </p>
                <div className="mt-3 flex flex-wrap items-baseline gap-3">
                  <Price value={current.currentPrice} size="lg" className="text-ink-primary" />
                  <Delta pct={current.changePercent} />
                </div>
                <div className="mt-5 space-y-2" aria-hidden>
                  {[
                    ['Before', current.previousPrice, 'bg-ink-primary/35'],
                    [
                      'Now',
                      current.currentPrice,
                      current.changePercent >= 0 ? 'bg-gain' : 'bg-loss',
                    ],
                  ].map(([k, v, c]) => (
                    <div
                      key={k as string}
                      className="grid grid-cols-[3.5rem_minmax(0,1fr)_5.5rem] items-center gap-3 text-[12.5px]"
                    >
                      <span className="text-ink-muted">{k}</span>
                      <motion.span
                        className={cn('h-2.5 rounded-full', c as string)}
                        initial={{ width: 0 }}
                        animate={{ width: `${((v as number) / max) * 100}%` }}
                        transition={{ type: 'spring', stiffness: 120, damping: 20 }}
                      />
                      <span className="text-right font-mono tabular-nums">
                        ${(v as number).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-[12px] text-ink-muted">
                  {[
                    basisLabel,
                    moverSpan(current.baselineDate, current.asOfDate, current.elapsedDays, now),
                    current.source ? (sourceLabels[current.source] ?? current.source) : null,
                    current.confirmedBy
                      ? `sudden move also seen by ${sourceLabels[current.confirmedBy] ?? current.confirmedBy}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  . Drag across the hand or use the arrow keys.
                </p>
                <button type="button" onClick={() => onOpen(current)} className="btn-primary mt-5">
                  Open {current.productName}
                </button>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
