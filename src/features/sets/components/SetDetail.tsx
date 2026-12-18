import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, Download, Heart, Plus } from 'lucide-react';
import { AddToVaultModal } from '../../vault/components/AddToVaultModal';
import {
  setTrackerService,
  type SetSlotQuote,
  type SetTrackerCard,
} from '../../../services/setTrackerService';
import { setWishlistService } from '../../../services/setWishlistService';
import { vaultService } from '../../../services/vaultService';
import { onePieceApi } from '../../../services/onepieceApi';
import type { OnePieceCard } from '../../../types/onepiece';
import type { PokemonSet, VaultCard } from '../../../types/pokemon';
import { useGame } from '../../../contexts/GameContext';
import { useCardModal } from '../../../contexts/CardModalContext';
import { sortSetRows, type SetCardSort } from '../../../utils/setCardSort';
import { formatReleaseYear } from '../../../utils/setEra';
import { CardArt } from '../../../components/exchange/CardArt';
import { Basis, Price, Unavailable } from '../../../components/exchange/Price';
import { CardRow, CardRowList, type CardRowItem } from '../../../components/exchange/CardRow';
import { cardPath } from '../../../components/exchange/paths';
import { SetLogo } from './SetLogo';
import { ScopeControl } from './ScopeControl';
import { ScopeHistory } from './ScopeHistory';
import { MissingPanel } from './MissingPanel';
import { cn } from '@/lib/utils';
import { motion, useReducedMotion } from 'motion/react';
import { HolographicCard } from '../../../components/collectible/HolographicCard';
import { finishOf } from '../../../components/collectible/finish';
import { tone } from '../eraTone';
import {
  MASTER_SCOPE,
  availableRarities,
  centsToDollars,
  parseScope,
  scopeLabel,
  scopeToParams,
  summarizeScope,
  totalsOf,
  type ScopeSummary,
  type SetScope,
  type SlotRole,
  type SlotStatus,
} from '../scope/setScope';
import { foldLotFinishes, lotsFromVault } from '../scope/holdings';
import {
  buildOnePieceSlotViews,
  buildPokemonSlotViews,
  scopePriceSource,
  slotDisplayName,
  wishKey,
  type SetSlotView,
} from '../scope/setView';
import { moneyText, slotCard, wantedLine } from '../scope/handoff';
import { scopeCsv, scopeExportFilename, scopeExportRows } from '../scope/scopeExport';

interface SetDetailProps {
  setId: string;
  onBack: () => void;
}

type Show = 'all' | 'owned' | 'missing' | 'wishlist';
type Layout = 'grid' | 'list';

const SORT_LABEL: Record<SetCardSort, string> = {
  number: 'Card number',
  'price-high': 'Price, high to low',
  'price-low': 'Price, low to high',
  name: 'Name',
  rarity: 'Rarity',
};

const SCOPE_PARAMS = ['scope', 'parts', 'rarity'];

function priceOf(c: SetTrackerCard): number | null {
  return c.marketPrice != null && c.marketPrice > 0 ? c.marketPrice : null;
}

function slotPrice(status: SlotStatus): number | null {
  return status.slot.priceCents != null ? centsToDollars(status.slot.priceCents) : null;
}

