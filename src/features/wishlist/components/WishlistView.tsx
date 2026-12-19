import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Download, Search } from 'lucide-react';
import { cardWishlistService, type WishlistItem } from '../../../services/cardWishlistService';
import type { PokemonCard, VaultCard } from '../../../types/pokemon';
import { useGame } from '../../../contexts/GameContext';
import { useToast } from '../../../components/common/Toast';
import { getCardQuote } from '../../../utils/cardPrice';
import { PageHeader, PageShell, FilterChip } from '../../../components/layout/PageShell';
import { Artwork } from '../../../components/exchange/Artwork';
import { Price, Unavailable } from '../../../components/exchange/Price';
import { cardPath } from '../../../components/exchange/paths';
import { AddToVaultModal } from '../../vault/components/AddToVaultModal';
import { finishName } from '../../vault/lots/lotModel';
import { createCardAlert } from '../../alerts';
import { alertErrorMessage } from '../../../services/alertService';
import { authService } from '../../../services/authService';
import { useWantQuotes } from '../useWantQuotes';
import {
  WANT_SORTS,
  buildWantRow,
  filterWantRows,
  formatMinor,
  matchingWants,
  sortWantRows,
  summarizeWants,
  toWant,
  type Want,
  type WantShow,
  type WantSort,
} from '../wantModel';
import { WISHLIST_UPDATED_EVENT } from '../wants';
import { WantRow, StatusLine } from './WantRow';
import { ResolveWantsDialog } from './ResolveWantsDialog';
import { AddFromHandoff } from './AddFromHandoff';
import { finishLabel } from '../finishLabel';
import { withoutHandoff } from '../handoff';

const SHOWS: { id: WantShow; label: string }[] = [
  { id: 'open', label: 'Wanted' },
  { id: 'at-target', label: 'At target' },
  { id: 'no-target', label: 'No target yet' },
  { id: 'high', label: 'High priority' },
  { id: 'acquired', label: 'Acquired' },
];

/** Rows rendered at once; a longer list grows on request so thousands of wants stay quick. */
const PAGE = 120;

const snapshotCents = (item: WishlistItem) => getCardQuote(item.card, item.finish ?? null).cents;

