import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, Sparkles, Trash2 } from 'lucide-react';
import { tieredPackService, TieredPackService } from '../../../services/tieredPackService';
import { useGame } from '../../../contexts/GameContext';
import { PackOpeningModal } from './PackOpeningModal';
import { PackOddsTable } from './PackOddsTable';
import { PackModeNav } from './PackModeNav';
import { PageHeader } from '../../../components/layout/PageShell';
import { CardArt } from '../../../components/exchange/CardArt';
import { EmptyState, ErrorState, LoadingRows } from '../../../components/exchange/States';
import { formatCurrency } from '../../../utils/cardDisplay';
import { formatChance, getPullTheme, packModeSummary } from '../packPresentation';
import { playMoneyPacksLabel } from '../packNav';
import {
  simulatedCollection,
  SimulatedCollection,
  SimulatedPull,
  simulatedTotals,
} from '../simulatedCollection';
import type { CatalogPack, PackCatalog, PackRequestError } from '../types';

/** How often to ask again while the server is still preparing its pool. */
const WARMING_POLL_MS = 2000;
const WARMING_POLL_LIMIT = 90;

/** A flat colour band per tier, so packs read as distinct objects without glows. */
const TIER_BAND: Record<string, string> = {
  starter: 'bg-tier-starter',
  bronze: 'bg-tier-bronze',
  silver: 'bg-tier-silver',
  gold: 'bg-tier-gold',
  platinum: 'bg-tier-platinum',
};

type CatalogState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; catalog: PackCatalog };

interface PackShopProps {
  /** Test seams; the app uses the shared instances. */
  service?: TieredPackService;
  collection?: SimulatedCollection;
}

function useSimulatedPulls(collection: SimulatedCollection, game: 'pokemon' | 'onepiece') {
  const cache = useRef<{ raw: string; pulls: SimulatedPull[] }>({ raw: '', pulls: [] });
  const subscribe = useCallback(
    (listener: () => void) => collection.subscribe(listener),
    [collection]
  );
  const snapshot = useCallback(() => {
    const pulls = collection.list(game);
    const raw = JSON.stringify(pulls.map((pull) => pull.key));
    if (raw !== cache.current.raw) cache.current = { raw, pulls };
    return cache.current.pulls;
  }, [collection, game]);
  return useSyncExternalStore(subscribe, snapshot);
}

