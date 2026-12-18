import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  Link2,
  Lock,
  PenLine,
  Printer,
  Redo2,
  Trash2,
  Undo2,
  Unlock,
} from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { AlbumDetailsDialog } from './AlbumDetailsDialog';
import { CardArt } from '../../../components/exchange/CardArt';
import { CardSpotlight } from '../../../components/collectible/CardSpotlight';
import { PageHeader } from '../../../components/layout/PageShell';
import { useIsMobileViewport } from '../../../hooks/useMotionPreferences';
import { formatCurrency } from '../../../utils/cardDisplay';
import { cn } from '@/lib/utils';
import { vaultClient, VAULT_UPDATED_EVENT } from '../../vault/sync';
import { cardWishlistService } from '../../../services/cardWishlistService';
import type { VaultLot } from '@tcgtracker/shared';
import type { AlbumLayout, Binder, ReflowPlan } from '../types';
import {
  ALBUM_LAYOUTS,
  LAYOUT_LABELS,
  type Pocket,
  dimsOf,
  layoutOf,
  layoutPages,
  plannedCost,
  pocketCard,
  pocketKind,
  pocketLabel,
  pocketPlace,
} from '../binderLayout';
import { BINDER_COVERS, coverFor, setCover } from '../binderCovers';
import { BinderPages, PocketFace } from '../components/BinderPages';
import { AlbumApiError, binderService } from '../services/binderService';
import { useAlbumEditor, type SaveState } from './useAlbumEditor';

/** "Saving…", "Saved 17:42", or what went wrong with a way back. */
function SaveIndicator({ save, onDismiss }: { save: SaveState; onDismiss: () => void }) {
  if (save.status === 'idle') {
    return <p className="text-[12.5px] text-ink-muted">Changes save as you make them</p>;
  }
  if (save.status === 'saving') {
    return (
      <p className="text-[12.5px] text-ink-secondary" role="status">
        Saving {save.label.toLowerCase()}…
      </p>
    );
  }
  if (save.status === 'saved') {
    return (
      <p className="inline-flex items-center gap-1 text-[12.5px] text-ink-secondary" role="status">
        <Check className="h-3.5 w-3.5 text-gain" aria-hidden />
        Saved {save.at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
      </p>
    );
  }
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-[13px]',
        save.status === 'conflict'
          ? 'border-border-strong bg-surface-raised'
          : 'border-loss bg-surface-raised'
      )}
    >
      <span className={save.status === 'error' ? 'text-loss' : 'text-ink-primary'}>
        {save.message}
      </span>
      {save.retry ? (
        <button type="button" className="text-accent hover:underline" onClick={save.retry}>
          {save.status === 'conflict' ? 'Apply my change again' : 'Try again'}
        </button>
      ) : null}
      <button type="button" className="text-ink-muted hover:underline" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

