import { useCallback, useMemo, useState } from 'react';
import type { MoneyFlowWindowDays } from '@tcgtracker/shared';
import { Link, useSearchParams } from 'react-router-dom';
import { useGame } from '../../../contexts/GameContext';
import { Unavailable } from '../../../components/exchange/Price';
import { LoadingRows } from '../../../components/exchange/States';
import type {
  MoneyFlowMarket,
  MoneyFlowMember,
  MoneyFlowPayload,
} from '../../../services/moneyFlowApi';
import { useMoneyFlow } from '../hooks/useMoneyFlow';
import { useCollectorScope } from '../hooks/useCollectorScope';
import {
  breadthOf,
  exclusionsOf,
  flowRows,
  MOVE_SCALE,
  overviewNotice,
  rankMoves,
  scopeRows,
  summaryBreadth,
  type Scope,
  type ScopeSets,
} from '../lib/overview';
import { gameMarketLabel } from '../lib/format';
import { Lead, MeasureNote, MoveList, SegmentBars } from './OverviewParts';
import {
  SCOPE_COPY,
  SCOPE_PRINTS,
  SCOPE_SHORT,
  addTarget,
  imageIndex,
  type TargetOutcome,
} from '../lib/rows';

const WINDOWS: MoneyFlowWindowDays[] = [7, 30, 90];
const SCOPES: Scope[] = ['all', 'holdings', 'wishlist', 'missing'];

/**
 * Market overview: what changed over a window. Every figure is derived from
 * the served rows (lib/overview.ts) with its dates, coverage and exclusions;
 * a slow, failed or refreshing load keeps a dated copy on screen.
 */
export function MoneyFlowPage() {
  const [params, setParams] = useSearchParams();
  const days = (WINDOWS.find((w) => String(w) === params.get('days')) ?? 7) as MoneyFlowWindowDays;
  const scope = (SCOPES.find((s) => s === params.get('scope')) ?? 'all') as Scope;
  const { game } = useGame();
  const flow = useMoneyFlow(days, game);
  const scopeSets = useCollectorScope(game);

  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value == null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );

  const shown = flow.data ?? flow.saved?.data ?? null;
  const shownMarket = flow.data ? flow.market : (flow.saved?.market ?? null);
  const notice = overviewNotice({
    gameLabel: gameMarketLabel(game),
    days,
    data: flow.data,
    market: flow.market,
    computing: flow.computing,
    unsupported: flow.unsupported,
    slow: flow.slow,
    failure: flow.error,
    saved: flow.saved,
  });

  const keepExploring = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
      {flow.unsupported ? null : (
        <button
          type="button"
          className="inline-flex min-h-[44px] items-center text-accent hover:underline sm:min-h-0"
          onClick={flow.retry}
        >
          Try again
        </button>
      )}
      <Link
        to="/sets"
        className="inline-flex min-h-[44px] items-center text-accent hover:underline sm:min-h-0"
      >
        Browse recent sets
      </Link>
      <Link
        to="/"
        className="inline-flex min-h-[44px] items-center text-accent hover:underline sm:min-h-0"
      >
        {flow.unsupported ? 'Movers on Home' : 'Search for a card'}
      </Link>
    </div>
  );

  return (
    <div className="space-y-8">
      {flow.unsupported ? null : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="segmented" role="radiogroup" aria-label="Window">
            {WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                role="radio"
                aria-checked={days === w}
                onClick={() => setParam('days', w === 7 ? null : String(w))}
              >
                {w} days
              </button>
            ))}
          </div>
          <div className="segmented" role="radiogroup" aria-label="Show">
            {SCOPES.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={scope === s}
                onClick={() => setParam('scope', s === 'all' ? null : s)}
              >
                <span className="sm:hidden">{SCOPE_SHORT[s]}</span>
                <span className="hidden sm:inline">{SCOPE_COPY[s]}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {notice?.kind === 'refreshing' ? (
        <p role="status" className="text-[12.5px] text-ink-muted">
          {notice.title}. {notice.detail}
        </p>
      ) : notice ? (
        <Unavailable
          compact={Boolean(shown)}
          title={notice.title}
          action={notice.kind === 'partial' ? undefined : keepExploring}
        >
          {notice.detail}
        </Unavailable>
      ) : null}
      {shown && !flow.unsupported ? (
        <Overview
          data={shown}
          market={shownMarket}
          days={days}
          scope={scope}
          scopeSets={scopeSets}
          game={game}
        />
      ) : flow.loading && !flow.unsupported ? (
        <LoadingRows rows={6} art label={`Loading the ${days}-day overview`} />
      ) : null}
    </div>
  );
}

