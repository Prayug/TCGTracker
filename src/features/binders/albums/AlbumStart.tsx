import { useState } from 'react';
import { PenLine, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AlbumLayout, Binder } from '../types';
import { ALBUM_LAYOUTS, LAYOUT_LABELS } from '../binderLayout';
import { BINDER_COVERS } from '../binderCovers';
import { binderService } from '../services/binderService';

const LAYOUTS = Object.keys(ALBUM_LAYOUTS) as AlbumLayout[];

/** A page of empty sleeves in the given layout. */
function SleevePage({ layout, className }: { layout: AlbumLayout; className?: string }) {
  const dims = ALBUM_LAYOUTS[layout];
  return (
    <div
      className={cn('grid gap-2', className)}
      style={{ gridTemplateColumns: `repeat(${dims.cols}, minmax(0, 1fr))` }}
      aria-hidden
    >
      {Array.from({ length: dims.perPage }).map((_, i) => (
        <span key={i} className="sleeve sleeve-empty block aspect-[63/88]" />
      ))}
    </div>
  );
}

/** Pick a page layout by its shape, not its name. */
export function LayoutPicker({
  value,
  onChange,
  name = 'album-layout',
}: {
  value: AlbumLayout;
  onChange: (l: AlbumLayout) => void;
  name?: string;
}) {
  return (
    <div role="radiogroup" aria-label="Page layout" className="grid grid-cols-3 gap-2">
      {LAYOUTS.map((l) => {
        const dims = ALBUM_LAYOUTS[l];
        const on = value === l;
        return (
          <label
            key={l}
            className={cn(
              'flex min-h-11 cursor-pointer flex-col items-center gap-1.5 rounded-md border p-2 text-[12.5px] focus-within:outline focus-within:outline-2 focus-within:outline-accent',
              on
                ? 'border-ink-primary bg-surface-selected'
                : 'border-border-subtle hover:border-border-strong'
            )}
          >
            <input
              type="radio"
              name={name}
              value={l}
              checked={on}
              onChange={() => onChange(l)}
              className="sr-only"
            />
            {/* Icons differ in height; centring them keeps the three labels on one line. */}
            <span className="flex flex-1 items-center" aria-hidden>
              <span
                className="grid w-10 gap-[2px]"
                style={{ gridTemplateColumns: `repeat(${dims.cols}, minmax(0, 1fr))` }}
              >
                {Array.from({ length: dims.perPage }).map((_, i) => (
                  <span
                    key={i}
                    className="block aspect-[63/88] rounded-[2px] bg-[var(--rule-strong)]"
                  />
                ))}
              </span>
            </span>
            <span>{LAYOUT_LABELS[l]}</span>
            <span className="sr-only">
              {dims.cols} across, {dims.rows} down
            </span>
          </label>
        );
      })}
    </div>
  );
}