export const PackShop: React.FC<PackShopProps> = ({
  service = tieredPackService,
  collection = simulatedCollection,
}) => {
  const { game, isOnePiece } = useGame();
  const [state, setState] = useState<CatalogState>(() => {
    const cached = service.cachedCatalog(game);
    return cached ? { status: 'ready', catalog: cached } : { status: 'loading' };
  });
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedPackId, setSelectedPackId] = useState<string | null>(null);
  const [boostedPacks, setBoostedPacks] = useState<Record<string, boolean>>({});
  const savedPulls = useSimulatedPulls(collection, game);

  // Load the catalog, and keep asking while the server warms its pool. The
  // request is bounded and is cancelled when the game changes or the page goes.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    const cached = service.cachedCatalog(game);
    setState(cached ? { status: 'ready', catalog: cached } : { status: 'loading' });

    const load = async () => {
      try {
        const catalog = await service.getCatalog(game, {
          signal: controller.signal,
          force: polls > 0,
        });
        if (controller.signal.aborted) return;
        setState({ status: 'ready', catalog });
        if (catalog.pool.status !== 'ready' && polls < WARMING_POLL_LIMIT) {
          polls += 1;
          timer = setTimeout(() => void load(), WARMING_POLL_MS);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const failure = error as PackRequestError;
        if (failure.kind === 'cancelled') return;
        setState((current) =>
          current.status === 'ready'
            ? current
            : { status: 'error', message: failure.message || 'The pack service did not answer.' }
        );
      }
    };
    void load();

    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [game, service, reloadKey]);

  useEffect(() => {
    void collection.refreshFromAccount(game);
  }, [collection, game]);

  // The history lives in this browser's storage and is cheap to read.
  const history = service.getHistory(game);

  const catalog = state.status === 'ready' ? state.catalog : null;
  const selectedPack: CatalogPack | null =
    catalog?.packs.find((pack) => pack.id === selectedPackId) ?? null;
  const pool = catalog?.pool ?? null;
  const totals = simulatedTotals(savedPulls);

  return (
    <div className="space-y-8">
      <PageHeader
        title={playMoneyPacksLabel(isOnePiece)}
        meta="Simulated · play money"
        description={`Open simulated packs with every pull rate shown up front. Nothing is bought or sold, and results are not a forecast.${
          isOnePiece
            ? ' Each bracket lands a One Piece card at its market price.'
            : ' Each bracket can land a raw card or a PSA 10 from the pool.'
        }`}
      />

      <PackModeNav />

      {history.packsOpened > 0 ? (
        <p className="text-[14px] text-ink-secondary">
          You’ve opened{' '}
          <span className="font-medium text-ink-primary">
            {history.packsOpened} simulated pack{history.packsOpened === 1 ? '' : 's'}
          </span>
          : <span className="font-mono tabular-nums">{formatCurrency(history.totalSpent)}</span> in
          play money for{' '}
          <span className="font-mono tabular-nums">{formatCurrency(history.totalValue)}</span> of
          pulls, a{' '}
          <span
            className={`font-mono tabular-nums ${history.totalProfit >= 0 ? 'text-gain' : 'text-loss'}`}
          >
            {formatCurrency(history.totalProfit, { signed: true })}
          </span>{' '}
          session.
        </p>
      ) : null}

      <section aria-labelledby="packs-title">
        <h2 id="packs-title" className="text-h2 mb-1">
          Packs
        </h2>

        {state.status === 'loading' ? <LoadingRows rows={5} label="Loading packs" /> : null}

        {state.status === 'error' ? (
          <ErrorState title="The pack shop didn’t load" onRetry={() => setReloadKey((n) => n + 1)}>
            {state.message} Packs are drawn on the server, so the shop needs it to answer.
          </ErrorState>
        ) : null}

        {catalog && pool ? (
          <>
            <p className="mb-4 max-w-[72ch] text-[12.5px] text-ink-muted" role="status">
              {pool.status === 'ready'
                ? `Odds and averages below are exact for today’s pool of ${(pool.cards ?? 0).toLocaleString('en-US')} cards.`
                : pool.status === 'warming'
                  ? `Getting the card pool ready${
                      pool.progress && pool.progress.total > 0
                        ? ` (${Math.min(99, Math.floor((pool.progress.done / pool.progress.total) * 100))}%)`
                        : ''
                    }. Listed chances are shown now; averages appear when it is done.`
                  : 'The card pool could not be built, so averages are unavailable. Listed chances are shown.'}
            </p>
            <ul className="grid grid-cols-1 gap-x-6 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
              {catalog.packs.map((pack) => {
                const boosted = !!boostedPacks[pack.id];
                const mode = pack.modes[boosted ? 'boosted' : 'normal'];
                const summary = packModeSummary(mode);
                const canOpen = mode.available !== false;
                return (
                  <li
                    key={pack.id}
                    className="flex flex-col rounded-lg border border-border-default bg-surface-raised"
                  >
                    {/* The pack itself: a foil wrapper with a crimp and a tier band. */}
                    <div className="relative overflow-hidden rounded-t-lg border-b border-border-default bg-surface-inset px-5 pb-4 pt-6">
                      <span
                        className={`absolute inset-x-0 top-0 h-1.5 ${TIER_BAND[pack.tier] ?? 'bg-ink-muted'}`}
                        aria-hidden
                      />
                      <span
                        className="absolute inset-x-0 top-1.5 h-2 bg-[repeating-linear-gradient(90deg,transparent_0_6px,var(--border-default)_6px_7px)] opacity-70"
                        aria-hidden
                      />
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="text-[22px] leading-tight">{pack.name}</h3>
                          <p className="text-[13px] text-ink-muted">{pack.description}</p>
                        </div>
                        <span className="shrink-0 rounded-full border border-border-strong px-2 py-0.5 text-[11.5px] text-ink-muted">
                          Simulated
                        </span>
                      </div>
                      <p className="mt-3 font-mono text-[28px] leading-none tabular-nums">
                        {formatCurrency(pack.priceCents / 100)}
                        <span className="ml-1.5 font-sans text-[12.5px] text-ink-muted">
                          play money · {pack.cardsPerPack} card{pack.cardsPerPack === 1 ? '' : 's'}
                        </span>
                      </p>
                    </div>

                    <div className="flex flex-1 flex-col gap-4 p-5">
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[12.5px]">
                        <div>
                          <dt className="text-ink-muted">Average pull</dt>
                          <dd className="font-mono tabular-nums">
                            {mode.expectedValueCents != null
                              ? formatCurrency(mode.expectedValueCents / 100)
                              : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Beats the price</dt>
                          <dd className="font-mono tabular-nums">
                            {mode.beatCostPercent != null
                              ? formatChance(mode.beatCostPercent)
                              : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Lowest pull</dt>
                          <dd className="font-mono tabular-nums">
                            {formatCurrency(summary.floorCents / 100)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Top pull</dt>
                          <dd className="font-mono tabular-nums">
                            {formatCurrency(summary.topCents / 100)}
                          </dd>
                        </div>
                      </dl>

                      <label
                        htmlFor={`boost-${pack.id}`}
                        className="flex cursor-pointer items-center justify-between gap-3 text-[13px]"
                      >
                        <span className="font-medium">
                          Boosted odds
                          <span
                            id={`boost-${pack.id}-hint`}
                            className="block text-[12px] font-normal text-ink-muted"
                          >
                            Same price, wider swings
                          </span>
                        </span>
                        <input
                          id={`boost-${pack.id}`}
                          type="checkbox"
                          role="switch"
                          aria-describedby={`boost-${pack.id}-hint`}
                          className="h-5 w-9 cursor-pointer accent-[var(--accent)]"
                          checked={boosted}
                          onChange={(e) =>
                            setBoostedPacks((prev) => ({ ...prev, [pack.id]: e.target.checked }))
                          }
                        />
                      </label>

                      <details className="group/odds border-t border-rule pt-3">
                        <summary className="flex cursor-pointer list-none items-center justify-between text-[13px] font-medium text-ink-secondary hover:text-ink-primary [&::-webkit-details-marker]:hidden">
                          All pull rates{boosted ? ' (boosted)' : ''}
                          {summary.emptyBrackets > 0 ? (
                            <span className="ml-2 mr-auto text-[12px] font-normal text-warn">
                              {summary.emptyBrackets} switched off
                            </span>
                          ) : null}
                          <ChevronDown
                            className="h-4 w-4 text-ink-muted transition-transform group-open/odds:rotate-180 motion-reduce:transition-none"
                            aria-hidden
                          />
                        </summary>
                        <PackOddsTable
                          className="mt-2"
                          mode={mode}
                          pool={pool}
                          slabs={catalog.slabs}
                          boosted={boosted}
                          packName={pack.name}
                        />
                      </details>

                      <button
                        type="button"
                        className="btn-primary mt-auto w-full justify-center"
                        disabled={!canOpen}
                        onClick={() => setSelectedPackId(pack.id)}
                      >
                        <Sparkles className="h-4 w-4" aria-hidden />
                        {boosted ? 'Open boosted pack' : 'Open pack'}
                      </button>
                      {!canOpen ? (
                        <p className="-mt-2 text-[12px] text-ink-muted">
                          No card in the pool fits this pack’s brackets right now.
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
      </section>

      {history.pulls.length > 0 ? (
        <section aria-labelledby="recent-openings" className="space-y-2">
          <h2 id="recent-openings" className="text-h2">
            Recent openings
          </h2>
          <table className="ledger ledger-tight">
            <caption className="sr-only">Recent simulated pack openings</caption>
            <thead>
              <tr>
                <th scope="col">Pull</th>
                <th scope="col" className="hidden sm:table-cell">
                  Pack
                </th>
                <th scope="col" className="num">
                  Value
                </th>
                <th scope="col" className="num">
                  Versus price
                </th>
              </tr>
            </thead>
            <tbody>
              {history.pulls.slice(0, 8).map((pull, index) => {
                const card = pull.cards[0];
                const theme = getPullTheme(pull);
                return (
                  <tr key={`${pull.openedAt}-${index}`}>
                    <th scope="row" className="text-left font-normal">
                      <span className="flex items-center gap-3">
                        <span className="w-8 shrink-0">
                          <CardArt card={card ?? { name: 'Pack pull' }} flat />
                        </span>
                        <span className="min-w-0">
                          <span className="block max-w-[40vw] truncate font-medium sm:max-w-none">
                            {card?.name ?? 'Pack pull'}
                          </span>
                          <span className="block text-[12px] text-ink-muted">
                            {theme.label}
                            <span className="sm:hidden"> · {pull.pack.name}</span>
                          </span>
                        </span>
                      </span>
                    </th>
                    <td className="hidden text-ink-secondary sm:table-cell">{pull.pack.name}</td>
                    <td className="num">{formatCurrency(pull.totalValue)}</td>
                    <td className={`num ${pull.profit >= 0 ? 'text-gain' : 'text-loss'}`}>
                      {formatCurrency(pull.profit, { signed: true })}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      <section aria-labelledby="simulated-collection" className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="simulated-collection" className="text-h2">
            Simulated collection
          </h2>
          {savedPulls.length > 0 ? (
            <button type="button" className="btn-ghost h-8" onClick={() => collection.clear(game)}>
              Clear
            </button>
          ) : null}
        </div>
        <p className="max-w-[72ch] text-[12.5px] text-ink-muted">
          Pulls you keep from simulated packs. They are stored apart from your vault and never count
          as owned cards, vault value or profit and loss.
        </p>
        {savedPulls.length === 0 ? (
          <EmptyState title="Nothing saved yet">
            Open a pack and choose “Save to simulated collection” on the result.
          </EmptyState>
        ) : (
          <>
            <p className="text-[13.5px] text-ink-secondary">
              <span className="font-mono tabular-nums">{totals.cards}</span> simulated{' '}
              {totals.cards === 1 ? 'pull' : 'pulls'} worth{' '}
              <span className="font-mono tabular-nums">
                {formatCurrency(totals.valueCents / 100)}
              </span>{' '}
              when pulled
              {totals.unpriced > 0 ? `, ${totals.unpriced} with no price` : ''}.
            </p>
            <table className="ledger ledger-tight">
              <caption className="sr-only">Simulated collection</caption>
              <thead>
                <tr>
                  <th scope="col">Card</th>
                  <th scope="col" className="hidden sm:table-cell">
                    From
                  </th>
                  <th scope="col" className="num">
                    Value when pulled
                  </th>
                  <th scope="col">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {savedPulls.slice(0, 60).map((pull) => (
                  <tr key={pull.key}>
                    <th scope="row" className="text-left font-normal">
                      <span className="flex items-center gap-3">
                        <span className="w-8 shrink-0">
                          <CardArt
                            card={{
                              id: pull.cardId,
                              name: pull.cardName,
                              images: pull.imageUrl ? { small: pull.imageUrl } : null,
                            }}
                            flat
                          />
                        </span>
                        <span className="min-w-0">
                          <span className="block max-w-[44vw] truncate font-medium sm:max-w-none">
                            {pull.cardName}
                          </span>
                          <span className="block text-[12px] text-ink-muted">
                            {pull.pullKind === 'slab'
                              ? `${pull.grader ?? 'PSA'} ${pull.grade ?? '10'} · simulated`
                              : 'Simulated'}
                            {pull.setName ? ` · ${pull.setName}` : ''}
                          </span>
                        </span>
                      </span>
                    </th>
                    <td className="hidden text-ink-secondary sm:table-cell">{pull.packName}</td>
                    <td className="num">
                      {pull.valueCents != null ? (
                        formatCurrency(pull.valueCents / 100)
                      ) : (
                        <span className="text-ink-muted">No price</span>
                      )}
                    </td>
                    <td className="w-10 text-right">
                      <button
                        type="button"
                        className="btn-icon"
                        aria-label={`Remove ${pull.cardName} from the simulated collection`}
                        onClick={() => collection.remove(pull.key)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {savedPulls.length > 60 ? (
              <p className="text-[12px] text-ink-muted">
                Showing the latest 60 of {savedPulls.length}.
              </p>
            ) : null}
          </>
        )}
      </section>

      <PackOpeningModal
        pack={selectedPack}
        catalog={catalog}
        isOpen={selectedPack != null}
        initialBoosted={selectedPack ? !!boostedPacks[selectedPack.id] : false}
        service={service}
        collection={collection}
        onClose={() => setSelectedPackId(null)}
      />
    </div>
  );
};