/** The contact sheet: a real miniature of every page, showing where the cards sit. */
function PageStrip({
  binder,
  per,
  spread,
  onSpread,
}: {
  binder: Binder;
  per: 1 | 2;
  spread: number;
  onSpread: (s: number) => void;
}) {
  const pages = layoutPages(binder);
  const dims = dimsOf(binder);
  const navRef = useRef<HTMLElement>(null);
  // The strip's one tab stop follows focus while it is inside the strip, and
  // goes back to the open page once focus leaves.
  const [roving, setRoving] = useState<number | null>(null);
  const tabStop = roving ?? Math.min(spread * per, pages.length - 1);

  // Keep the open page in view when the strip scrolls sideways (phones),
  // without scrolling the window.
  useEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !el) return;
    const n = nav.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left < n.left) nav.scrollLeft -= n.left - r.left + 16;
    else if (r.right > n.right) nav.scrollLeft += r.right - n.right + 16;
  }, [spread]);

  // One tab stop for the strip; arrows, Home and End move between pages.
  const onKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const buttons = Array.from(navRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const at = buttons.indexOf(e.currentTarget);
    if (at < 0) return;
    e.preventDefault();
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : Math.max(0, Math.min(buttons.length - 1, at + (e.key === 'ArrowRight' ? 1 : -1)));
    buttons[next]?.focus();
  };

  return (
    <nav
      ref={navRef}
      aria-label="Pages"
      className="-mx-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setRoving(null);
      }}
    >
      <ol className="flex gap-3 sm:flex-wrap">
        {pages.map((page, i) => {
          const filled = page.filter((p) => p.slot && pocketKind(p.slot) !== 'vacant').length;
          const active = Math.floor(i / per) === spread;
          return (
            <li key={i} className="shrink-0">
              <button
                type="button"
                tabIndex={i === tabStop ? 0 : -1}
                onFocus={() => setRoving(i)}
                onClick={() => onSpread(Math.floor(i / per))}
                onKeyDown={onKey}
                aria-current={active ? 'page' : undefined}
                aria-label={`Page ${i + 1}: ${filled} of ${dims.perPage} pockets filled`}
                className={cn(
                  'block rounded-md border p-1.5 text-left transition-colors',
                  active
                    ? 'border-ink-primary bg-surface-selected'
                    : 'border-border-subtle bg-surface-raised hover:border-border-strong'
                )}
              >
                <span
                  className={cn('grid gap-[3px]', dims.cols === 2 ? 'w-12' : 'w-16')}
                  style={{ gridTemplateColumns: `repeat(${dims.cols}, minmax(0, 1fr))` }}
                  aria-hidden
                >
                  {page.map((p) => (
                    <PocketFace key={p.index} pocket={p} small />
                  ))}
                </span>
                <span className="mt-1 flex justify-between font-mono text-[10.5px] tabular-nums text-ink-muted">
                  <span>{i + 1}</span>
                  <span>
                    {filled}/{dims.perPage}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function lotCard(lot: VaultLot) {
  const c = (lot.card ?? {}) as {
    name?: string;
    number?: string;
    images?: { small?: string; large?: string };
    set?: { name?: string };
  };
  return {
    id: lot.cardId,
    name: c.name ?? lot.cardName,
    images: c.images,
    number: c.number,
    set: { name: c.set?.name },
  };
}

/** Choose one specific copy you own for a pocket. */
function FillDialog({
  binder,
  pocket,
  onClose,
  onFilled,
}: {
  binder: Binder;
  pocket: Pocket | null;
  onClose: () => void;
  onFilled: (b: Binder, label: string) => void;
}) {
  const [lots, setLots] = useState<VaultLot[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ message: string; lotId?: string } | null>(null);

  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    if (!pocket) return;
    let live = true;
    const load = () =>
      setLots(vaultClient.getLots(binder.game === 'onepiece' ? 'onepiece' : 'pokemon'));
    load();
    setProblem(null);
    // Pull first so copies added on another device (or not yet synced here) are listed.
    setSyncing(true);
    vaultClient
      .sync()
      .catch(() => undefined)
      .finally(() => {
        if (!live) return;
        setSyncing(false);
        load();
      });
    window.addEventListener(VAULT_UPDATED_EVENT, load);
    return () => {
      live = false;
      window.removeEventListener(VAULT_UPDATED_EVENT, load);
    };
  }, [pocket, binder.game]);

  const wanted = pocket?.card?.cardId;
  const placedHere = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of binder.slots) {
      if (s.kind === 'owned' && !s.mirror && s.vaultLotId)
        m.set(s.vaultLotId, (m.get(s.vaultLotId) ?? 0) + 1);
    }
    return m;
  }, [binder.slots]);
  const list = lots
    .filter((l) => !q || l.cardName.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(b.cardId === wanted) - Number(a.cardId === wanted))
    .slice(0, 60);

  const fill = async (lot: VaultLot, mirror = false) => {
    if (!pocket) return;
    setBusy(true);
    setProblem(null);
    const send = (expectedVersion: number | undefined) =>
      binderService.fillPocket(binder.id, {
        index: pocket.index,
        lotId: lot.lotId,
        mirror,
        expectedVersion,
      });
    try {
      let next: Binder;
      try {
        next = await send(binder.version);
      } catch (err) {
        // Another tab changed the album: place the copy on the latest version,
        // where the server checks locks and copies again.
        if (!(err instanceof AlbumApiError && err.code === 'stale_version' && err.body.binder))
          throw err;
        next = await send((err.body.binder as Binder).version);
      }
      onFilled(next, mirror ? 'Mirror' : 'Fill pocket');
      onClose();
    } catch (err) {
      if (err instanceof AlbumApiError && err.code === 'copy_in_use') {
        const at = (
          err.body.placedAt as { binderName: string; page: number; pocket: number }[] | undefined
        )?.[0];
        setProblem({
          message: at
            ? `${err.message} It is in ${at.binderName}, page ${at.page}, pocket ${at.pocket}.`
            : err.message,
          lotId: lot.lotId,
        });
      } else if (err instanceof AlbumApiError && err.code === 'lot_not_found') {
        setProblem({
          message:
            'That copy has not reached your account yet. It syncs within a minute of being added; try again shortly.',
        });
      } else {
        setProblem({ message: err instanceof Error ? err.message : 'Not saved.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const place = pocket ? pocketPlace(pocket.index, dimsOf(binder).perPage) : null;
  return (
    <Modal
      isOpen={pocket != null}
      onClose={onClose}
      size="medium"
      ariaLabel="Fill a pocket with a copy you own"
    >
      <h2 className="font-display text-[24px] leading-tight">Put a copy you own here</h2>
      <p className="mt-1 text-[13px] text-ink-muted">
        Page {place?.page}, pocket {place?.pocket}. Each physical copy sits in one pocket; a mirror
        shows a copy that already sits elsewhere and is not counted twice.
      </p>
      {problem ? (
        <div
          role="alert"
          className="mt-3 rounded-md border border-border-strong bg-surface-raised p-3 text-[13px]"
        >
          <p>{problem.message}</p>
          {problem.lotId ? (
            <button
              type="button"
              className="btn-secondary mt-2"
              disabled={busy}
              onClick={() => {
                const lot = lots.find((l) => l.lotId === problem.lotId);
                if (lot) void fill(lot, true);
              }}
            >
              Show it here as a mirror
            </button>
          ) : null}
        </div>
      ) : null}
      <label htmlFor="fill-q" className="sr-only">
        Search your vault
      </label>
      <input
        id="fill-q"
        className="input mt-4"
        placeholder="Search your vault"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.length === 0 ? (
        <p className="mt-4 text-[13px] text-ink-muted" role="status">
          {syncing && !lots.length
            ? 'Checking your vault…'
            : lots.length
              ? 'No copies match.'
              : `No ${binder.game === 'onepiece' ? 'One Piece' : 'Pokémon'} copies in your vault yet. Add a purchase in the vault and it can go straight into this pocket.`}
        </p>
      ) : (
        <ul className="mt-4 grid max-h-[50vh] grid-cols-3 gap-3 overflow-y-auto sm:grid-cols-4">
          {list.map((lot) => {
            const here = placedHere.get(lot.lotId) ?? 0;
            return (
              <li key={lot.lotId}>
                <button
                  type="button"
                  disabled={busy}
                  className="block w-full text-left disabled:opacity-60"
                  onClick={() => void fill(lot)}
                >
                  <CardArt card={lotCard(lot)} />
                  <span className="mt-1 block truncate font-display text-[13.5px]">
                    {lot.cardName}
                  </span>
                  <span className="block truncate text-[11.5px] text-ink-muted">
                    {lot.quantity} {lot.quantity === 1 ? 'copy' : 'copies'} · {lot.condition}
                    {here ? ` · ${here} here` : ''}
                    {lot.cardId === wanted ? ' · planned here' : ''}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

/** Choose a destination by page and pocket number: the accessible way to move, swap or insert. */
function MoveToDialog({
  binder,
  pockets,
  onClose,
  onMove,
}: {
  binder: Binder;
  pockets: Pocket[];
  onClose: () => void;
  onMove: (to: number, mode: 'swap' | 'insert') => void;
}) {
  const dims = dimsOf(binder);
  const pageCount = layoutPages(binder).length;
  const [page, setPage] = useState(1);
  const [pocket, setPocket] = useState(1);
  const [mode, setMode] = useState<'swap' | 'insert'>('swap');
  useEffect(() => {
    if (pockets[0]) {
      const p = pocketPlace(pockets[0].index, dims.perPage);
      setPage(p.page);
      setPocket(p.pocket);
    }
  }, [pockets, dims.perPage]);
  const to = (page - 1) * dims.perPage + (pocket - 1);
  const target = layoutPages(binder)
    .flat()
    .find((p) => p.index === to);
  const many = pockets.length > 1;
  return (
    <Modal isOpen={pockets.length > 0} onClose={onClose} size="small" ariaLabel="Move to a pocket">
      <h2 className="font-display text-[24px] leading-tight">
        Move {many ? `${pockets.length} cards` : (pockets[0]?.card?.cardName ?? 'card')}
      </h2>
      <form
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          onMove(to, many ? 'insert' : mode);
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-[13px]">
            Page
            <input
              type="number"
              className="input mt-1"
              min={1}
              max={pageCount + 1}
              value={page}
              onChange={(e) =>
                setPage(Math.max(1, Math.min(pageCount + 1, Number(e.target.value) || 1)))
              }
            />
          </label>
          <label className="block text-[13px]">
            Pocket (1–{dims.perPage})
            <input
              type="number"
              className="input mt-1"
              min={1}
              max={dims.perPage}
              value={pocket}
              onChange={(e) =>
                setPocket(Math.max(1, Math.min(dims.perPage, Number(e.target.value) || 1)))
              }
            />
          </label>
        </div>
        <p className="text-[13px] text-ink-secondary">
          {target?.slot
            ? `That pocket holds ${target.card?.cardName ?? 'a card'}${target.slot.locked ? ' and is locked' : ''}.`
            : 'That pocket is empty.'}
        </p>
        {!many && target?.slot ? (
          <fieldset className="segmented" aria-label="When the pocket is taken">
            {(['swap', 'insert'] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
                {m === 'swap' ? 'Swap the two' : 'Insert and shift the rest'}
              </button>
            ))}
          </fieldset>
        ) : many ? (
          <p className="text-[12.5px] text-ink-muted">
            The cards go in reading order from this pocket; cards already there shift forward,
            locked pockets stay.
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary">
            Move
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Preview a layout change before applying it; ask when a locked pocket has nowhere to go. */
function LayoutDialog({
  binder,
  layout,
  onClose,
  onApplied,
}: {
  binder: Binder;
  layout: AlbumLayout | null;
  onClose: () => void;
  onApplied: (b: Binder) => void;
}) {
  const [plan, setPlan] = useState<ReflowPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resolution, setResolution] = useState<'keep-order' | 'unlock'>('keep-order');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPlan(null);
    setError(null);
    if (!layout) return;
    let live = true;
    binderService
      .changeLayout(binder.id, { layout, dryRun: true })
      .then((r) => live && setPlan(r.plan))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [layout, binder.id, binder.version]);

  const preview = useMemo(() => {
    if (!plan || !layout) return null;
    const moved = new Map(plan.placements.map((p) => [p.id, p.index]));
    return {
      ...binder,
      layout,
      slotsPerPage: ALBUM_LAYOUTS[layout].perPage,
      pages: plan.pages,
      slots: binder.slots.map((s) => ({ ...s, index: moved.get(s.id) ?? s.index })),
    } as Binder;
  }, [plan, layout, binder]);

  const apply = async () => {
    if (!layout) return;
    setBusy(true);
    try {
      const r = await binderService.changeLayout(binder.id, {
        layout,
        expectedVersion: binder.version,
        resolution: plan?.conflicts.length ? resolution : undefined,
      });
      onApplied(r.binder);
      onClose();
    } catch (e) {
      setError(
        e instanceof AlbumApiError && e.code === 'stale_version'
          ? 'The album changed elsewhere. Close this and try again on the latest version.'
          : (e as Error).message
      );
    } finally {
      setBusy(false);
    }
  };

  const from = layoutOf(binder);
  return (
    <Modal isOpen={layout != null} onClose={onClose} size="large" ariaLabel="Change page layout">
      <h2 className="font-display text-[24px] leading-tight">
        {layout ? `${LAYOUT_LABELS[from]} to ${LAYOUT_LABELS[layout]} pages` : ''}
      </h2>
      {error ? <p className="mt-2 text-[13px] text-loss">{error}</p> : null}
      {!plan && !error ? (
        <p className="mt-2 text-[13px] text-ink-muted">Working out where every card goes…</p>
      ) : null}
      {plan && preview ? (
        <>
          <p className="mt-2 max-w-[60ch] text-[13.5px] text-ink-secondary">
            Every card stays, in the same reading order. {layoutPages(binder).length} pages become{' '}
            {plan.pages}.{' '}
            {plan.shifted
              ? `${plan.shifted} card${plan.shifted === 1 ? '' : 's'} step forward to make room for locked pockets.`
              : 'Nothing has to step aside.'}
          </p>
          {plan.conflicts.length ? (
            <fieldset className="mt-3 rounded-md border border-border-strong p-3 text-[13px]">
              <legend className="px-1 font-medium">
                {plan.conflicts.length} locked pocket
                {plan.conflicts.length === 1 ? ' has' : 's have'} no matching spot
              </legend>
              <p className="text-ink-secondary">
                {plan.conflicts
                  .map((c) => `Page ${c.page}, row ${c.row}, column ${c.col}`)
                  .join('; ')}
              </p>
              <label className="mt-2 flex items-center gap-2">
                <input
                  type="radio"
                  name="resolution"
                  checked={resolution === 'keep-order'}
                  onChange={() => setResolution('keep-order')}
                />
                Keep them locked at the same place in reading order
              </label>
              <label className="mt-1 flex items-center gap-2">
                <input
                  type="radio"
                  name="resolution"
                  checked={resolution === 'unlock'}
                  onChange={() => setResolution('unlock')}
                />
                Unlock them and let them flow with the rest
              </label>
            </fieldset>
          ) : null}
          <div className="mt-4 grid max-h-[46vh] grid-cols-3 gap-3 overflow-y-auto sm:grid-cols-4 lg:grid-cols-6">
            {layoutPages(preview).map((page, i) => (
              <figure
                key={i}
                className="rounded-md border border-border-subtle bg-surface-raised p-1.5"
              >
                <div
                  className="grid gap-[3px]"
                  style={{
                    gridTemplateColumns: `repeat(${ALBUM_LAYOUTS[layout!].cols}, minmax(0, 1fr))`,
                  }}
                >
                  {page.map((p) => (
                    <PocketFace key={p.index} pocket={p} small />
                  ))}
                </div>
                <figcaption className="mt-1 font-mono text-[10.5px] text-ink-muted">
                  Page {i + 1}
                </figcaption>
              </figure>
            ))}
          </div>
        </>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose}>
          Keep {LAYOUT_LABELS[from]}
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={!plan || busy}
          onClick={() => void apply()}
        >
          Change layout
        </button>
      </div>
    </Modal>
  );
}

/** One pocket's actions, for touch and keyboard. */
function PocketDialog({
  binder,
  pocket,
  onClose,
  onMoveTo,
  onLock,
  onFill,
  onRemove,
  onZoom,
}: {
  binder: Binder;
  pocket: Pocket | null;
  onClose: () => void;
  onMoveTo: (p: Pocket) => void;
  onLock: (p: Pocket) => void;
  onFill: (p: Pocket) => void;
  onRemove: (p: Pocket) => void;
  onZoom: (p: Pocket) => void;
}) {
  if (!pocket) return null;
  const kind = pocketKind(pocket.slot);
  const place = pocketPlace(pocket.index, dimsOf(binder).perPage);
  const act = (fn: (p: Pocket) => void) => () => {
    onClose();
    fn(pocket);
  };
  const describe =
    kind === 'empty'
      ? 'An empty pocket.'
      : kind === 'vacant'
        ? `Kept open after ${pocket.card?.cardName ?? 'the card'} ${pocket.slot?.vacancyReason === 'sold' ? 'was sold' : 'left your vault'}${pocket.slot?.vacatedAt ? ` on ${new Date(pocket.slot.vacatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}.`
        : kind === 'owned'
          ? pocket.slot?.mirror
            ? 'A mirror of a copy that sits in another pocket. It is not counted as a holding.'
            : 'Your copy, from the vault.'
          : `Planned${pocket.slot?.marketPriceCents ? ` at ${formatCurrency(pocket.slot.marketPriceCents / 100)} when it was planned` : ', no price on file'}.`;
  return (
    <Modal
      isOpen
      onClose={onClose}
      size="small"
      ariaLabel={`Page ${place.page}, pocket ${place.pocket}`}
    >
      <div className="flex gap-4">
        <div className="w-24 shrink-0">
          <PocketFace pocket={pocket} />
        </div>
        <div className="min-w-0">
          <p className="text-[12.5px] text-ink-muted">
            Page {place.page}, pocket {place.pocket}
          </p>
          <h2 className="font-display text-[22px] leading-tight">
            {kind === 'empty'
              ? 'Empty pocket'
              : (pocket.card?.cardName ?? pocket.card?.cardId ?? 'Card')}
          </h2>
          <p className="mt-1 text-[13px] text-ink-secondary">{describe}</p>
        </div>
      </div>
      <div className="mt-4 grid gap-2">
        {kind !== 'owned' || pocket.slot?.mirror ? (
          <button type="button" className="btn-primary justify-center" onClick={act(onFill)}>
            Put a copy I own here
          </button>
        ) : null}
        {pocket.slot && kind !== 'vacant' ? (
          <button
            type="button"
            className="btn-secondary justify-center"
            onClick={act(onMoveTo)}
            disabled={pocket.slot.locked}
          >
            Move to…
          </button>
        ) : null}
        {pocket.slot ? (
          <button type="button" className="btn-secondary justify-center" onClick={act(onLock)}>
            {pocket.slot.locked ? (
              <Unlock className="h-4 w-4" aria-hidden />
            ) : (
              <Lock className="h-4 w-4" aria-hidden />
            )}
            {pocket.slot.locked ? 'Unlock this pocket' : 'Lock this pocket'}
          </button>
        ) : null}
        {pocket.card && kind !== 'empty' ? (
          <button type="button" className="btn-ghost justify-center" onClick={act(onZoom)}>
            Look closer
          </button>
        ) : null}
        {pocket.slot ? (
          <button
            type="button"
            className="btn-ghost justify-center text-loss"
            onClick={act(onRemove)}
            disabled={pocket.slot.locked}
          >
            {kind === 'owned' && !pocket.slot.mirror
              ? 'Take the copy out (it stays in your vault)'
              : 'Empty this pocket'}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

/** Print-only numbered checklist of every pocket in use. */
function Checklist({ binder }: { binder: Binder }) {
  const dims = dimsOf(binder);
  const rows = layoutPages(binder)
    .flat()
    .filter((p) => p.slot);
  return (
    <div id="album-checklist" className="hidden text-black print:block">
      <style>{`@media print {
        html, body { background: white !important; }
        body * { visibility: hidden !important; }
        #album-checklist, #album-checklist * { visibility: visible !important; }
        #album-checklist { position: absolute; top: 0; left: 0; right: 0; box-sizing: border-box; padding: 0; background: white; }
        @page { margin: 12mm; }
        #album-checklist tr { break-inside: avoid; }
      }`}</style>
      <h1 className="font-display text-[22pt]">{binder.name}</h1>
      <p className="text-[10pt]">
        {LAYOUT_LABELS[layoutOf(binder)]} pages · {rows.length} pockets in use · printed{' '}
        {new Date().toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })}
      </p>
      <table className="mt-4 w-full border-collapse text-[10pt]">
        <thead>
          <tr className="border-b border-black text-left">
            <th className="py-1 pr-2">#</th>
            <th className="py-1 pr-2">Page</th>
            <th className="py-1 pr-2">Pocket</th>
            <th className="py-1 pr-2">Card</th>
            <th className="py-1 pr-2">Number</th>
            <th className="py-1 pr-2">Set</th>
            <th className="py-1">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p, i) => {
            const place = pocketPlace(p.index, dims.perPage);
            const kind = pocketKind(p.slot);
            return (
              <tr key={p.index} className="border-b border-black/30">
                <td className="py-1 pr-2 font-mono">{i + 1}</td>
                <td className="py-1 pr-2 font-mono">{place.page}</td>
                <td className="py-1 pr-2 font-mono">{place.pocket}</td>
                <td className="py-1 pr-2">{p.card?.cardName ?? p.card?.cardId}</td>
                <td className="py-1 pr-2 font-mono">{p.card?.cardNumber ?? ''}</td>
                <td className="py-1 pr-2">{p.card?.setName ?? ''}</td>
                <td className="py-1">
                  {kind === 'owned'
                    ? p.slot?.mirror
                      ? 'Mirror'
                      : '☑ Owned'
                    : kind === 'vacant'
                      ? '☐ Open (sold)'
                      : '☐ Planned'}
                  {p.slot?.locked ? ' · locked' : ''}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Send the prints this album still waits for to the wishlist, remembering the album they came from. */
function WantPlanned({ binder }: { binder: Binder }) {
  const [msg, setMsg] = useState<string | null>(null);
  const planned = layoutPages(binder)
    .flat()
    .filter((p) => pocketKind(p.slot) === 'planned' && p.card?.cardId);
  if (!planned.length) return null;
  const add = () => {
    const game = binder.game === 'onepiece' ? 'onepiece' : 'pokemon';
    let added = 0;
    for (const p of planned) {
      const id = p.card!.cardId!;
      const already = cardWishlistService.isWishlisted(id, game);
      cardWishlistService.add(
        pocketCard(p) as unknown as Parameters<typeof cardWishlistService.add>[0],
        { game, origin: { kind: 'binder', id: String(binder.id), label: binder.name } }
      );
      if (!already) added++;
    }
    window.dispatchEvent(new CustomEvent('tcg:wishlist-updated'));
    const kept = planned.length - added;
    setMsg(
      added
        ? `Added ${added} to your wishlist${kept ? `; ${kept} ${kept === 1 ? 'was' : 'were'} already there` : ''}.`
        : 'Every planned print is already on your wishlist.'
    );
  };
  return (
    <div className="mt-2">
      <button type="button" className="btn-secondary" onClick={add}>
        Add planned prints to wishlist
      </button>
      {msg ? (
        <p className="mt-1 text-[12px] text-ink-muted" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}

/** The private read-only preview link: on, copy, off. */
function ShareControl({ binder, onChanged }: { binder: Binder; onChanged: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const on = async () => {
    setBusy(true);
    try {
      const r = await binderService.share(binder.id);
      setUrl(`${window.location.origin}${r.path}`);
      onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const off = async () => {
    setBusy(true);
    try {
      await binderService.unshare(binder.id);
      setUrl(null);
      setMsg('The link no longer works.');
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border-t border-rule pt-2.5">
      <p className="text-[13px] font-medium">Private preview link</p>
      <p className="mt-0.5 text-[12px] text-ink-muted">
        Read-only pages and cards. No prices, costs or account details.
      </p>
      {url ? (
        <div className="mt-2 space-y-2">
          <input
            className="input font-mono text-[12px]"
            readOnly
            value={url}
            aria-label="Preview link"
            onFocus={(e) => e.currentTarget.select()}
          />
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void navigator.clipboard?.writeText(url).then(() => setMsg('Copied.'))}
            >
              Copy
            </button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => void off()}>
              Turn off
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void on()}>
            <Link2 className="h-4 w-4" aria-hidden />
            {binder.shared ? 'New link' : 'Make a link'}
          </button>
          {binder.shared ? (
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => void off()}>
              Turn off the link
            </button>
          ) : null}
        </div>
      )}
      {msg ? (
        <p className="mt-1 text-[12px] text-ink-muted" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}

export function AlbumEditor({
  binder: initial,
  onBack,
  onDelete,
  onChanged,
}: {
  binder: Binder;
  onBack: () => void;
  onDelete: () => void;
  onChanged: () => void;
}) {
  const editor = useAlbumEditor(initial, onChanged);
  const { binder } = editor;
  const single = useIsMobileViewport(1023);
  const per: 1 | 2 = single ? 1 : 2;
  const [spread, setSpread] = useState(0);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [menu, setMenu] = useState<Pocket | null>(null);
  const [moving, setMoving] = useState<Pocket[]>([]);
  const [filling, setFilling] = useState<Pocket | null>(null);
  const [zoom, setZoom] = useState<Pocket | null>(null);
  const [layoutTarget, setLayoutTarget] = useState<AlbumLayout | null>(null);
  const [editingDetails, setEditingDetails] = useState(false);
  const [coverId, setCoverId] = useState(() => coverFor(binder.id, binder.cover).id);
  useEffect(() => {
    setCoverId(coverFor(binder.id, binder.cover).id);
  }, [binder.id, binder.cover]);
  const dims = dimsOf(binder);
  const layout = layoutOf(binder);
  const allPockets = useMemo(() => layoutPages(binder).flat(), [binder]);
  const counts = binder.counts;
  const cost = plannedCost(binder);
  const plannedCount = binder.slots.filter((s) => (s.kind ?? 'planned') === 'planned').length;

  const selectedPockets = allPockets.filter((p) => selected.has(p.index) && p.slot);
  const selectedIds = selectedPockets.map((p) => p.slot!.id);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void (e.shiftKey ? editor.redo() : editor.undo());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor]);

  const onMove = useCallback(
    async (from: Pocket, to: Pocket) => {
      if (!from.slot) return 'That pocket is empty.';
      return editor.move(from.slot.id, to.index, 'swap');
    },
    [editor]
  );

  const toggleLock = (p: Pocket) => {
    if (p.slot) void editor.setLocked([p.slot.id], !p.slot.locked);
  };

  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
  };

  const artChoices = binder.slots
    .filter((s) => s.kind !== 'vacant')
    .sort((a, b) => Number(b.kind === 'owned') - Number(a.kind === 'owned'))
    .slice(0, 8);

  const chooseSwatch = async (id: string) => {
    setCover(binder.id, id);
    setCoverId(id);
    try {
      editor.replace(
        await binderService.updateAlbum(binder.id, { cover: { kind: 'swatch', id } }),
        'Cover'
      );
    } catch (e) {
      // Show the cover the album really has; this browser keeps the choice for albums without one.
      setCoverId(coverFor(binder.id, binder.cover).id);
      editor.setSave({ status: 'error', message: `Cover not saved. ${(e as Error).message}` });
    }
  };

  const chooseArt = async (cardId: string) => {
    try {
      editor.replace(
        await binderService.updateAlbum(binder.id, { cover: { kind: 'art', cardId } }),
        'Cover'
      );
    } catch (e) {
      editor.setSave({ status: 'error', message: (e as Error).message });
    }
  };

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-11 items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink-primary print:hidden"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        All binders
      </button>
      <div className="print:hidden">
        <PageHeader
          title={binder.name}
          meta={`${LAYOUT_LABELS[layout]} · ${layoutPages(binder).length} pages`}
          description={binder.themeDescription ?? undefined}
          actions={
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditingDetails(true)}
              >
                <PenLine className="h-4 w-4" aria-hidden />
                Details
              </button>
              <button type="button" className="btn-secondary" onClick={() => window.print()}>
                <Printer className="h-4 w-4" aria-hidden />
                Print checklist
              </button>
              <button
                type="button"
                onClick={onDelete}
                className="btn-ghost min-h-11 min-w-11 text-loss"
                aria-label={`Delete ${binder.name}`}
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </>
          }
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-rule pb-2.5 print:hidden">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="btn-ghost min-h-11 min-w-11"
            onClick={() => void editor.undo()}
            disabled={!editor.canUndo}
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            className="btn-ghost min-h-11 min-w-11"
            onClick={() => void editor.redo()}
            disabled={!editor.canRedo}
            aria-label="Redo"
            title="Redo (Ctrl+Shift+Z)"
          >
            <Redo2 className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="segmented" role="group" aria-label="Page layout">
          {(Object.keys(ALBUM_LAYOUTS) as AlbumLayout[]).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={layout === l}
              onClick={() => l !== layout && setLayoutTarget(l)}
            >
              {LAYOUT_LABELS[l]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={cn(selectMode ? 'btn-primary' : 'btn-secondary')}
          aria-pressed={selectMode}
          onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
        >
          <CheckSquare className="h-4 w-4" aria-hidden />
          {selectMode ? 'Done selecting' : 'Select'}
        </button>
        <div className="ml-auto min-w-0">
          <SaveIndicator save={editor.save} onDismiss={() => editor.setSave({ status: 'idle' })} />
        </div>
      </div>

      {selectMode ? (
        <div
          className="sticky top-2 z-30 flex flex-wrap items-center gap-2 rounded-md border border-border-strong bg-surface-raised px-3 py-2 shadow-sm print:hidden"
          role="toolbar"
          aria-label="Selected cards"
        >
          <span className="mr-auto text-[13px]">
            {selectedIds.length ? `${selectedIds.length} selected` : 'Tap cards to select them'}
          </span>
          <button
            type="button"
            className="btn-secondary"
            disabled={!selectedIds.length}
            onClick={() => setMoving(selectedPockets)}
          >
            Move to…
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!selectedIds.length}
            onClick={() => void editor.setLocked(selectedIds, true)}
          >
            <Lock className="h-4 w-4" aria-hidden />
            Lock
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!selectedIds.length}
            onClick={() => void editor.setLocked(selectedIds, false)}
          >
            <Unlock className="h-4 w-4" aria-hidden />
            Unlock
          </button>
          <button
            type="button"
            className="btn-ghost text-loss"
            disabled={!selectedIds.length || selectedPockets.some((p) => p.slot?.locked)}
            onClick={() => {
              void editor.clear(selectedIds).then((err) => !err && setSelected(new Set()));
            }}
          >
            Empty
          </button>
        </div>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_16rem] print:hidden">
        <div className="min-w-0 space-y-5">
          <BinderPages
            binder={binder}
            per={per}
            spread={spread}
            onSpread={setSpread}
            busy={editor.save.status === 'saving'}
            onMove={onMove}
            onOpenPocket={setMenu}
            onZoom={setZoom}
            onToggleLock={toggleLock}
            selectMode={selectMode}
            selected={selected}
            onToggleSelect={(p) =>
              setSelected((s) => {
                const n = new Set(s);
                if (n.has(p.index)) n.delete(p.index);
                else n.add(p.index);
                return n;
              })
            }
          />
          <PageStrip binder={binder} per={per} spread={spread} onSpread={setSpread} />
        </div>
        <aside className="space-y-4 text-[13px]">
          <div className="border-t border-rule pt-2.5">
            <p className="text-[13px] font-medium">In this album</p>
            <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-y-1 font-mono tabular-nums">
              <dt className="font-sans text-gold">Copies you own</dt>
              <dd>
                {counts?.owned ??
                  binder.slots.filter((s) => s.kind === 'owned' && !s.mirror).length}
              </dd>
              <dt className="font-sans text-ink-secondary">Planned prints</dt>
              <dd>{counts?.planned ?? plannedCount}</dd>
              {counts?.mirrors ? (
                <>
                  <dt className="font-sans text-ink-secondary">Mirrors (not counted)</dt>
                  <dd>{counts.mirrors}</dd>
                </>
              ) : null}
              {counts?.vacant ? (
                <>
                  <dt className="font-sans text-warn">Open after a sale</dt>
                  <dd>{counts.vacant}</dd>
                </>
              ) : null}
              <dt className="font-sans text-ink-muted">Empty pockets</dt>
              <dd>
                {counts?.empty ??
                  Math.max(0, layoutPages(binder).length * dims.perPage - binder.slots.length)}
              </dd>
            </dl>
          </div>
          <div className="border-t border-rule pt-2.5">
            <p className="text-[13px] font-medium">Planned prints still to buy</p>
            <p className="font-mono text-[22px] font-medium tabular-nums">
              {cost.priced ? formatCurrency(cost.cents / 100) : 'No prices on file'}
            </p>
            <p className="text-[12px] text-ink-muted">
              {plannedCount
                ? `Prices saved when each print was planned${cost.priced < plannedCount ? `; ${plannedCount - cost.priced} had no price and are not in the total` : ''}. Today’s market may differ.`
                : 'Nothing planned is left to buy.'}
            </p>
            <WantPlanned binder={binder} />
          </div>
          <div className="border-t border-rule pt-2.5">
            <p className="text-[13px] font-medium">Cover</p>
            <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Cover colour">
              {BINDER_COVERS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={binder.cover?.kind !== 'art' && coverId === c.id}
                  aria-label={c.label}
                  title={c.label}
                  onClick={() => void chooseSwatch(c.id)}
                  className={cn(
                    'h-9 w-9 rounded-full ring-offset-2 ring-offset-[var(--surface-base)] transition-transform active:scale-90',
                    binder.cover?.kind !== 'art' &&
                      coverId === c.id &&
                      'ring-2 ring-[var(--ink-primary)]'
                  )}
                  style={{ background: c.bg }}
                />
              ))}
            </div>
            {artChoices.length ? (
              <>
                <p className="mt-3 text-[12px] text-ink-muted">
                  Or the art of a card in this album
                </p>
                <div
                  className="mt-1.5 grid grid-cols-4 gap-1.5"
                  role="radiogroup"
                  aria-label="Cover art"
                >
                  {artChoices.map((s) => {
                    const p = allPockets.find((x) => x.slot?.id === s.id);
                    if (!p) return null;
                    const on = binder.cover?.kind === 'art' && binder.cover.cardId === s.cardId;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        aria-label={`Use ${p.card?.cardName ?? s.cardId} as the cover`}
                        onClick={() => void chooseArt(s.cardId)}
                        className={cn(
                          'rounded-[6%] p-0.5',
                          on && 'ring-2 ring-[var(--ink-primary)]'
                        )}
                      >
                        <CardArt card={pocketCard(p)} flat />
                      </button>
                    );
                  })}
                </div>
              </>
            ) : null}
          </div>
          <ShareControl binder={binder} onChanged={onChanged} />
        </aside>
      </div>

      {createPortal(<Checklist binder={binder} />, document.body)}

      <PocketDialog
        binder={binder}
        pocket={menu}
        onClose={() => setMenu(null)}
        onMoveTo={(p) => setMoving([p])}
        onLock={toggleLock}
        onFill={setFilling}
        onRemove={(p) => p.slot && void editor.clear([p.slot.id])}
        onZoom={setZoom}
      />
      <MoveToDialog
        binder={binder}
        pockets={moving}
        onClose={() => setMoving([])}
        onMove={(to, mode) => {
          const ids = moving.map((p) => p.slot?.id).filter((x): x is number => x != null);
          setMoving([]);
          if (ids.length > 1) {
            void editor.moveSelection(ids, to).then((err) => !err && exitSelect());
          } else if (ids[0] != null) {
            void editor.move(ids[0], to, mode);
          }
        }}
      />
      <FillDialog
        binder={binder}
        pocket={filling}
        onClose={() => setFilling(null)}
        onFilled={(b, label) => editor.replace(b, label)}
      />
      <AlbumDetailsDialog
        binder={binder}
        isOpen={editingDetails}
        onClose={() => setEditingDetails(false)}
        onSaved={(b) => {
          editor.replace(b, 'Details');
          onChanged();
        }}
      />
      <LayoutDialog
        binder={binder}
        layout={layoutTarget}
        onClose={() => setLayoutTarget(null)}
        onApplied={(b) => editor.replace(b, 'Layout')}
      />
      <CardSpotlight
        card={zoom ? pocketCard(zoom) : null}
        onClose={() => setZoom(null)}
        title={zoom?.card?.cardName ?? 'Card'}
      >
        {zoom ? (
          <p className="text-[13.5px] text-white/70">{pocketLabel(zoom, dims.perPage)}</p>
        ) : null}
      </CardSpotlight>
    </div>
  );
}
