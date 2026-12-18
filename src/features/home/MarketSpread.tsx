import { Link } from 'react-router-dom';
import { CardRow, CardRowList } from '../../components/exchange/CardRow';
import { LoadingRows } from '../../components/exchange/States';
import { cardPath } from '../../components/exchange/paths';
import { MoverNotice } from '../../components/movers/MoverNotice';
import type { TopMoverEntry } from '../../services/moversApi';
import { formatVariantLabel, moverKey, moverToCard, type MoverView } from '../../utils/topMovers';

export const SPREAD_FLOOR = 2;
const ROWS = 5;

const dollars = (e: TopMoverEntry) =>
  Math.round(e.currentPrice * 100) - Math.round(e.previousPrice * 100);

/** Risers or fallers ranked by dollars moved, one row per print. */
function spreadSide(list: TopMoverEntry[], dir: 1 | -1): TopMoverEntry[] {
  const seen = new Set<string>();
  return list
    .filter((e) => {
      const k = moverKey(e);
      if (
        seen.has(k) ||
        !e.cardNumber ||
        !(e.currentPrice >= SPREAD_FLOOR) ||
        !Number.isFinite(e.changePercent) ||
        Math.sign(dollars(e)) !== dir
      )
        return false;
      seen.add(k);
      return true;
    })
    .sort(
      (a, b) => Math.abs(dollars(b)) - Math.abs(dollars(a)) || (moverKey(a) < moverKey(b) ? -1 : 1)
    )
    .slice(0, ROWS);
}

function Side({
  title,
  rows,
  periodLabel,
}: {
  title: string;
  rows: TopMoverEntry[];
  periodLabel: string;
}) {
  return (
    <div className="min-w-0">
      <h3 className="border-b border-rule-strong pb-1.5 text-h3">{title}</h3>
      {rows.length === 0 ? (
        <p className="py-3 text-[13px] text-ink-muted">
          No single over ${SPREAD_FLOOR} moved this way in the ranking.
        </p>
      ) : (
        <CardRowList label={title}>
          {rows.map((e) => {
            const card = moverToCard(e);
            const finish = formatVariantLabel(e.subTypeName);
            return (
              <CardRow
                key={moverKey(e)}
                href={cardPath(card.id)}
                item={{
                  id: moverKey(e),
                  art: card,
                  name: e.productName,
                  number: e.cardNumber ?? undefined,
                  setName: e.setName ?? e.groupName ?? undefined,
                  finish: finish && finish !== 'Normal' ? finish : undefined,
                  price: e.currentPrice,
                  change: { pct: e.changePercent, period: periodLabel },
                }}
              />
            );
          })}
        </CardRowList>
      )}
    </div>
  );
}

/**
 * The market beneath the featured print: what the ranking measures and as of
 * when, then compact risers and fallers ranked by dollars moved. A late,
 * partial, failed or still-building ranking says so with its date and keeps
 * the catalog and recent sets one tap away. These are public market prices,
 * so Hide my values leaves them showing.
 */
export function MarketSpread({
  gameLabel,
  isOnePiece,
  view,
  basisLabel,
  gainers,
  losers,
  loading,
  onRetry,
  noticeAbove = false,
}: {
  gameLabel: string;
  isOnePiece: boolean;
  view: MoverView;
  basisLabel: string;
  gainers: TopMoverEntry[];
  losers: TopMoverEntry[];
  loading: boolean;
  onRetry: () => void;
  /** The same notice, with its recovery actions, is already on screen above. */
  noticeAbove?: boolean;
}) {
  const up = spreadSide(gainers, 1);
  const down = spreadSide(losers, -1);
  const hasRows = up.length > 0 || down.length > 0;
  return (
    <section aria-labelledby="home-market-h" data-mover-state={view.kind}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-y border-rule-strong bg-surface-raised px-3 py-2.5">
        <h2 id="home-market-h" className="font-display text-[22px] font-medium leading-tight">
          The market
        </h2>
        <p className="order-last min-w-0 basis-full text-meta text-ink-muted sm:order-none sm:basis-0 sm:flex-1">
          {gameLabel} · {basisLabel} · singles over ${SPREAD_FLOOR} · ranked by dollars moved
          {view.span ? ` · ${view.span}` : ''}
        </p>
        {isOnePiece ? (
          <p className="text-meta text-ink-muted">The money-flow overview covers Pokémon only.</p>
        ) : (
          <Link to="/money-flow" className="text-[13px] text-accent hover:underline">
            Market overview
          </Link>
        )}
      </div>

      {view.title && noticeAbove && !loading ? (
        <p className="mt-4 text-[13.5px] text-ink-secondary">
          No risers or fallers to show: {view.title.charAt(0).toLowerCase() + view.title.slice(1)}.
        </p>
      ) : view.title && !noticeAbove ? (
        <MoverNotice className="mt-4" view={view} onRetry={onRetry} />
      ) : null}

      {loading && !hasRows ? (
        <LoadingRows className="mt-4" rows={4} art label="Loading the market" />
      ) : hasRows ? (
        <div className="mt-4 grid gap-x-10 gap-y-8 md:grid-cols-2">
          <Side title="Risers" rows={up} periodLabel="7d" />
          <Side title="Fallers" rows={down} periodLabel="7d" />
        </div>
      ) : null}
    </section>
  );
}
