import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import type { OnePieceSet } from '../../../types/onepiece';
import { setTrackerService, type SetListEntry } from '../../../services/setTrackerService';
import { setWishlistService } from '../../../services/setWishlistService';
import { onePieceApi } from '../../../services/onepieceApi';
import { useGame } from '../../../contexts/GameContext';
import { useVault } from '../../../hooks/useVault';
import { FilterChip } from '../../../components/layout/PageShell';
import { EmptyState, ErrorState, LoadingTiles } from '../../../components/exchange/States';
import {
  LANGUAGE_LABEL,
  buildArchive,
  buildOwnedIndex,
  parseArchiveFilters,
  type ArchiveEntry,
  type ArchiveSection,
  type ArchiveSetInput,
} from '../archive/archiveModel';
import { ERA_ALIASES } from '../eraTone';
import { SetPlate } from './SetPlate';
import { cn } from '@/lib/utils';

interface SetIndexProps {
  onSelectSet: (setId: string) => void;
}

const NO_SETS: ArchiveSetInput[] = [];

const PLATE_GRID =
  'grid grid-cols-2 gap-3 sm:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6';

/**
 * The set archive: every set filed under its era (One Piece: its product
 * line) by its own mark, newest first, with provenance for sets no era
 * claims and the language where the catalog records it. Pinned and started
 * sets come first and need nothing beyond the set list and your vault.
 */