export const WishlistView: React.FC<{ pageSize?: number }> = ({ pageSize = PAGE }) => {
  const { game, isPokemon, setGame } = useGame();
  const { showToast } = useToast();
  const [params, setParams] = useSearchParams();
  const show = (SHOWS.find((s) => s.id === params.get('show'))?.id ?? 'open') as WantShow;
  const sort = (WANT_SORTS.find((s) => s.id === params.get('sort'))?.id ?? 'priority') as WantSort;
  const view = params.get('view') === 'wall' ? 'wall' : 'list';
  const q = params.get('q') ?? '';
  const handoffOpen = params.has('print');
  const handoffGame = params.get('game');
  // Read on the first render (no flash of "Your wishlist is empty"), and keyed by
  // game so the render right after a game switch never shows the other game's wants.
  const [stored, setStored] = useState<{ game: string; items: WishlistItem[] }>(() => ({
    game,
    items: cardWishlistService.getItems(game),
  }));
  const items = stored.game === game ? stored.items : cardWishlistService.getItems(game);
  const [buying, setBuying] = useState<Want | null>(null);
  const [resolving, setResolving] = useState<{
    want: Want;
    matches: Want[];
    lotId: string | null;
  } | null>(null);
  const [alertBusy, setAlertBusy] = useState<string | null>(null);
  const [limit, setLimit] = useState(pageSize);

  const setParam = (k: string, v: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v) next.set(k, v);
        else next.delete(k);
        return next;
      },
      { replace: true }
    );

  // A hand-off names its game; show that game's wishlist so the added prints are in view.
  // Once per link: switching game by hand afterwards is respected.
  const handoffKey = handoffOpen ? `${handoffGame}|${params.getAll('print').join(',')}` : null;
  const switchedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!handoffKey || switchedFor.current === handoffKey) return;
    switchedFor.current = handoffKey;
    if ((handoffGame === 'onepiece' || handoffGame === 'pokemon') && handoffGame !== game) {
      setGame(handoffGame);
    }
  }, [handoffKey, handoffGame, game, setGame]);

  const closeHandoff = (message: string | null) => {
    setParams((prev) => withoutHandoff(prev), { replace: true });
    if (message) showToast(message, 'success');
  };

  const load = useCallback(
    () => setStored({ game, items: cardWishlistService.getItems(game) }),
    [game]
  );
  useEffect(() => {
    load();
    window.addEventListener(WISHLIST_UPDATED_EVENT, load);
    return () => window.removeEventListener(WISHLIST_UPDATED_EVENT, load);
  }, [load]);

  const wants = useMemo(() => items.map((i) => toWant(i, snapshotCents(i))), [items]);
  const { priceFor, status: quoteStatus, retry, liveCount, openCount } = useWantQuotes(wants);
  const checking = quoteStatus === 'loading';
  const rows = useMemo(
    () =>
      wants.map((w) => {
        const price = priceFor(w);
        const row = buildWantRow(w, price?.quote ?? null);
        // A legacy entry's price when added is the card record; while today's
        // figure is that same record there is no change to report.
        return price?.source === 'record' && w.priceWhenAdded?.basis === 'card-record'
          ? { ...row, sinceAdded: null }
          : row;
      }),
    [wants, priceFor]
  );
  const summary = useMemo(() => summarizeWants(rows), [rows]);
  const visible = useMemo(
    () => sortWantRows(filterWantRows(rows, show, q), sort),
    [rows, show, q, sort]
  );
  useEffect(() => setLimit(pageSize), [pageSize, show, q, sort, view, game]);
  const shown = visible.length > limit ? visible.slice(0, limit) : visible;

  const handleExport = () => {
    const csv = cardWishlistService.exportCsv(game);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tcg-wishlist-${game}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const remove = (want: Want) => {
    cardWishlistService.removeWant(want.id, want.game);
    showToast(`Removed ${want.name} from your wishlist`, 'info');
  };

  const setAlert = async (want: Want) => {
    if (!want.target || want.target.currency !== 'USD') return;
    if (!authService.getUser()) {
      showToast(
        'Sign in to get price alerts; your wishlist stays on this device until then.',
        'info'
      );
      return;
    }
    setAlertBusy(want.id);
    try {
      const { alert } = await createCardAlert(
        { id: want.cardId, name: want.name, game: want.game, finish: want.finish },
        { kind: 'below', thresholdCents: want.target.cents }
      );
      cardWishlistService.update(
        want.id,
        {
          alert: {
            id: String(alert.id),
            kind: 'below',
            thresholdCents: want.target.cents,
            createdAt: new Date().toISOString(),
          },
        },
        want.game
      );
      showToast(
        `You will be told when ${want.name} is at ${formatMinor(want.target.cents)} or less`,
        'success'
      );
    } catch (error) {
      showToast(
        alertErrorMessage(error) ?? 'The alert was not saved. Try again in a moment.',
        'error'
      );
    } finally {
      setAlertBusy(null);
    }
  };

  const onPurchased = (entry?: VaultCard) => {
    const want = buying;
    setBuying(null);
    if (!want) return;
    const open = wants.filter((w) => !w.acquired);
    const matches = matchingWants(open, {
      cardId: want.cardId,
      game: want.game,
      finish: want.finish,
    });
    if (matches.length > 0) setResolving({ want, matches, lotId: entry?.id ?? null });
  };

  /**
   * When the resolve dialog closes, put focus back on the bought row (its
   * opener, the vault dialog, is gone by then); a row that left the list for
   * Acquired hands focus to the search box instead of the page body.
   */
  const refocusAfterResolve = (wantId: string) => {
    window.setTimeout(() => {
      const row = document.querySelector<HTMLElement>(`[data-want-id="${CSS.escape(wantId)}"]`);
      const target =
        row?.querySelector<HTMLElement>('[data-want-action="bought"]') ??
        row?.querySelector<HTMLElement>('button') ??
        document.getElementById('wish-q');
      target?.focus();
    }, 0);
  };

  const closeResolve = () => {
    if (resolving) refocusAfterResolve(resolving.want.id);
    setResolving(null);
  };

  const resolve = (ids: string[]) => {
    // The bought want's own game, not whichever game the page shows by now.
    const n = cardWishlistService.markAcquired(ids, resolving?.want.game ?? game, {
      via: 'vault',
      lotId: resolving?.lotId ?? null,
    });
    closeResolve();
    showToast(
      `${n === 1 ? 'One want' : `${n} wants`} marked acquired. Find them under Acquired.`,
      'success'
    );
  };

  const hasOpen = summary.open > 0;

  const pricesNote = (
    <>
      {checking ? (
        'Checking today’s prices…'
      ) : quoteStatus === 'failed' ? (
        <>
          Today’s prices could not be checked; rows show the card record saved with each want.{' '}
          <button type="button" onClick={retry} className="text-accent hover:underline">
            Try again
          </button>
        </>
      ) : openCount === 0 ? (
        'Nothing to price.'
      ) : liveCount === openCount ? (
        `Every wanted print was checked against the shared quote for its own finish${
          summary.unpriced
            ? `; ${summary.unpriced} ${summary.unpriced === 1 ? 'has' : 'have'} no price on file, shown as unknown`
            : ''
        }.`
      ) : (
        `${liveCount} of ${openCount} priced from the shared quote; the rest show the card record saved with the want.`
      )}
    </>
  );

  return (
    <PageShell>
      <PageHeader
        title="Wishlist"
        meta={
          items.length
            ? `${summary.open} wanted ${isPokemon ? 'Pokémon' : 'One Piece'} print${summary.open === 1 ? '' : 's'}${summary.acquired ? ` · ${summary.acquired} acquired` : ''}`
            : undefined
        }
        actions={
          <button
            type="button"
            onClick={handleExport}
            disabled={items.length === 0}
            className="btn-secondary h-11 sm:h-10"
          >
            <Download className="h-4 w-4" aria-hidden />
            Export CSV
          </button>
        }
      />

      {handoffOpen ? <AddFromHandoff search={params} onDone={closeHandoff} /> : null}

      {items.length === 0 ? (
        handoffOpen ? null : (
          <Unavailable
            title="Your wishlist is empty"
            action={
              <Link to="/browse" className="btn-primary">
                <Search className="h-4 w-4" aria-hidden />
                Browse the catalog
              </Link>
            }
          >
            Add the exact print you are after from any card page, set checklist or binder. Give it a
            target and it will show up on Home, in Deals and at a card show when the market reaches
            it.
          </Unavailable>
        )
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-b border-rule pb-5 sm:grid-cols-3 sm:gap-x-8">
            <div>
              <dt className="text-meta text-ink-muted">To buy every wanted print today</dt>
              <dd className="mt-1">
                {summary.priced > 0 ? (
                  <span className="flex flex-col sm:flex-row sm:items-baseline sm:gap-1.5">
                    {summary.unpriced > 0 ? (
                      <span className="text-[13px] text-ink-muted">at least</span>
                    ) : null}
                    <Price value={summary.knownCostCents / 100} size="lg" />
                  </span>
                ) : (
                  <Price value={null} size="lg" />
                )}
                <p className="mt-1 text-[12px] text-ink-muted">
                  {!hasOpen
                    ? 'Nothing wanted right now'
                    : summary.unpriced === 0
                      ? `All ${summary.open} priced`
                      : `${summary.priced} of ${summary.open} priced; unpriced prints are not counted`}
                </p>
              </dd>
            </div>
            <div>
              <dt className="text-meta text-ink-muted">At or under your target</dt>
              <dd className="mt-1">
                <span className="font-mono text-[28px] leading-none tracking-[-0.025em] tabular-nums">
                  {summary.atTarget}
                </span>
                <span className="ml-1.5 text-[13px] text-ink-muted">
                  of {summary.withTarget} with a target
                </span>
                <p className="mt-1 text-[12px] text-ink-muted">
                  {summary.atTarget
                    ? `${formatMinor(summary.atTargetCostCents)} to buy them all`
                    : summary.withTarget
                      ? 'None have reached their target yet'
                      : 'Set targets to be told when a print is in reach'}
                </p>
              </dd>
            </div>
            {/* On a phone this note moves under the filters so the first want is on the first screen. */}
            <div className="hidden sm:block">
              <dt className="text-meta text-ink-muted">Today’s prices</dt>
              <dd className="mt-1 text-[13px] text-ink-secondary" aria-live="polite">
                {pricesNote}
              </dd>
            </div>
          </dl>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[12rem] flex-1">
                <label htmlFor="wish-q" className="sr-only">
                  Search wishlist
                </label>
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                  aria-hidden
                />
                <input
                  id="wish-q"
                  type="search"
                  value={q}
                  onChange={(e) => setParam('q', e.target.value || null)}
                  placeholder="Search by card or set"
                  className="input h-11 w-full pl-9 sm:h-10"
                />
              </div>
              <label className="sr-only" htmlFor="wish-sort">
                Sort
              </label>
              <select
                id="wish-sort"
                value={sort}
                onChange={(e) =>
                  setParam('sort', e.target.value === 'priority' ? null : e.target.value)
                }
                className="input h-11 w-auto sm:h-10"
              >
                {WANT_SORTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
              <div className="segmented" role="group" aria-label="Layout">
                <button
                  type="button"
                  aria-pressed={view === 'list'}
                  onClick={() => setParam('view', null)}
                >
                  List
                </button>
                <button
                  type="button"
                  aria-pressed={view === 'wall'}
                  onClick={() => setParam('view', 'wall')}
                >
                  Wall
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SHOWS.map((s) => (
                <FilterChip
                  key={s.id}
                  active={show === s.id}
                  onClick={() => setParam('show', s.id === 'open' || show === s.id ? null : s.id)}
                >
                  {s.label}
                  {s.id === 'at-target' && summary.atTarget ? (
                    <span className="ml-1.5 font-mono text-[12px]">{summary.atTarget}</span>
                  ) : null}
                  {s.id === 'acquired' && summary.acquired ? (
                    <span className="ml-1.5 font-mono text-[12px]">{summary.acquired}</span>
                  ) : null}
                </FilterChip>
              ))}
            </div>
            <p className="text-[12.5px] text-ink-muted sm:hidden" aria-live="polite">
              {pricesNote}
            </p>
          </div>

          {visible.length === 0 ? (
            <Unavailable title="Nothing matches">
              {show === 'at-target'
                ? 'No wanted print is at or under its target right now.'
                : show === 'acquired'
                  ? 'Prints you buy from this list are kept here once you mark them acquired.'
                  : 'Try another search or clear the filter.'}
            </Unavailable>
          ) : view === 'wall' ? (
            <ul
              className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6"
              aria-label="Wishlist wall"
            >
              {shown.map((row) => (
                <li key={row.want.id} className="min-w-0">
                  <Link
                    to={cardPath(row.want.cardId)}
                    className="block rounded-[4.6%/3.3%] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    aria-label={`Open ${row.want.name}`}
                  >
                    <Artwork
                      card={row.want.item.card}
                      printName={row.want.finish ? finishName(row.want.finish) : undefined}
                    />
                  </Link>
                  <p
                    className="mt-2 truncate font-display text-[15px] leading-tight"
                    title={row.want.name}
                  >
                    {row.want.name}
                  </p>
                  <p className="truncate text-[12px] text-ink-secondary">
                    {[
                      finishLabel(row.want.game, row.want.finish) ?? row.want.setName,
                      row.want.condition ? `${row.want.condition}+` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 text-[12.5px]">
                    {row.want.acquired ? (
                      <span className="text-gold">
                        <Check className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
                        Acquired
                      </span>
                    ) : (
                      <Price
                        value={row.quote?.cents != null ? row.quote.cents / 100 : null}
                        size="sm"
                      />
                    )}
                    <span className="text-ink-muted">
                      {row.want.target
                        ? `target ${formatMinor(row.want.target.cents, row.want.target.currency)}`
                        : ''}
                    </span>
                  </p>
                  {row.want.acquired ? null : (
                    <p className="text-[12px]">
                      <StatusLine row={row} />
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <ul aria-label="Wishlist" className="border-t border-rule">
              {shown.map((row) => (
                <WantRow
                  key={row.want.id}
                  row={row}
                  price={priceFor(row.want)}
                  checking={checking}
                  onBought={() => setBuying(row.want)}
                  onAlert={() => void setAlert(row.want)}
                  alertBusy={alertBusy === row.want.id}
                  onRemove={() => remove(row.want)}
                />
              ))}
            </ul>
          )}
          {visible.length > shown.length ? (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <p className="text-[13px] text-ink-muted" aria-live="polite">
                Showing {shown.length} of {visible.length}
              </p>
              <button
                type="button"
                className="btn-secondary h-11 sm:h-10"
                onClick={() => setLimit((n) => n + pageSize)}
              >
                Show {Math.min(pageSize, visible.length - shown.length)} more
              </button>
            </div>
          ) : null}
        </>
      )}

      <AddToVaultModal
        card={(buying?.item.card as PokemonCard | undefined) ?? null}
        isOpen={buying != null}
        onClose={() => setBuying(null)}
        onSuccess={onPurchased}
        game={game}
        finish={buying?.finish ?? null}
        marketReferenceCents={buying ? (priceFor(buying)?.quote.cents ?? null) : undefined}
      />
      <ResolveWantsDialog
        bought={resolving ? { name: resolving.want.name, finish: resolving.want.finish } : null}
        matches={resolving?.matches ?? []}
        onResolve={resolve}
        onClose={closeResolve}
      />
    </PageShell>
  );
};