function downloadCsv(name: string, rows: string[][]) {
  // The byte-order mark lets spreadsheets read Japanese and accented names as UTF-8.
  const url = URL.createObjectURL(
    new Blob(['\uFEFF', scopeCsv(rows)], { type: 'text/csv;charset=utf-8' })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Set detail: a checklist first. One scope decides which slots count, and
 * progress, value, your part, cost to complete, history, the checklist and
 * the export are all computed over those same slots.
 */
export const SetDetail: React.FC<SetDetailProps> = ({ setId, onBack }) => {
  const { isOnePiece, game } = useGame();
  const { openCard } = useCardModal();
  const [params, setParams] = useSearchParams();
  const show = (['all', 'owned', 'missing', 'wishlist'].find((s) => s === params.get('show')) ??
    'all') as Show;
  const sort = (Object.keys(SORT_LABEL).find((s) => s === params.get('sort')) ??
    'number') as SetCardSort;
  const layout: Layout = params.get('view') === 'list' ? 'list' : 'grid';
  // A hand-off (rarest gaps, a budget plan) opens the checklist on exact slots.
  const pickJoined = params.getAll('pick').join('\n');
  const picked = useMemo(() => new Set(pickJoined ? pickJoined.split('\n') : []), [pickJoined]);
  const pickedWhat = params.get('picked');
  const scopeKey = SCOPE_PARAMS.map((k) => params.get(k) ?? '').join('|');
  const scope = useMemo(() => {
    const [kind, parts, rarity] = scopeKey.split('|');
    const values: Record<string, string> = { scope: kind, parts, rarity };
    return parseScope((k) => values[k] || null);
  }, [scopeKey]);

  const [meta, setMeta] = useState<PokemonSet | null>(null);
  const [cards, setCards] = useState<SetTrackerCard[]>([]);
  const [wish, setWish] = useState<Set<string>>(() => setWishlistService.getWishlistForSet(setId));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<SetSlotView | null>(null);
  // The vault lives in localStorage with no change signal; it is read again on every reload.
  const [vaultEntries, setVaultEntries] = useState<VaultCard[]>(() =>
    vaultService.getVaultCards(game)
  );

  const setParam = (k: string, v: string, fallback: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v === fallback) next.delete(k);
        else next.set(k, v);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );

  const setScope = (nextScope: SetScope) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of SCOPE_PARAMS) next.delete(k);
        for (const [k, v] of Object.entries(scopeToParams(nextScope))) next.set(k, v);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );

  const requestRef = useRef(0);
  const shownKeyRef = useRef<string | null>(null);
  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    const key = `${game}|${setId}`;
    if (shownKeyRef.current !== key) {
      // Another set or game: never show the previous one's cards while this one loads.
      shownKeyRef.current = key;
      setCards([]);
      setMeta(null);
    }
    const stale = () => request !== requestRef.current;
    setLoading(true);
    setError(null);
    try {
      setWish(setWishlistService.getWishlistForSet(setId));
      if (isOnePiece) {
        const op = await onePieceApi.getSetCards(setId);
        if (stale()) return;
        setCards(op as unknown as SetTrackerCard[]);
        setMeta(null);
      } else {
        const res = await setTrackerService.getSetCards(setId);
        if (stale()) return;
        setMeta(res.set);
        setCards(res.cards);
      }
      setVaultEntries(vaultService.getVaultCards(game));
    } catch (e) {
      if (stale()) return;
      setError((e as Error).message || 'This set did not load.');
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [setId, isOnePiece, game]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const { views, basis } = useMemo(
    () =>
      isOnePiece
        ? buildOnePieceSlotViews(cards as unknown as OnePieceCard[])
        : buildPokemonSlotViews(cards),
    [cards, isOnePiece]
  );
  const slots = useMemo(() => views.map((v) => v.slot), [views]);
  const viewBySlot = useMemo(() => new Map(views.map((v) => [v.slot.slotId, v])), [views]);

  const setName = meta?.name || cards[0]?.set?.name || (isOnePiece ? setId.toUpperCase() : setId);
  const catalogSetId = meta?.id || cards[0]?.set?.id || setId;
  const lots = useMemo(() => {
    const primaryIds = new Set(slots.filter((s) => s.role === 'primary').map((s) => s.cardId));
    return foldLotFinishes(
      lotsFromVault(vaultEntries, cards, { id: catalogSetId, name: setName }, primaryIds),
      slots
    );
  }, [slots, cards, vaultEntries, catalogSetId, setName]);

  const summary = useMemo(() => summarizeScope(slots, lots, scope), [slots, lots, scope]);
  // Named only when every priced slot of the scope was quoted from the same feed.
  const priceSource = useMemo(
    () => scopePriceSource(summary.statuses, viewBySlot),
    [summary.statuses, viewBySlot]
  );
  const everything = useMemo(() => summarizeScope(slots, lots, MASTER_SCOPE), [slots, lots]);
  const roleCounts = useMemo(() => {
    const counts: Partial<Record<SlotRole, number>> = {};
    for (const s of slots) counts[s.role] = (counts[s.role] ?? 0) + 1;
    return counts;
  }, [slots]);
  const rarities = useMemo(() => availableRarities(slots), [slots]);
  // Cards with a copy in any finish, for the album cover's chase cards.
  const heldCardIds = useMemo(
    () => new Set(everything.statuses.filter((s) => s.owned).map((s) => s.slot.cardId)),
    [everything]
  );

  const label = scopeLabel(scope);
  const wanted = useMemo(
    () => totalsOf(summary.statuses.filter((s) => wish.has(wishKey(s.slot)))),
    [summary.statuses, wish]
  );
  const counts = useMemo(
    () => ({
      all: summary.required,
      owned: summary.owned,
      missing: summary.missing,
      wishlist: wanted.required,
    }),
    [summary, wanted]
  );

  const cardOf = useCallback((s: SlotStatus) => viewBySlot.get(s.slot.slotId)!.card, [viewBySlot]);
  const ordered = useMemo(
    () => sortSetRows(summary.statuses, 'number', cardOf, slotPrice),
    [summary.statuses, cardOf]
  );
  const visible = useMemo(() => {
    if (picked.size > 0) {
      return sortSetRows(
        summary.statuses.filter((s) => picked.has(s.slot.slotId)),
        sort,
        cardOf,
        slotPrice
      );
    }
    const list = summary.statuses.filter((s) =>
      show === 'owned'
        ? s.owned
        : show === 'missing'
          ? !s.owned
          : show === 'wishlist'
            ? wish.has(wishKey(s.slot))
            : true
    );
    return sortSetRows(list, sort, cardOf, slotPrice);
  }, [summary.statuses, show, sort, wish, cardOf, picked]);

  const toggleWish = (key: string) => {
    setWishlistService.toggleWishlist(setId, key);
    setWish(setWishlistService.getWishlistForSet(setId));
  };

  const open = (view: SetSlotView) => openCard(slotCard(view));
  const year = meta ? formatReleaseYear(meta.releaseDate) : undefined;

  const exportCsv = (onlyMissing: boolean) => {
    const statuses = onlyMissing
      ? sortSetRows(
          ordered.filter((s) => !s.owned),
          'price-low',
          cardOf,
          slotPrice
        )
      : ordered;
    downloadCsv(
      scopeExportFilename(setName, scope, onlyMissing),
      scopeExportRows({ summary, statuses, viewBySlot, wished: wish })
    );
  };

  const clearPicked = (next: URLSearchParams) => {
    next.delete('pick');
    next.delete('picked');
  };

  /** Bring the checklist into view and put keyboard focus on its heading. */
  const toChecklist = () => {
    const heading = document.getElementById('list-h');
    if (!heading) return;
    if (typeof heading.scrollIntoView === 'function') heading.scrollIntoView({ block: 'start' });
    heading.focus({ preventScroll: true });
  };

  const showMissing = () => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        clearPicked(next);
        next.set('show', 'missing');
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
    toChecklist();
  };

  const showSlots = (slotIds: string[], what: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        clearPicked(next);
        next.delete('show');
        for (const id of slotIds) next.append('pick', id);
        next.set('picked', what);
        return next;
      },
      { replace: false, preventScrollReset: true }
    );
    toChecklist();
  };

  const showAllAgain = () => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        clearPicked(next);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
    // The control that was pressed goes away; focus stays on the checklist it led back to.
    document.getElementById('list-h')?.focus({ preventScroll: true });
  };

  if (loading && cards.length === 0) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="skeleton h-10 w-1/2 rounded" />
        <div className="skeleton h-24 rounded" />
        <div className="grid grid-cols-3 gap-4 sm:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="skeleton aspect-[63/88] rounded-md" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-4">
        <BackLink onBack={onBack} />
        <Unavailable title="This set did not load">
          {error}{' '}
          <button
            type="button"
            onClick={() => void reload()}
            className="text-accent hover:underline"
          >
            Try again
          </button>
        </Unavailable>
      </div>
    );
  }

  if (!loading && cards.length === 0) {
    // A set code this game's catalog does not hold (often a set page left open across a
    // game switch): say so, rather than drawing an empty set as complete.
    const gameName = isOnePiece ? 'One Piece' : 'Pokémon';
    return (
      <div className="space-y-4">
        <BackLink onBack={onBack} />
        <Unavailable
          title={`The ${gameName} catalog has no cards for ${setId.toUpperCase()}`}
          action={
            <button
              type="button"
              onClick={onBack}
              className="btn-secondary h-11 sm:h-9"
            >{`See all ${gameName} sets`}</button>
          }
        >
          {`If ${setId.toUpperCase()} belongs to the other game, switch the game at the top of the page.`}
        </Unavailable>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <BackLink onBack={onBack} />
        <SetAlbumCover
          name={setName}
          meta={meta}
          year={year}
          cards={cards}
          heldCardIds={heldCardIds}
          owned={summary.owned}
          total={summary.required}
          scopeText={label}
          catalogCards={cards.length}
          wished={counts.wishlist}
          isOnePiece={isOnePiece}
          onOpen={(c) => {
            const view = views.find((v) => v.slot.cardId === c.id);
            if (view) open(view);
          }}
        />
      </div>

      <div>
        <ScopeControl
          scope={scope}
          summary={summary}
          roleCounts={roleCounts}
          rarities={rarities}
          onChange={setScope}
          unit={isOnePiece ? 'print' : 'finish'}
        />
        {basis === 'prices' && (roleCounts.reverse ?? 0) > 0 ? (
          <p className="mt-2 text-meta text-ink-muted">
            This server did not send a finish list for the set, so a reverse holo is counted only
            where it has a price.
          </p>
        ) : null}
      </div>

      <ScopeFigures summary={summary} label={label} priceSource={priceSource} />

      <ScopeHistory setId={catalogSetId} setName={setName} game={game} summary={summary} />

      <MissingPanel
        setId={catalogSetId}
        setName={setName}
        game={game}
        summary={summary}
        slots={slots}
        lots={lots}
        orderedStatuses={ordered}
        viewBySlot={viewBySlot}
        wished={wish}
        onShowMissing={showMissing}
        onWantAll={(keys) => {
          setWishlistService.addMany(setId, keys);
          setWish(setWishlistService.getWishlistForSet(setId));
        }}
        onExportMissing={() => exportCsv(true)}
        onOpen={open}
        onShowSlots={showSlots}
      />

      <section aria-labelledby="list-h">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-rule-strong pb-2">
          <div>
            <h2 id="list-h" tabIndex={-1} className="scroll-mt-24 text-h2">
              Checklist
            </h2>
            <p className="mt-0.5 text-meta text-ink-muted">
              {label}: {summary.owned} of {summary.required} owned
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="set-sort" className="sr-only">
              Sort
            </label>
            <select
              id="set-sort"
              value={sort}
              onChange={(e) => setParam('sort', e.target.value, 'number')}
              className="input h-11 w-auto text-[13px] sm:h-9"
            >
              {(Object.keys(SORT_LABEL) as SetCardSort[]).map((s) => (
                <option key={s} value={s}>
                  {SORT_LABEL[s]}
                </option>
              ))}
            </select>
            <div className="segmented" role="radiogroup" aria-label="Layout">
              {(['grid', 'list'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={layout === v}
                  onClick={() => setParam('view', v, 'grid')}
                >
                  {v === 'grid' ? 'Grid' : 'List'}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => exportCsv(show === 'missing')}
              className="btn-ghost h-11 sm:h-9"
              title={`${label}, with its totals`}
            >
              <Download className="h-4 w-4" aria-hidden />
              {show === 'missing' ? 'Export missing' : 'Export CSV'}
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Show">
          {(['all', 'owned', 'missing', 'wishlist'] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={picked.size === 0 && show === s}
              onClick={() =>
                setParams(
                  (prev) => {
                    const next = new URLSearchParams(prev);
                    clearPicked(next);
                    if (s === 'all') next.delete('show');
                    else next.set('show', s);
                    return next;
                  },
                  { replace: true, preventScrollReset: true }
                )
              }
              className={cn(
                // filter-chip: 44 px tall on a phone or touch screen, compact with a mouse.
                'filter-chip h-8 rounded-full border px-3 text-[13px] font-medium',
                picked.size === 0 && show === s
                  ? 'border-ink-primary bg-ink-primary text-surface-base'
                  : 'border-border-strong text-ink-secondary hover:text-ink-primary'
              )}
            >
              {s === 'all'
                ? 'All'
                : s === 'owned'
                  ? 'Owned'
                  : s === 'missing'
                    ? 'Missing'
                    : 'Wanted'}
              <span className="ml-1.5 font-mono text-[12px] opacity-80">{counts[s]}</span>
            </button>
          ))}
        </div>

        {picked.size > 0 ? (
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-ink-secondary">
            <span>
              Showing {visible.length} chosen {visible.length === 1 ? 'print' : 'prints'}
              {pickedWhat ? `: ${pickedWhat}` : ''}.
            </span>
            <button type="button" onClick={showAllAgain} className="text-accent hover:underline">
              Back to the whole checklist
            </button>
          </p>
        ) : null}

        {picked.size === 0 && show === 'wishlist' && wanted.required > 0 ? (
          <p className="mt-3 text-meta text-ink-secondary" data-testid="wanted-line">
            {wantedLine(label, wanted)}
          </p>
        ) : null}

        {visible.length === 0 ? (
          <p className="mt-6 text-meta text-ink-muted">
            {summary.required === 0
              ? 'This scope asks for nothing in this set. Pick another scope above.'
              : show === 'owned'
                ? `You don’t own a slot of the ${label.toLowerCase()} yet.`
                : show === 'wishlist'
                  ? 'Nothing in this scope is marked as wanted.'
                  : show === 'missing'
                    ? `Nothing missing. The ${label.toLowerCase()} is complete.`
                    : 'This set has no cards in the catalog.'}
          </p>
        ) : layout === 'grid' ? (
          <ul className="mt-5 grid grid-cols-3 gap-x-3 gap-y-6 sm:grid-cols-4 md:gap-x-5 lg:grid-cols-6 xl:grid-cols-8">
            {visible.map((status) => {
              const view = viewBySlot.get(status.slot.slotId)!;
              const key = wishKey(status.slot);
              return (
                <ChecklistTile
                  key={status.slot.slotId}
                  view={view}
                  status={status}
                  wished={wish.has(key)}
                  onOpen={() => open(view)}
                  onWish={() => toggleWish(key)}
                  onAdd={() => setAdding(view)}
                />
              );
            })}
          </ul>
        ) : (
          <CardRowList label={`${setName} checklist, ${label}`} className="mt-3">
            {visible.map((status) => {
              const view = viewBySlot.get(status.slot.slotId)!;
              const key = wishKey(status.slot);
              const wished = wish.has(key);
              const quote = slotQuote(view);
              return (
                <CardRow
                  key={status.slot.slotId}
                  item={checklistRowItem(view, status, quote)}
                  href={rowHref(view)}
                  action={{
                    label: status.owned ? 'Add a copy' : 'Add to vault',
                    onClick: () => setAdding(view),
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
                    <p className="min-w-0 text-ink-secondary">
                      {quote?.line ??
                        (status.slot.priceCents == null
                          ? 'No price on file for this print.'
                          : `${moneyText(status.slot.priceCents)} · ${rowFinish(view) ?? 'Market price'}`)}
                      {wished && !status.owned ? (
                        <span className="text-ink-muted"> · Wanted</span>
                      ) : null}
                    </p>
                    {!status.owned ? (
                      <button
                        type="button"
                        onClick={() => toggleWish(key)}
                        aria-pressed={wished}
                        className="btn-ghost h-11 sm:h-9"
                      >
                        <Heart
                          className="h-4 w-4"
                          fill={wished ? 'currentColor' : 'none'}
                          aria-hidden
                        />
                        {wished ? 'Wanted' : 'Want this print'}
                      </button>
                    ) : null}
                  </div>
                </CardRow>
              );
            })}
          </CardRowList>
        )}
      </section>

      <AddToVaultModal
        card={adding ? slotCard(adding) : null}
        isOpen={adding != null}
        onClose={() => setAdding(null)}
        onSuccess={() => {
          setAdding(null);
          void reload();
        }}
        game={game}
        finish={adding?.variantKey ?? null}
        marketReferenceCents={adding?.slot.priceCents ?? null}
      />
    </div>
  );
};

function slotName(view: SetSlotView): string {
  return slotDisplayName(view);
}

/** The shared quote the API sent for this slot's finish, when it sent one. */
function slotQuote(view: SetSlotView): SetSlotQuote | null {
  return view.card.finishes?.find((f) => f.slotId === view.slot.slotId)?.quote ?? null;
}

/** Card research on this row's own finish, so the page opens on the price the row shows. */
function rowHref(view: SetSlotView): string {
  return view.variantKey
    ? `${cardPath(view.card.id)}?finish=${encodeURIComponent(view.variantKey)}`
    : cardPath(view.card.id);
}

/** The finish a row is: its tag for a reverse, parallel or other finish, else the primary finish. */
function rowFinish(view: SetSlotView): string | null {
  if (view.tag) return view.tag;
  const finish = view.card.finishes?.find((f) => f.slotId === view.slot.slotId);
  // A card the catalog lists no finish for is quoted in its default finish; name that one.
  return finish?.label ?? finish?.quote?.finishLabel ?? null;
}

function shortDay(day: string | null | undefined): string | null {
  if (!day) return null;
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** One checklist slot as a kit card row: the slot's own finish, price and copies. */
function checklistRowItem(
  view: SetSlotView,
  status: SlotStatus,
  quote: SetSlotQuote | null
): CardRowItem {
  const c = view.card;
  const observed = shortDay(quote?.observedDay ?? c.priceDate ?? null);
  return {
    id: status.slot.slotId,
    art: { id: c.id, name: c.name, images: c.images, number: c.number, set: c.set },
    name: c.name,
    number: c.number || null,
    finish: rowFinish(view),
    // The page is already one game's set; the row does not repeat it.
    game: null,
    price: slotPrice(status),
    basis: observed ? `NM · ${observed}` : null,
    owned: status.copies,
  };
}

/**
 * The four figures of a scope, each labelled with it, and the line that
 * shows they add up: your part + cost to complete = set value.
 */
function ScopeFigures({
  summary,
  label,
  priceSource,
}: {
  summary: ScopeSummary;
  label: string;
  /** Named only where every price on the page comes from it. */
  priceSource: string | null;
}) {
  const pct = summary.completionPct;
  const n = summary.unpricedCount;
  const unpricedNote =
    n > 0
      ? `${n} of ${summary.required} slot${summary.required === 1 ? '' : 's'} ${n === 1 ? 'has' : 'have'} no price and ${n === 1 ? 'is' : 'are'} in none of these sums.`
      : `All ${summary.required} slots are priced.`;
  // With no price at all there is nothing to add up: say so instead of printing three zeros.
  const nothingPriced = summary.required > 0 && n >= summary.required;
  return (
    <section aria-label={`${label} summary`}>
      <div className="grid grid-cols-2 gap-x-6 gap-y-6 sm:gap-x-10 lg:grid-cols-4">
        <div>
          <FigureLabel title="Progress" scope={label} />
          <p className="mt-1 font-mono text-[28px] font-medium leading-none tabular-nums">
            {summary.owned}
            <span className="text-[16px] text-ink-muted"> / {summary.required}</span>
          </p>
          <span
            className="mt-2.5 block h-2 overflow-hidden rounded-sm bg-surface-hover"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(pct)}
            aria-label={`Share of the ${label.toLowerCase()} owned`}
          >
            <span
              className={cn('block h-full', pct >= 100 ? 'bg-gold' : 'bg-ink-primary')}
              style={{ width: `${Math.min(100, pct)}%` }}
            />
          </span>
          <p className="mt-1.5 text-[12px] text-ink-muted">
            {summary.missing === 0 && summary.required > 0
              ? 'Complete'
              : `${summary.missing} missing`}
            {summary.duplicateCopies > 0
              ? ` · ${summary.duplicateCopies} extra ${summary.duplicateCopies === 1 ? 'copy' : 'copies'}`
              : ''}
          </p>
        </div>
        <div>
          <FigureLabel title="Set value" scope={label} />
          <Price
            value={summary.pricedCount > 0 ? centsToDollars(summary.valueCents) : null}
            size="lg"
            className="mt-1 block"
          />
          <Basis
            kind="Market estimate"
            source={priceSource}
            detail={`${summary.pricedCount} of ${summary.required} slots priced`}
            className="mt-1.5"
          />
        </div>
        <div>
          <FigureLabel title="Your part" scope={label} />
          <Price
            value={
              summary.owned - summary.ownedUnpricedCount > 0
                ? centsToDollars(summary.ownedValueCents)
                : null
            }
            size="lg"
            className="mt-1 block"
            unavailableLabel={summary.owned === 0 ? 'Nothing owned yet' : 'No price'}
          />
          <p className="mt-1.5 text-[12px] text-ink-muted">
            {summary.ownedUnpricedCount > 0
              ? `${summary.owned} owned at market; ${summary.ownedUnpricedCount} with no price not included`
              : 'Owned slots at market'}
          </p>
        </div>
        <div>
          <FigureLabel title="Cost to complete" scope={label} />
          {/* "at least" stays beside the figure when there is room and sits above it on a phone. */}
          <p className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
            {!summary.costIsComplete && summary.missingPricedCount > 0 ? (
              <span className="whitespace-nowrap text-[13px] text-ink-muted">at least</span>
            ) : null}
            <Price
              value={
                summary.missingPricedCount > 0 ? centsToDollars(summary.missingCostCents) : null
              }
              size="lg"
              unavailableLabel={
                summary.required === 0
                  ? 'Nothing asked'
                  : summary.missing > 0
                    ? 'Unknown'
                    : 'Complete'
              }
            />
          </p>
          <p className="mt-1.5 text-[12px] text-ink-muted">
            {summary.required === 0
              ? 'This scope asks for nothing in this set'
              : summary.missing === 0
                ? 'Nothing left to buy'
                : summary.missingUnpricedCount > 0
                  ? `${summary.missingUnpricedCount} missing ${summary.missingUnpricedCount === 1 ? 'slot has' : 'slots have'} no price and ${summary.missingUnpricedCount === 1 ? 'is' : 'are'} not included`
                  : `${summary.missing} missing slots at market, before fees`}
          </p>
        </div>
      </div>
      {summary.required > 0 ? (
        <p
          className="mt-4 border-t border-rule pt-2 font-mono text-[12.5px] tabular-nums text-ink-secondary"
          data-testid="scope-reconcile"
        >
          {nothingPriced ? (
            <span className="font-sans">
              {label}:{' '}
              {summary.required === 1
                ? 'The 1 slot has no price yet'
                : `None of the ${summary.required} slots has a price yet`}
              , so there is nothing to add up.
            </span>
          ) : (
            <>
              {label}: your part {moneyText(summary.ownedValueCents)} + cost to complete{' '}
              {moneyText(summary.missingCostCents)} = set value {moneyText(summary.valueCents)}.{' '}
              <span className="font-sans text-ink-muted">{unpricedNote}</span>
            </>
          )}
        </p>
      ) : null}
    </section>
  );
}

function FigureLabel({ title, scope }: { title: string; scope: string }) {
  return (
    <p className="text-meta text-ink-muted">
      {title} <span className="whitespace-nowrap">· {scope}</span>
    </p>
  );
}

function BackLink({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="inline-flex min-h-11 items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink-primary sm:min-h-0"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden />
      All sets
    </button>
  );
}

function RowActions({
  name,
  owned,
  wished,
  onWish,
  onAdd,
}: {
  name: string;
  owned: boolean;
  wished: boolean;
  onWish: () => void;
  onAdd: () => void;
}) {
  return (
    <span className="inline-flex">
      {!owned ? (
        <button
          type="button"
          onClick={onWish}
          aria-pressed={wished}
          aria-label={wished ? `Remove ${name} from wanted` : `Want ${name}`}
          className={cn(
            'grid h-8 w-8 place-items-center rounded-md hover:bg-surface-hover',
            wished ? 'text-loss' : 'text-ink-muted'
          )}
        >
          <Heart className="h-4 w-4" fill={wished ? 'currentColor' : 'none'} aria-hidden />
        </button>
      ) : null}
      <button
        type="button"
        onClick={onAdd}
        aria-label={`Add ${name} to collection`}
        className="grid h-8 w-8 place-items-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
      >
        <Plus className="h-4 w-4" aria-hidden />
      </button>
    </span>
  );
}

function ChecklistTile({
  view,
  status,
  wished,
  onOpen,
  onWish,
  onAdd,
}: {
  view: SetSlotView;
  status: SlotStatus;
  wished: boolean;
  onOpen: () => void;
  onWish: () => void;
  onAdd: () => void;
}) {
  const c = view.card;
  const owned = status.owned;
  const name = slotName(view);
  const state = owned ? ', owned' : wished ? ', wanted, missing' : ', missing';
  const label = `${c.number ? `No. ${c.number} ` : ''}${name}${state}`;
  return (
    <li className="group min-w-0">
      <div className="relative">
        {!owned ? (
          // A missing slot is an empty sleeve: the art is a faint ghost until you look at it.
          <button
            type="button"
            onClick={onOpen}
            aria-label={label}
            className={cn(
              'relative block w-full overflow-hidden rounded-[6%/4.3%] border-2 border-dashed p-[5%] text-left transition-colors',
              wished
                ? 'border-[color:var(--ember)] bg-[color:var(--ember)]/5'
                : 'border-rule-strong bg-surface-hover/50'
            )}
          >
            <CardArt
              card={c}
              flat
              className="peer opacity-30 grayscale transition-[filter,opacity] duration-300 group-hover:opacity-90 group-hover:grayscale-0"
            />
            {/* The no-artwork slip prints the number itself; a second one would sit on its label. */}
            <span className="pointer-events-none absolute inset-x-0 bottom-[8%] text-center font-mono text-[11px] font-medium text-ink-muted group-hover:opacity-0 peer-has-[.art-slip]:hidden">
              {c.number ? `#${c.number}` : 'Missing'}
            </span>
          </button>
        ) : (
          <HolographicCard
            card={c}
            level={finishOf(c) !== 'none' ? 'featured' : 'standard'}
            onSelect={onOpen}
            label={label}
          />
        )}
        {owned ? (
          <span
            className="pointer-events-none absolute -right-1.5 -top-1.5 z-10 grid h-6 min-w-6 place-items-center rounded-full bg-gold px-1 font-mono text-[11px] font-medium text-surface-base shadow-md ring-2 ring-surface-base"
            aria-hidden
          >
            {status.copies > 1 ? (
              `×${status.copies}`
            ) : (
              <Check className="h-3.5 w-3.5" strokeWidth={3} />
            )}
          </span>
        ) : wished ? (
          <span
            className="pointer-events-none absolute -right-1.5 -top-1.5 z-10 grid h-6 w-6 place-items-center rounded-full bg-[color:var(--ember)] text-white shadow-md ring-2 ring-surface-base"
            aria-hidden
          >
            <Heart className="h-3 w-3" fill="currentColor" />
          </span>
        ) : null}
      </div>
      <p
        className={cn(
          'mt-2 truncate text-[12.5px] font-medium leading-snug',
          !owned && 'text-ink-muted'
        )}
        title={name}
      >
        <span className="font-mono text-[11.5px] text-ink-muted">{c.number}</span> {c.name}
      </p>
      {view.tag ? (
        <p className="truncate text-[11.5px] leading-snug text-ink-muted">{view.tag}</p>
      ) : null}
      <div className="flex items-center justify-between gap-1">
        <Price value={slotPrice(status)} size="sm" />
        <span className="hidden sm:inline [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
          <RowActions name={name} owned={owned} wished={wished} onWish={onWish} onAdd={onAdd} />
        </span>
      </div>
    </li>
  );
}

/**
 * The set as an album cover: its era colour, the real logo, the three most
 * valuable cards fanned out, and a completion ring for the current scope.
 */
function SetAlbumCover({
  name,
  meta,
  year,
  cards,
  heldCardIds,
  owned,
  total,
  scopeText,
  catalogCards,
  wished,
  isOnePiece,
  onOpen,
}: {
  total: number;
  name: string;
  meta: PokemonSet | null;
  year?: string;
  cards: SetTrackerCard[];
  heldCardIds: ReadonlySet<string>;
  owned: number;
  scopeText: string;
  catalogCards: number;
  wished: number;
  isOnePiece: boolean;
  onOpen: (c: SetTrackerCard) => void;
}) {
  const reduce = useReducedMotion();
  const t = tone(meta?.era || (isOnePiece ? 'promo' : 'other'));
  const pct = total ? Math.min(100, (owned / total) * 100) : 0;
  const chase = useMemo(
    () =>
      [...cards]
        .filter((c) => c.images?.small || c.images?.large)
        .sort((a, b) => (priceOf(b) ?? -1) - (priceOf(a) ?? -1))
        .slice(0, 3),
    [cards]
  );
  const R = 46;
  const C = 2 * Math.PI * R;
  return (
    <section
      data-theme="dark"
      aria-label={`${name} album`}
      className="relative mt-3 overflow-hidden rounded-xl text-white"
      style={{ background: `radial-gradient(110% 120% at 90% 10%, ${t.from}, #0b0e14 72%)` }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(135deg,rgba(255,255,255,0.03)_0_2px,transparent_2px_10px)]"
      />
      <div className="relative grid gap-6 p-5 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-center">
        <div className="min-w-0">
          {meta ? (
            <SetLogo
              set={meta}
              size="lg"
              className="h-16 w-48 border-0 bg-transparent p-0 [&_img]:max-h-16"
            />
          ) : null}
          <h1 className="mt-3 font-display text-display">{name}</h1>
          <p className="mt-2 font-mono text-[12.5px] text-white/65">
            {[
              meta?.series,
              year ? `Released ${year}` : null,
              `${catalogCards} cards`,
              meta?.id?.toUpperCase(),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {total ? (
            <div className="mt-6 flex items-center gap-5">
              <svg
                viewBox="0 0 110 110"
                className="h-24 w-24 shrink-0 -rotate-90"
                role="img"
                aria-label={`${scopeText}: ${owned} of ${total} owned, ${Math.floor(pct)} percent`}
              >
                <circle
                  cx="55"
                  cy="55"
                  r={R}
                  fill="none"
                  stroke="rgba(255,255,255,0.14)"
                  strokeWidth="9"
                />
                <motion.circle
                  cx="55"
                  cy="55"
                  r={R}
                  fill="none"
                  stroke={pct >= 100 ? '#f0bd55' : t.accent}
                  strokeWidth="9"
                  strokeLinecap="round"
                  strokeDasharray={C}
                  initial={{ strokeDashoffset: reduce ? C * (1 - pct / 100) : C }}
                  animate={{ strokeDashoffset: C * (1 - pct / 100) }}
                  transition={{ duration: 1.1, ease: [0.2, 0.8, 0.2, 1] }}
                />
              </svg>
              <div>
                <p className="font-mono text-[30px] font-medium leading-none tabular-nums">
                  {owned}
                  <span className="text-[16px] text-white/55"> / {total}</span>
                </p>
                <p className="mt-1.5 text-[13px] text-white/70">
                  {scopeText} ·{' '}
                  {owned === 0 ? 'not started' : pct >= 100 ? 'complete' : `${total - owned} to go`}
                  {wished ? ` · ${wished} wanted` : ''}
                </p>
              </div>
            </div>
          ) : null}
        </div>
        {chase.length ? (
          <div
            className="relative mx-auto h-[15rem] w-full max-w-[26rem] sm:h-[19rem]"
            aria-label="Most valuable cards in this set"
          >
            {chase.map((c, i) => {
              // Most valuable in the middle and in front, the next two either side.
              const slot = chase.length === 1 ? 1 : [1, 0, 2][i];
              const pose = [
                { left: '28%', r: -10, y: 18, z: 1 },
                { left: '50%', r: 0, y: 0, z: 3 },
                { left: '72%', r: 10, y: 18, z: 2 },
              ][slot];
              return (
                <motion.div
                  key={c.id}
                  className="absolute top-0 w-[38%] max-w-[10.5rem]"
                  style={{ left: pose.left, zIndex: pose.z, x: '-50%' }}
                  initial={reduce ? false : { opacity: 0, y: 40, rotate: 0 }}
                  animate={{ opacity: 1, y: pose.y, rotate: pose.r }}
                  transition={{
                    type: 'spring',
                    stiffness: 160,
                    damping: 20,
                    delay: reduce ? 0 : 0.1 + i * 0.08,
                  }}
                >
                  <HolographicCard
                    card={c}
                    level={i === 0 ? 'showcase' : 'featured'}
                    onSelect={() => onOpen(c)}
                    label={`${c.name}, ${priceOf(c) != null ? `$${(priceOf(c) as number).toFixed(2)}` : 'no price'}${heldCardIds.has(c.id) ? ', owned' : ', not owned'}`}
                    priority
                  />
                </motion.div>
              );
            })}
            <p className="absolute inset-x-0 bottom-0 text-center font-mono text-[11.5px] text-white/60">
              {chase.length === 1
                ? 'The most valuable card'
                : `The ${chase.length} most valuable cards`}{' '}
              · {chase.filter((c) => heldCardIds.has(c.id)).length} owned
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
