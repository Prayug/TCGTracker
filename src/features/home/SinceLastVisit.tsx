import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { cardPath } from '../../components/exchange/paths';
import type { GameType } from '../../contexts/GameContext';
import { PrivateMoney } from '../../features/settings/Private';
import type { VaultCard } from '../../types/pokemon';
import { formatCurrency } from '../../utils/cardDisplay';
import {
  beginVisit,
  compareVisits,
  printKey,
  targetsReached,
  type TargetWatch,
  type VisitChange,
  type VisitSnapshot,
} from './homeModel';
import { holdingPrint, type TodayPrices } from './useTodayPrices';
import { cn } from '@/lib/utils';

const money = (cents: number, signed = false) => formatCurrency(cents / 100, { signed });
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function snapshotOf(
  game: GameType,
  holdings: VaultCard[],
  cents: Map<string, number | null>,
  at: Date
): VisitSnapshot {
  return {
    at: at.toISOString(),
    game,
    holdings: holdings.map((h) => ({
      lotId: h.id,
      cardId: h.card.id,
      name: h.card.name,
      quantity: h.quantity,
      unitCents: cents.get(printKey(holdingPrint(h))) ?? null,
    })),
  };
}

/**
 * The visit is recorded only once today's prices are in, so a failed price
 * request never stores unknown prices as the next visit's baseline.
 */
function useVisit(
  game: GameType,
  holdings: VaultCard[],
  prices: TodayPrices
): { baseline: VisitSnapshot | null; change: VisitChange | null } {
  const cents = prices.status === 'ready' ? prices.cents : null;
  const current = useMemo(
    () => (cents ? snapshotOf(game, holdings, cents, new Date()) : null),
    [game, holdings, cents]
  );
  const [baseline, setBaseline] = useState<{ game: GameType; snap: VisitSnapshot | null } | null>(
    null
  );
  useEffect(() => {
    if (!current || current.holdings.length === 0) return;
    try {
      setBaseline({ game, snap: beginVisit(window.localStorage, window.sessionStorage, current) });
    } catch {
      setBaseline({ game, snap: null });
    }
  }, [current, game]);
  const snap = current && baseline && baseline.game === game ? baseline.snap : null;
  return { baseline: snap, change: snap && current ? compareVisits(snap, current) : null };
}

function Line({ children, to, cta }: { children: React.ReactNode; to: string; cta: string }) {
  return (
    <li className="border-b border-rule">
      <Link
        to={to}
        className="group flex min-h-[44px] items-baseline gap-3 py-2.5 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
      >
        <span className="min-w-0 flex-1 text-[14px] text-ink-primary">{children}</span>
        <span className="shrink-0 text-[13px] text-accent group-hover:underline">{cta}</span>
      </Link>
    </li>
  );
}

function Signed({ cents }: { cents: number }) {
  return (
    <PrivateMoney>
      <span
        className={cn(
          'font-mono tabular-nums',
          cents > 0 ? 'text-gain' : cents < 0 ? 'text-loss' : 'text-ink-secondary'
        )}
      >
        {cents > 0 ? '↑ ' : cents < 0 ? '↓ ' : ''}
        {money(cents, true)}
      </span>
    </PrivateMoney>
  );
}

/**
 * For a collector: what changed since the last visit, one supported line at a
 * time. Holdings are priced from today's quotes; market movement is kept apart
 * from purchases and sales; each line links to the rows that produced it and
 * appears only when the data supports it.
 */
