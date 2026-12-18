import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Box, ChevronDown, Layers, Package, RotateCcw, X, Zap } from 'lucide-react';
import { PageHeader, PageShell } from '../../../components/layout/PageShell';
import { ErrorState, LoadingRows } from '../../../components/exchange/States';
import { useGame } from '../../../contexts/GameContext';
import { PackModeNav } from '../../packs/components/PackModeNav';
import { playMoneyPacksLabel, SET_SIMULATOR_LABEL } from '../../packs/packNav';
import { OddsRow, OpenedPack, PullCard, BoxSession, BulkOpenSession } from '../types';
import {
  getDefaultSetCode,
  onePiecePackService,
  OnePiecePackService,
  OpeningKind,
  SetOpening,
  SetSimError,
  sortPullsBestFirst,
} from '../services/onePiecePackService';
import { BOXES_PER_CASE, OnePieceSetOddsConfig } from '../data/setConfigs';
import { PackRevealModal } from './PackRevealModal';
import { BoxSessionModal } from './BoxSessionModal';
import { BulkOpenModal } from './BulkOpenModal';
import { PullsCollection } from './PullsCollection';
import { PullCardView } from './PullCardView';
import { SetChaseStrip } from './SetChaseStrip';
import { SpineBand } from '../../../components/exchange/PrintStrip';
import { formatCurrency } from '../../../utils/cardDisplay';
import { fanCardsForPack } from '../services/packOdds';

const SELECTED_SET_KEY = 'op_sim_selected_set';
/** After this long a rip says it is slow, so waiting is a choice. */
const SLOW_AFTER_MS = 2500;

type SetService = Pick<
  OnePiecePackService,
  'getOpenableSets' | 'getOdds' | 'createOpening' | 'resolveOpening' | 'savePulls'
>;

interface OpenPacksPageProps {
  /** Test seam; the app uses the shared instance. */
  service?: SetService;
}

type SetsState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; sets: OnePieceSetOddsConfig[] };

type OddsState =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; rows: OddsRow[]; chase: PullCard[] };

type RipState =
  | { status: 'idle' }
  | { status: 'loading'; opening: SetOpening; slow: boolean }
  | { status: 'failed'; opening: SetOpening; error: SetSimError };

function describeOpening(opening: SetOpening): string {
  if (opening.kind === 'pack') return `a ${opening.code} pack`;
  if (opening.kind === 'box') return `a ${opening.code} booster box`;
  return opening.boxCount === BOXES_PER_CASE
    ? `a ${opening.code} case`
    : `${opening.boxCount} ${opening.code} ${opening.boxCount === 1 ? 'box' : 'boxes'}`;
}

function asSimError(error: unknown): SetSimError {
  return error instanceof SetSimError
    ? error
    : new SetSimError('network', 'The simulator could not load its cards.');
}

function readSelectedSet(): string | null {
  try {
    return localStorage.getItem(SELECTED_SET_KEY);
  } catch {
    return null;
  }
}

/**
 * The One Piece set simulator only exists for One Piece. With Pokémon selected
 * the page says so and offers the switch, instead of running a One Piece
 * simulator under a Pokémon header.
 */
export const OpenPacksPage: React.FC<OpenPacksPageProps> = ({ service }) => {
  const { isOnePiece, setGame } = useGame();
  if (isOnePiece) return <SetSimulator service={service ?? onePiecePackService} />;
  return (
    <PageShell>
      <PageHeader
        title={SET_SIMULATOR_LABEL}
        meta="Simulated"
        description="Opens One Piece boosters, boxes and cases at community-estimated rates. It has no Pokémon sets."
      />
      <PackModeNav />
      <section
        aria-labelledby="set-sim-gate"
        className="max-w-[64ch] space-y-3 border-l-2 border-rule-strong py-1 pl-4"
      >
        <h2 id="set-sim-gate" className="text-h2">
          You have Pokémon selected
        </h2>
        <p className="text-[13.5px] text-ink-secondary">
          This simulator only opens One Piece sets, so it stays closed while Pokémon is the active
          game. Switch games to use it, or open Pokémon play-money packs instead.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-primary h-11 sm:h-9"
            onClick={() => setGame('onepiece')}
          >
            Switch to One Piece
          </button>
          <Link to="/packs" className="btn-secondary h-11 sm:h-9">
            {playMoneyPacksLabel(false)}
          </Link>
        </div>
      </section>
    </PageShell>
  );
};