export const SetIndex: React.FC<SetIndexProps> = ({ onSelectSet }) => {
  const { isPokemon, game } = useGame();
  const { cards: vault } = useVault();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseArchiveFilters((k) => params.get(k)), [params]);
  // The list remembers its game: after a switch the old game's sets are never filed under the new one.
  const [loaded, setLoaded] = useState<{ game: string; sets: ArchiveSetInput[] }>({
    game,
    sets: [],
  });
  const sets = loaded.game === game ? loaded.sets : NO_SETS;
  const [requestOut, setRequestOut] = useState(true);
  const isLoading = requestOut || loaded.game !== game;
  const [error, setError] = useState<string | null>(null);
  const [pinned, setPinned] = useState<ReadonlySet<string>>(
    () => new Set(setWishlistService.getPinnedSets())
  );
  const requestRef = useRef(0);

  const setParam = (k: string, v: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v && v !== 'all') next.set(k, v);
        else next.delete(k);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );

  const loadSets = useCallback(async () => {
    const request = ++requestRef.current;
    // A list requested before a game switch lands late: drop it.
    const stale = () => request !== requestRef.current;
    const forGame = isPokemon ? 'pokemon' : 'onepiece';
    setRequestOut(true);
    setError(null);
    try {
      const list: Array<SetListEntry | OnePieceSet> = isPokemon
        ? await setTrackerService.getSets()
        : await onePieceApi.getSets();
      if (stale()) return;
      setLoaded({ game: forGame, sets: list });
    } catch (e) {
      if (stale()) return;
      const msg = (e as Error).message || '';
      setError(
        /50[234]/.test(msg)
          ? 'The set catalog is temporarily unavailable.'
          : /fetch|network/i.test(msg)
            ? 'Could not reach the server. Check your connection.'
            : msg || 'The set catalog did not load.'
      );
    } finally {
      if (!stale()) setRequestOut(false);
    }
  }, [isPokemon]);

  useEffect(() => {
    void loadSets();
  }, [loadSets]);

  const owned = useMemo(() => buildOwnedIndex(vault, game), [vault, game]);
  const view = useMemo(
    () => buildArchive({ game, sets, owned, pinned, filters }),
    [game, sets, owned, pinned, filters]
  );

  const togglePin = (id: string) => {
    setWishlistService.togglePinnedSet(id);
    setPinned(new Set(setWishlistService.getPinnedSets()));
  };

  const plate = (e: ArchiveEntry, showProvenance = false) => (
    <SetPlate
      entry={e}
      href={`/sets/${encodeURIComponent(e.id)}`}
      onOpen={() => onSelectSet(e.id)}
      onTogglePin={() => togglePin(e.id)}
      showProvenance={showProvenance}
    />
  );

  const eraKeys = filters.era === 'all' ? null : (ERA_ALIASES[filters.era] ?? [filters.era]);
  const unfiltered = filters.show === 'all' && !filters.q.trim() && filters.era === 'all';
  const span =
    view.firstYear && view.lastYear && view.firstYear !== view.lastYear
      ? `${view.firstYear} to ${view.lastYear}`
      : null;
  const progressBasis = isPokemon
    ? 'Progress counts distinct card numbers on each set’s numbered checklist.'
    : 'One Piece totals count every print, parallels included.';

  return (
    <div className="space-y-6 pb-10">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <h1 className="font-display text-[28px] leading-tight text-ink-primary sm:text-[30px]">
            {isPokemon ? 'Set archive' : 'One Piece set archive'}
          </h1>
          <p className="mt-1 text-[13.5px] text-ink-secondary">
            {sets.length
              ? [
                  `${view.totalSets} set${view.totalSets === 1 ? '' : 's'}`,
                  span,
                  view.startedCount ? `you have started ${view.startedCount}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : isLoading
                ? 'Opening the archive'
                : ' '}
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:justify-end">
          <div className="relative w-full sm:w-72">
            <label htmlFor="set-q" className="sr-only">
              Search sets
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
              aria-hidden
            />
            <input
              id="set-q"
              type="search"
              value={filters.q}
              onChange={(e) => setParam('q', e.target.value)}
              placeholder={isPokemon ? 'Set name, code, year or language' : 'Set name or code'}
              className="input h-11 w-full pl-9"
            />
          </div>
          <FilterChip
            className="h-11 sm:h-9"
            active={filters.show === 'started'}
            onClick={() => setParam('show', filters.show === 'started' ? 'all' : 'started')}
          >
            Started{view.startedCount ? ` ${view.startedCount}` : ''}
          </FilterChip>
          <FilterChip
            className="h-11 sm:h-9"
            active={filters.show === 'pinned'}
            onClick={() => setParam('show', filters.show === 'pinned' ? 'all' : 'pinned')}
          >
            Pinned{view.pinnedCount ? ` ${view.pinnedCount}` : ''}
          </FilterChip>
          {view.languages.length > 1 ? (
            <div role="group" aria-label="Language" className="flex gap-2">
              {view.languages.map((l) => (
                <FilterChip
                  key={l}
                  className="h-11 sm:h-9"
                  active={filters.lang === l}
                  onClick={() => setParam('lang', filters.lang === l ? 'all' : l)}
                >
                  {LANGUAGE_LABEL[l]}
                </FilterChip>
              ))}
            </div>
          ) : null}
        </div>
      </header>

      {view.stops.length > 1 ? (
        <nav aria-label={isPokemon ? 'Eras' : 'Product lines'} className="-mx-1">
          <ol className="scrollbar-none flex snap-x gap-1 overflow-x-auto border-y border-rule-strong bg-surface-inset px-1 py-1">
            <li className="shrink-0 snap-start">
              <EraStop
                label={isPokemon ? 'All eras' : 'All sets'}
                detail={`${view.totalSets} set${view.totalSets === 1 ? '' : 's'}`}
                active={filters.era === 'all'}
                onClick={() => setParam('era', 'all')}
              />
            </li>
            {view.stops.map((s) => (
              <li key={s.key} className="shrink-0 snap-start">
                <EraStop
                  label={s.label}
                  detail={[s.years, `${s.count} set${s.count === 1 ? '' : 's'}`]
                    .filter(Boolean)
                    .join(' · ')}
                  started={s.started}
                  active={eraKeys?.includes(s.key) ?? false}
                  onClick={() => setParam('era', filters.era === s.key ? 'all' : s.key)}
                />
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      {unfiltered && view.shelf.length > 0 ? (
        <section aria-labelledby="sets-shelf-h" className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 id="sets-shelf-h" className="text-[17px] font-semibold text-ink-primary">
              Your sets
            </h2>
            <p className="text-[12.5px] text-ink-muted">
              Pinned first, then by progress from your vault on this device. {progressBasis}
            </p>
          </div>
          <ul className={PLATE_GRID}>
            {view.shelf.map((e) => (
              <li key={`shelf-${e.id}`}>{plate(e)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {isLoading && !sets.length ? (
        <LoadingTiles count={10} label="Loading the set archive" />
      ) : error && !sets.length ? (
        <ErrorState title="The set archive didn’t load" onRetry={() => void loadSets()}>
          {error}
        </ErrorState>
      ) : view.matchCount === 0 ? (
        <EmptyState
          title={sets.length ? 'No sets match' : 'The set catalog is empty'}
          action={
            sets.length && !unfiltered ? (
              <button
                type="button"
                className="btn-secondary h-11 px-4"
                onClick={() => setParams(new URLSearchParams(), { replace: true })}
              >
                Show every set
              </button>
            ) : undefined
          }
        >
          {!sets.length
            ? 'The catalog has not synced any sets yet.'
            : filters.show === 'started'
              ? 'You don’t hold a card from any set yet. Add cards to your vault and their sets appear here.'
              : filters.show === 'pinned'
                ? 'Pin a set with its star to keep it at the top of the archive.'
                : 'Try another name, code or era.'}
        </EmptyState>
      ) : (
        <div className="space-y-10">
          {view.sections.map((section) => (
            <ArchiveShelf key={section.key} section={section} plate={plate} />
          ))}
          {!unfiltered ? <p className="text-[12.5px] text-ink-muted">{progressBasis}</p> : null}
        </div>
      )}
    </div>
  );
};

function ArchiveShelf({
  section,
  plate,
}: {
  section: ArchiveSection;
  plate: (e: ArchiveEntry, showProvenance?: boolean) => React.ReactNode;
}) {
  const headingId = `set-shelf-${section.key}`;
  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-rule-strong pb-2">
        <h2 id={headingId} className="font-display text-[22px] leading-tight text-ink-primary">
          {section.label}
        </h2>
        <p className="font-mono text-[12.5px] tabular-nums text-ink-muted">
          {[
            section.years,
            `${section.entries.length} set${section.entries.length === 1 ? '' : 's'}`,
            section.started ? `${section.started} started` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      {section.groups ? (
        section.groups.map((g) => (
          <div key={g.key} className="space-y-3">
            <h3 className="text-[14px] font-semibold text-ink-secondary">
              {g.label}
              <span className="ml-2 font-mono text-[12px] font-normal text-ink-muted">
                {g.entries.length}
              </span>
            </h3>
            <ul className={PLATE_GRID}>
              {g.entries.map((e) => (
                <li key={e.id}>{plate(e)}</li>
              ))}
            </ul>
          </div>
        ))
      ) : (
        <ul className={PLATE_GRID}>
          {section.entries.map((e) => (
            <li key={e.id}>{plate(e)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EraStop({
  label,
  detail,
  started = 0,
  active,
  onClick,
}: {
  label: string;
  detail: string;
  started?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex min-h-11 flex-col items-start rounded-md px-3 py-1.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        active
          ? 'bg-surface-raised text-ink-primary shadow-[inset_0_0_0_1px_var(--rule-strong)]'
          : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
      )}
    >
      <span className="whitespace-nowrap text-[13.5px] font-medium">{label}</span>
      <span className="whitespace-nowrap font-mono text-[11.5px] tabular-nums text-ink-muted">
        {detail}
        {started ? ` · ${started} started` : ''}
      </span>
    </button>
  );
}