function Overview({
  data,
  market,
  days,
  scope,
  scopeSets,
  game,
}: {
  data: MoneyFlowPayload;
  market: MoneyFlowMarket | null;
  days: number;
  scope: Scope;
  scopeSets: ScopeSets;
  game: 'pokemon' | 'onepiece';
}) {
  const all = useMemo(() => flowRows(data), [data]);
  const scale = MOVE_SCALE;
  const rows = useMemo(() => scopeRows(all.rows, scope, scopeSets), [all, scope, scopeSets]);
  // When only the largest moves are on hand, the whole read's figures come from its own totals.
  const serverTotals = scope === 'all' && !all.complete;
  const breadth = useMemo(
    () =>
      serverTotals ? summaryBreadth(data) : breadthOf(rows, scope === 'all' ? all.unlistedFlat : 0),
    [serverTotals, data, rows, scope, all]
  );
  const images = useMemo(() => imageIndex(data), [data]);
  const exclusions = useMemo(() => exclusionsOf(data, market), [data, market]);
  const [targeted, setTargeted] = useState<ReadonlyMap<string, TargetOutcome>>(() => new Map());
  const onTarget = useCallback(
    (row: MoneyFlowMember) => {
      const outcome = addTarget(row, game);
      if (outcome) setTargeted((prev) => new Map(prev).set(row.key, outcome));
    },
    [game]
  );

  const featured = useMemo(() => {
    const up = rankMoves(rows, 'up', 'dollars')[0];
    const down = rankMoves(rows, 'down', 'dollars')[0];
    if (!up) return down ?? null;
    if (!down) return up;
    return Math.abs(down.moveCents) > up.moveCents ? down : up;
  }, [rows]);

  const raw = exclusions.bases.find((b) => b.basis === 'raw') ?? exclusions.bases[0];
  const scopeEmpty = scope !== 'all' && rows.length === 0;

  return (
    <>
      {scopeEmpty ? null : (
        <Lead
          featured={featured}
          breadth={breadth}
          days={days}
          baselineDate={raw?.baselineDate ?? null}
          asOfDate={raw?.asOfDate ?? data.date}
          elapsedDays={raw?.elapsedDays ?? null}
          scope={scope}
          images={images}
          scale={scale}
          onTarget={onTarget}
          targeted={targeted}
        />
      )}
      {scopeEmpty ? (
        <Unavailable title={`No ${SCOPE_PRINTS[scope]} are in this read`}>
          {scope === 'missing'
            ? 'Missing means cards from sets you have started that you do not own yet. None of them had comparable prices at both ends of the window, or you have not started a set in this game.'
            : `The read tracks raw prints at $8 or more and PSA 10s at $25 or more with comparable prices at both ends of the window; none of ${scope === 'holdings' ? 'your cards' : 'your wishlist'} qualified.`}
        </Unavailable>
      ) : (
        <>
          <SegmentBars
            data={data}
            rows={rows}
            serverTotals={serverTotals}
            images={images}
            scale={scale}
            onTarget={onTarget}
            targeted={targeted}
            days={days}
          />
          <MoveList
            rows={rows}
            images={images}
            scale={scale}
            onTarget={onTarget}
            targeted={targeted}
            days={days}
            scope={scope}
          />
        </>
      )}
      <MeasureNote
        exclusions={exclusions}
        total={all.total}
        listed={all.rows.length}
        complete={all.complete}
      />
    </>
  );
}

export default MoneyFlowPage;