/** An open album in the chosen layout: what it will look like before the first card goes in. */
export function OpenAlbumPreview({ layout }: { layout: AlbumLayout }) {
  const narrow = ALBUM_LAYOUTS[layout].cols === 2;
  return (
    <div
      aria-hidden
      className={cn(
        'binder-shell mx-auto w-full rounded-[22px] p-3',
        narrow ? 'max-w-[30rem]' : 'max-w-[40rem]'
      )}
      style={{ background: BINDER_COVERS[1].bg }}
    >
      <div className="relative grid grid-cols-2">
        {[0, 1].map((side) => (
          <div
            key={side}
            className={cn('binder-page p-4', side === 0 ? 'rounded-l-xl' : 'rounded-r-xl')}
          >
            <SleevePage layout={layout} />
          </div>
        ))}
        <span className="absolute inset-y-0 left-1/2 w-px bg-black/30" />
        {[0.18, 0.5, 0.82].map((t) => (
          <span
            key={t}
            className="binder-ring absolute left-1/2 h-4 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{ top: `${t * 100}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/** Start an empty album by hand: a name, a game, a page layout and how many pages. */
export function NewAlbumForm({
  onCreated,
  onCancel,
  defaultGame = 'pokemon',
}: {
  onCreated: (b: Binder) => void;
  onCancel?: () => void;
  defaultGame?: 'pokemon' | 'onepiece';
}) {
  const [name, setName] = useState('');
  const [game, setGame] = useState<'pokemon' | 'onepiece'>(defaultGame);
  const [layout, setLayout] = useState<AlbumLayout>('3x3');
  const [pages, setPages] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const per = ALBUM_LAYOUTS[layout].perPage;

  return (
    <form
      aria-label="New album"
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) {
          setError('Give the album a name.');
          return;
        }
        setBusy(true);
        setError(null);
        try {
          onCreated(await binderService.createAlbum({ name: name.trim(), game, layout, pages }));
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="block text-[13px]">
        Name
        <input
          className="input mt-1"
          value={name}
          maxLength={80}
          placeholder="Eeveelutions, Straw Hat crew, Japanese promos…"
          onChange={(e) => setName(e.target.value)}
          aria-invalid={Boolean(error && !name.trim())}
        />
      </label>
      <fieldset>
        <legend className="text-[13px]">Game</legend>
        <div className="segmented mt-1" role="group" aria-label="Game">
          {(['pokemon', 'onepiece'] as const).map((g) => (
            <button key={g} type="button" aria-pressed={game === g} onClick={() => setGame(g)}>
              {g === 'pokemon' ? 'Pokémon' : 'One Piece'}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-[13px]">Pages</legend>
        <div className="mt-1">
          <LayoutPicker value={layout} onChange={setLayout} />
        </div>
      </fieldset>
      <label className="block text-[13px]">
        How many pages
        <span className="mt-1 flex items-center gap-3">
          <input
            type="number"
            className="input w-24"
            min={1}
            max={200}
            value={pages}
            onChange={(e) => setPages(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
          />
          <span className="font-mono text-[12.5px] tabular-nums text-ink-muted">
            {pages * per} pockets
          </span>
        </span>
      </label>
      {error ? (
        <p className="text-[13px] text-loss" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn-primary" disabled={busy}>
          <Plus className="h-4 w-4" aria-hidden />
          {busy ? 'Creating…' : 'Create album'}
        </button>
        {onCancel ? (
          <button type="button" className="btn-ghost" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** Signed out: show how an album will look, let them describe one, and say where albums are kept. */
export function GuestAlbums({
  onSignIn,
  onDescribe,
}: {
  onSignIn: () => void;
  onDescribe: () => void;
}) {
  const [layout, setLayout] = useState<AlbumLayout>('3x3');
  const per = ALBUM_LAYOUTS[layout].perPage;
  return (
    <section className="grid items-center gap-10 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <OpenAlbumPreview layout={layout} />
      <div>
        <h2 className="font-display text-[clamp(1.9rem,3.6vw,2.8rem)] leading-[1.04]">
          Lay out an album before you fill it
        </h2>
        <p className="mt-2 max-w-[52ch] text-[14px] text-ink-secondary">
          Choose the pages you actually use. Each pocket holds one copy you own, a print you plan to
          buy, or stays open after a sale, so the album never counts a card twice.
        </p>
        <div className="mt-4 max-w-sm">
          <LayoutPicker value={layout} onChange={setLayout} name="guest-layout" />
          <p className="mt-1.5 text-[12.5px] text-ink-muted">
            {per} pockets a page, {per * 2} across an open spread.
          </p>
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="button" onClick={onSignIn} className="btn-primary">
            <Plus className="h-4 w-4" aria-hidden />
            Sign in to start an album
          </button>
          <button type="button" onClick={onDescribe} className="btn-secondary">
            <PenLine className="h-4 w-4" aria-hidden />
            Describe a theme
          </button>
        </div>
        <p className="mt-3 text-[12.5px] text-ink-muted">
          Albums are kept in your account so they follow you between devices. Planning a page works
          without signing in.
        </p>
      </div>
    </section>
  );
}