const SetSimulator: React.FC<{ service: SetService }> = ({ service }) => {
  const [setsState, setSetsState] = useState<SetsState>({ status: 'loading' });
  const [setsReload, setSetsReload] = useState(0);
  const [selectedCode, setSelectedCode] = useState<string>('');
  const [oddsState, setOddsState] = useState<OddsState>({ status: 'idle' });
  const [oddsReload, setOddsReload] = useState(0);
  const [rip, setRip] = useState<RipState>({ status: 'idle' });
  const ripAbort = useRef<AbortController | null>(null);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [sessionPacks, setSessionPacks] = useState<OpenedPack[]>([]);
  const [boxSession, setBoxSession] = useState<BoxSession | null>(null);
  const [bulkSession, setBulkSession] = useState<BulkOpenSession | null>(null);
  const [packModalOpen, setPackModalOpen] = useState(false);
  const [boxModalOpen, setBoxModalOpen] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [pullsRefresh, setPullsRefresh] = useState(0);
  const [saveFailed, setSaveFailed] = useState(false);
  /** Session packs already in the simulated collection, so none is saved twice. */
  const [savedPackIds, setSavedPackIds] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedPack, setSelectedPack] = useState<OpenedPack | null>(null);
  const [bulkCount, setBulkCount] = useState(5);
  const [lastBulkCount, setLastBulkCount] = useState(5);

  const sets = useMemo(() => (setsState.status === 'ready' ? setsState.sets : []), [setsState]);
  const isOpening = rip.status === 'loading';

  useEffect(() => {
    const controller = new AbortController();
    setSetsState({ status: 'loading' });
    service.getOpenableSets({ signal: controller.signal }).then(
      (available) => {
        if (controller.signal.aborted) return;
        setSetsState({ status: 'ready', sets: available });
        const saved = readSelectedSet();
        const fallback = getDefaultSetCode();
        setSelectedCode(
          available.find((s) => s.code === saved)?.code ??
            available.find((s) => s.code === fallback)?.code ??
            available[0]?.code ??
            ''
        );
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setSetsState({ status: 'error', message: asSimError(error).message });
      }
    );
    return () => controller.abort();
  }, [service, setsReload]);

  const selectedSet = useMemo(
    () => sets.find((s) => s.code === selectedCode) ?? null,
    [sets, selectedCode]
  );

  useEffect(() => {
    if (!selectedCode) return;
    try {
      localStorage.setItem(SELECTED_SET_KEY, selectedCode);
    } catch {
      /* the choice is just not remembered */
    }
    const controller = new AbortController();
    setOddsState({ status: 'loading' });
    service.getOdds(selectedCode, { signal: controller.signal }).then(
      ({ rows, chase }) => {
        if (!controller.signal.aborted) setOddsState({ status: 'ready', rows, chase: chase ?? [] });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setOddsState({ status: 'error', message: asSimError(error).message });
      }
    );
    return () => controller.abort();
  }, [service, selectedCode, oddsReload]);

  /** Stop waiting on the rip in flight: its request and its timer both end here. */
  const dropRip = useCallback(() => {
    ripAbort.current?.abort();
    ripAbort.current = null;
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = null;
  }, []);

  // Leaving the page drops whatever rip is still waiting.
  useEffect(() => dropRip, [dropRip]);

  const runOpening = useCallback(
    async (opening: SetOpening) => {
      dropRip();
      const controller = new AbortController();
      ripAbort.current = controller;
      setRip({ status: 'loading', opening, slow: false });
      const timer = setTimeout(() => {
        if (!controller.signal.aborted) setRip({ status: 'loading', opening, slow: true });
      }, SLOW_AFTER_MS);
      slowTimer.current = timer;
      try {
        const result = await service.resolveOpening(opening, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.kind === 'pack') {
          setSelectedPack(result.pack);
          setSessionPacks((prev) => [result.pack, ...prev]);
          setPackModalOpen(true);
        } else if (result.kind === 'box') {
          setBoxSession(result.session);
          setSessionPacks((prev) => [...result.session.packs, ...prev]);
          setBoxModalOpen(true);
        } else {
          setBulkSession(result.session);
          setSessionPacks((prev) => [...result.session.boxes.flatMap((b) => b.packs), ...prev]);
          setBulkModalOpen(true);
        }
        setRip({ status: 'idle' });
      } catch (error) {
        if (controller.signal.aborted) return;
        setRip({ status: 'failed', opening, error: asSimError(error) });
      } finally {
        clearTimeout(timer);
        if (slowTimer.current === timer) slowTimer.current = null;
      }
    },
    [service, dropRip]
  );

  const startOpening = (kind: OpeningKind, boxCount = 1) => {
    if (!selectedCode || isOpening) return;
    if (kind === 'bulk') setLastBulkCount(boxCount);
    void runOpening(service.createOpening(kind, selectedCode, boxCount));
  };

  const cancelOpening = () => {
    dropRip();
    setRip({ status: 'idle' });
  };

  const handleSave = useCallback(
    (cards: PullCard[], code: string, setName: string): boolean => {
      if (cards.length === 0) return false;
      const saved = service.savePulls(cards, code, setName);
      setSaveFailed(!saved);
      if (saved) setPullsRefresh((n) => n + 1);
      return saved;
    },
    [service]
  );

  /** Save the cards of these packs; only a save the browser accepted marks them kept. */
  const saveOpenedPacks = useCallback(
    (packs: OpenedPack[], cards: PullCard[], code: string, setName: string): boolean => {
      const saved = handleSave(cards, code, setName);
      if (saved) {
        setSavedPackIds((prev) => {
          const next = new Set(prev);
          packs.forEach((p) => next.add(p.id));
          return next;
        });
      }
      return saved;
    },
    [handleSave]
  );

  const unsavedPacks = useMemo(
    () => sessionPacks.filter((p) => !savedPackIds.has(p.id)),
    [sessionPacks, savedPackIds]
  );

  const sessionCards = useMemo(
    () => sortPullsBestFirst(sessionPacks.flatMap((p) => fanCardsForPack(p))),
    [sessionPacks]
  );
  const sessionUnique = useMemo(() => {
    const counts = new Map<string, { card: PullCard; count: number }>();
    for (const card of sessionCards) {
      const entry = counts.get(card.id);
      if (entry) entry.count += 1;
      else counts.set(card.id, { card, count: 1 });
    }
    return [...counts.values()];
  }, [sessionCards]);
  // Only priced cards count toward the value; unpriced ones are reported, not zeroed.
  const sessionValue = useMemo(() => {
    let sum = 0;
    let unpriced = 0;
    for (const c of sessionCards) {
      if (c.marketPrice != null && Number.isFinite(c.marketPrice) && c.marketPrice > 0)
        sum += c.marketPrice;
      else unpriced += 1;
    }
    return { sum, unpriced };
  }, [sessionCards]);

  return (
    <PageShell>
      <PageHeader
        title={SET_SIMULATOR_LABEL}
        meta="Simulated"
        description="Pick a set and open a pack, box or case at community-estimated rates for that set. Pulls you keep go to a simulated collection, separate from your vault."
      />

      <PackModeNav />

      {setsState.status === 'loading' ? <LoadingRows rows={3} label="Loading sets" /> : null}

      {setsState.status === 'error' ? (
        <ErrorState title="The set list didn’t load" onRetry={() => setSetsReload((n) => n + 1)}>
          {setsState.message}
        </ErrorState>
      ) : null}

      {setsState.status === 'ready' && sets.length === 0 ? (
        <ErrorState
          title="No One Piece sets are available"
          onRetry={() => setSetsReload((n) => n + 1)}
        >
          The catalog returned no sets this simulator can open.
        </ErrorState>
      ) : null}

      {sets.length > 0 ? (
        <>
          {/* Set selector */}
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="op-set-select" className="text-[13px] font-medium">
              Set
            </label>
            {/* Selects carry the app's own caret, so none is drawn here. */}
            <select
              id="op-set-select"
              value={selectedCode}
              onChange={(e) => setSelectedCode(e.target.value)}
              disabled={isOpening}
              className="input h-11 w-auto min-w-[15rem] cursor-pointer pr-10 sm:h-10"
            >
              {sets.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} · {s.name}
                </option>
              ))}
            </select>
          </div>

          {/* What to open */}
          <section aria-labelledby="open-title" className="space-y-4 pb-5">
            {selectedSet ? (
              <SpineBand
                code={selectedSet.code}
                name={selectedSet.name}
                game="One Piece Card Game"
              />
            ) : null}
            <div>
              <h2 id="open-title" className={selectedSet ? 'sr-only' : 'text-h2'}>
                {selectedSet ? `${selectedSet.code} · ${selectedSet.name}` : 'Pick a set to begin'}
              </h2>
              <p className="max-w-[72ch] text-[13px] text-ink-muted">
                One pack holds 12 cards; a booster box is {selectedSet?.boxPacks ?? 24} packs. Rates
                are community estimates from large case openings. Bandai publishes none, so treat
                them as a best guess, not official odds.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => startOpening('pack')}
                disabled={isOpening || !selectedSet}
                className="btn-primary h-11 sm:h-9"
              >
                <Package className="h-4 w-4" aria-hidden />
                Open a pack
              </button>
              <button
                type="button"
                onClick={() => startOpening('box')}
                disabled={isOpening || !selectedSet}
                className="btn-secondary h-11 sm:h-9"
              >
                <Box className="h-4 w-4" aria-hidden />
                Open a booster box
              </button>
              <button
                type="button"
                onClick={() => startOpening('bulk', BOXES_PER_CASE)}
                disabled={isOpening || !selectedSet}
                className="btn-secondary h-11 sm:h-9"
              >
                <Layers className="h-4 w-4" aria-hidden />
                Open a case ({BOXES_PER_CASE} boxes)
              </button>
              <span className="inline-flex items-center gap-1.5">
                <label htmlFor="bulk-box-count" className="sr-only">
                  Boxes to open at once
                </label>
                <select
                  id="bulk-box-count"
                  value={bulkCount}
                  onChange={(e) => setBulkCount(Number(e.target.value))}
                  disabled={isOpening || !selectedSet}
                  className="input h-11 w-auto sm:h-10"
                >
                  {[1, 3, 5, 10, 12, 24].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? 'box' : 'boxes'}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => startOpening('bulk', bulkCount)}
                  disabled={isOpening || !selectedSet}
                  className="btn-ghost h-11 sm:h-9"
                >
                  <Zap className="h-4 w-4" aria-hidden />
                  Open all at once
                </button>
              </span>
            </div>

            {oddsState.status === 'ready' && selectedSet ? (
              <SetChaseStrip
                cards={oddsState.chase}
                setLabel={`${selectedSet.code} ${selectedSet.name}`}
                className="max-w-[38rem] pt-2"
              />
            ) : null}

            {rip.status === 'loading' ? (
              <div className="flex flex-wrap items-center gap-3" role="status" aria-live="polite">
                <span
                  className="h-4 w-4 animate-spin rounded-full border-2 border-border-default border-t-accent motion-reduce:animate-none"
                  aria-hidden
                />
                <span className="text-[13.5px] text-ink-secondary">
                  Opening {describeOpening(rip.opening)}…
                  {rip.slow ? ' The card list is taking longer than usual.' : ''}
                </span>
                <button type="button" className="btn-ghost h-11 sm:h-8" onClick={cancelOpening}>
                  <X className="h-4 w-4" aria-hidden />
                  Cancel
                </button>
              </div>
            ) : null}

            {rip.status === 'failed' ? (
              <div role="alert" className="max-w-[64ch] space-y-2 border-l-2 border-loss py-1 pl-3">
                <p className="text-[14px] font-medium text-ink-primary">
                  Couldn’t open {describeOpening(rip.opening)}
                </p>
                <p className="text-[13px] text-ink-secondary">
                  {rip.error.message}
                  {rip.error.retryable
                    ? ' Trying again opens the same packs; nothing is rolled a second time.'
                    : ''}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {rip.error.retryable ? (
                    <button
                      type="button"
                      className="btn-primary h-11 sm:h-9"
                      onClick={() => void runOpening(rip.opening)}
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden />
                      Try again
                    </button>
                  ) : null}
                  <button type="button" className="btn-ghost h-11 sm:h-9" onClick={cancelOpening}>
                    Dismiss
                  </button>
                </div>
              </div>
            ) : null}

            <p className="text-[12px] text-ink-muted">
              Cases and bulk opens skip the pack-by-pack reveal and go straight to the hits.
            </p>
          </section>

          {/* Odds disclosure */}
          <details className="group/odds border-b border-rule">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-3 [&::-webkit-details-marker]:hidden">
              <span className="text-[14px] font-medium">
                All pull rates
                {selectedSet && (
                  <span className="ml-2 text-xs font-medium text-ink-muted">
                    {selectedSet.code} — {selectedSet.name} · community estimates
                  </span>
                )}
              </span>
              <ChevronDown
                className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open/odds:rotate-180 motion-reduce:transition-none"
                aria-hidden
              />
            </summary>
            <div className="border-t border-border-subtle py-4">
              {oddsState.status === 'loading' || oddsState.status === 'idle' ? (
                <LoadingRows rows={4} label="Loading pull rates" />
              ) : null}
              {oddsState.status === 'error' ? (
                <ErrorState
                  title="The pull rates didn’t load"
                  onRetry={() => setOddsReload((n) => n + 1)}
                >
                  {oddsState.message} Rates depend on which cards the set has, so none are shown
                  until its card list loads.
                </ErrorState>
              ) : null}
              {oddsState.status === 'ready' ? (
                <div className="overflow-x-auto">
                  <table className="ledger ledger-tight min-w-[36rem]">
                    <caption className="sr-only">
                      Pull rates{selectedSet ? ` for ${selectedSet.code}` : ''}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Rarity</th>
                        <th scope="col" className="num">
                          Per pack
                        </th>
                        <th scope="col" className="num">
                          Per box
                        </th>
                        <th scope="col" className="num">
                          Per case (12 boxes)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {oddsState.rows.map((row) => (
                        <tr key={row.label}>
                          <th scope="row" className="text-left font-normal">
                            <span className="font-medium text-ink-primary">{row.label}</span>
                            {row.note ? (
                              <span className="block text-[12px] text-ink-muted">{row.note}</span>
                            ) : null}
                          </th>
                          <td className="num">
                            {row.perPack === null ? '—' : `${row.perPack.toFixed(2)}%`}
                          </td>
                          <td className="num">{row.perBox ?? '—'}</td>
                          <td className="num">{row.perCase ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              <p className="mt-4 max-w-[72ch] text-[12.5px] leading-relaxed text-ink-muted">
                Simulated odds based on community pull-rate estimates compiled from large sample
                openings. Bandai publishes no official rates. Every roll uses exactly these
                probabilities; booster boxes are case-mapped so box-level averages hold. This
                fan-made simulator is not affiliated with or endorsed by Bandai, Shueisha or Toei
                Animation.
              </p>
            </div>
          </details>
        </>
      ) : null}

      {/* Session pulls */}
      {sessionPacks.length > 0 && (
        <section aria-labelledby="session-pulls-title" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h3 id="session-pulls-title" className="text-h2">
                Your pulled cards
              </h3>
              <span className="rounded-md border border-border-subtle bg-surface-hover px-1.5 py-0.5 text-[11.5px] font-medium text-ink-muted">
                This session
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <span className="whitespace-nowrap tabular-nums text-ink-muted">
                {sessionCards.length} cards
              </span>
              <span className="whitespace-nowrap tabular-nums text-ink-secondary">
                {formatCurrency(sessionValue.sum)} market
                {sessionValue.unpriced ? (
                  <span className="text-ink-muted"> · {sessionValue.unpriced} unpriced</span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => {
                  const byCode = new Map<
                    string,
                    { packs: OpenedPack[]; cards: PullCard[]; setName: string }
                  >();
                  unsavedPacks.forEach((p) => {
                    const entry = byCode.get(p.code) ?? {
                      packs: [],
                      cards: [],
                      setName: p.setName,
                    };
                    entry.packs.push(p);
                    entry.cards.push(...fanCardsForPack(p));
                    byCode.set(p.code, entry);
                  });
                  byCode.forEach(({ packs, cards, setName }, code) => {
                    saveOpenedPacks(packs, cards, code, setName);
                  });
                }}
                disabled={unsavedPacks.length === 0}
                className="btn-secondary h-11 sm:h-9"
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden />
                {unsavedPacks.length === 0
                  ? 'All session pulls saved'
                  : 'Save all to simulated collection'}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
            {sessionUnique.slice(0, 48).map(({ card, count }) => (
              <PullCardView key={card.id} card={card} count={count} />
            ))}
          </div>
          {sessionUnique.length > 48 && (
            <p className="text-xs text-ink-muted">
              Showing the first 48 of {sessionUnique.length} unique session cards.
            </p>
          )}
        </section>
      )}

      {/* Simulated collection */}
      <section aria-labelledby="collection-title" className="space-y-4">
        <div>
          <div className="flex items-center gap-2">
            <h3 id="collection-title" className="text-h2">
              Simulated collection
            </h3>
            <span className="rounded-md border border-border-subtle bg-surface-hover px-1.5 py-0.5 text-[11.5px] font-medium text-ink-muted">
              This browser
            </span>
          </div>
          <p className="mt-1 max-w-[72ch] text-[12.5px] text-ink-muted">
            Pulls you keep from simulated packs. They are stored apart from your vault and never
            count as owned cards, vault value or profit and loss.
          </p>
          {saveFailed ? (
            <p role="alert" className="mt-1 text-[12.5px] text-loss">
              This browser refused the save, so those pulls were not kept.
            </p>
          ) : null}
        </div>
        <PullsCollection refreshKey={pullsRefresh} />
      </section>

      <section
        aria-labelledby="about-sim"
        className="max-w-[72ch] space-y-2 text-[13px] text-ink-secondary"
      >
        <h2 id="about-sim" className="text-h3">
          About this simulator
        </h2>
        <p>
          Pick a supported set, open one virtual pack or a 24-pack booster box, reveal the cards,
          then save pulls to your simulated collection. Booster boxes are case-mapped so box-level
          hits stay realistic.
        </p>
        <p>
          English packs are 7C + 3UC + 1R + 1 hit (EB: 10C). Chase treatments are split out of base
          SEC: Super Alt Art ≈ manga (about 1 in 5 cases), Red Super Alt Art ≈ 1 in 200 boxes. Base
          SEC stays about ⅔ per box.
        </p>
        <p className="text-ink-muted">
          Fan-made and unofficial. Rates are community estimates (OP.LOG and case openings), not
          real pull data. For fun and collecting practice only.
        </p>
      </section>

      <PackRevealModal
        pack={selectedPack}
        isOpen={packModalOpen}
        onClose={() => setPackModalOpen(false)}
        onSave={(cards, code, setName) =>
          saveOpenedPacks(selectedPack ? [selectedPack] : [], cards, code, setName)
        }
        onOpenAnother={() => {
          setPackModalOpen(false);
          startOpening('pack');
        }}
      />
      <BoxSessionModal
        session={boxSession}
        isOpen={boxModalOpen}
        onClose={() => setBoxModalOpen(false)}
        onSave={(cards, code, setName) =>
          saveOpenedPacks(boxSession?.packs ?? [], cards, code, setName)
        }
      />
      <BulkOpenModal
        session={bulkSession}
        isOpen={bulkModalOpen}
        onClose={() => setBulkModalOpen(false)}
        onSave={(cards, code, setName) =>
          saveOpenedPacks(bulkSession?.boxes.flatMap((b) => b.packs) ?? [], cards, code, setName)
        }
        onRipAgain={() => {
          setBulkModalOpen(false);
          startOpening('bulk', lastBulkCount);
        }}
      />
    </PageShell>
  );
};