export function SinceLastVisit({
  game,
  holdings,
  watches,
  prices,
}: {
  game: GameType;
  holdings: VaultCard[];
  /** Wanted prints with a buy target, priced in `prices` too. */
  watches: TargetWatch[];
  prices: TodayPrices & { retry: () => void };
}) {
  const { baseline, change } = useVisit(game, holdings, prices);
  const reached = useMemo(
    () => (prices.status === 'ready' ? targetsReached(watches, prices.cents) : []),
    [prices, watches]
  );

  const since = baseline
    ? new Date(baseline.at).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null;
  const lines: React.ReactNode[] = [];
  if (change && change.pricedLots > 0) {
    lines.push(
      <Line key="market" to="/vault?mode=holdings" cta="See holdings">
        Market movement on {plural(change.pricedLots, 'holding')} you kept:{' '}
        <Signed cents={change.marketChangeCents} />
        {change.unknownLots > 0 ? (
          <span className="text-ink-muted">
            {' '}
            · {plural(change.unknownLots, 'holding')} left out, no price at one of the visits
          </span>
        ) : null}
      </Line>
    );
  }
  if (change?.contributor) {
    const c = change.contributor;
    lines.push(
      <Line key="contributor" to={cardPath(c.cardId)} cta="Open">
        <span className="font-display text-[15.5px]">{c.name}</span> contributed most:{' '}
        <Signed cents={c.changeCents} />
        {c.quantity > 1 ? <span className="text-ink-muted"> on {c.quantity} copies</span> : null}
      </Line>
    );
  }
  if (change && change.addedCopies > 0) {
    lines.push(
      <Line key="added" to="/vault?mode=ledger" cta="Review">
        You added {plural(change.addedCopies, 'copy', 'copies')}
        {change.addedValueCents != null ? (
          <>
            {' '}
            now worth{' '}
            <PrivateMoney>
              <span className="font-mono tabular-nums">{money(change.addedValueCents)}</span>
            </PrivateMoney>
          </>
        ) : null}
        {change.addedUnpriced > 0 ? (
          <span className="text-ink-muted"> · {change.addedUnpriced} without a price</span>
        ) : null}
        <span className="text-ink-muted"> · kept out of market movement</span>
      </Line>
    );
  }
  if (change && change.removedCopies > 0) {
    lines.push(
      <Line key="removed" to="/vault?mode=ledger" cta="Review">
        {plural(change.removedCopies, 'copy', 'copies')} sold or removed since then
      </Line>
    );
  }
  const target = reached[0];
  if (target) {
    lines.push(
      <Line key="target" to={cardPath(target.cardId)} cta="Review">
        <span className="font-display text-[15.5px]">{target.name}</span> is at{' '}
        <PrivateMoney>
          <span className="font-mono tabular-nums">{money(target.priceCents)}</span>
        </PrivateMoney>
        , within your target of{' '}
        <PrivateMoney>
          <span className="font-mono tabular-nums">{money(target.targetCents)}</span>
        </PrivateMoney>
        {reached.length > 1 ? (
          <span className="text-ink-muted"> · {reached.length - 1} more within target</span>
        ) : null}
      </Line>
    );
  }

  return (
    <section aria-labelledby="since-h" aria-busy={prices.status === 'loading'}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-rule-strong pb-1.5">
        <h2 id="since-h" className="text-h3">
          Since your last visit
        </h2>
        <p className="text-meta text-ink-muted">
          {prices.status === 'ready'
            ? since
              ? `Compared with ${since}, at today’s quoted prices`
              : 'This visit is recorded; changes show from your next one.'
            : prices.status === 'failed'
              ? 'Nothing is compared until today’s prices load.'
              : 'Pricing your holdings…'}
        </p>
      </div>
      {prices.status === 'failed' ? (
        <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
          <p className="text-[13.5px] text-ink-secondary">
            Today’s prices for your holdings did not load, so this visit is not recorded yet.
          </p>
          <button type="button" onClick={prices.retry} className="btn-secondary min-h-[44px]">
            Try again
          </button>
        </div>
      ) : prices.status === 'loading' ? (
        <div className="space-y-2 py-3" aria-hidden>
          <div className="skeleton h-5 w-2/3 rounded" />
          <div className="skeleton h-5 w-1/2 rounded" />
        </div>
      ) : lines.length > 0 ? (
        <ul>{lines}</ul>
      ) : change ? (
        <p className="py-3 text-[13.5px] text-ink-secondary">
          {change.unknownLots > 0 && change.pricedLots === 0
            ? `${plural(change.unknownLots, 'holding')} had no price at one of the visits, so no market change is shown.`
            : 'No price on your holdings has moved since then, and nothing was added or sold.'}
        </p>
      ) : null}
    </section>
  );
}
