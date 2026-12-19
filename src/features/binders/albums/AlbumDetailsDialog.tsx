import { useState } from 'react';
import { Modal } from '../../../components/common/Modal';
import { binderService } from '../services/binderService';
import { MAX_ALBUM_PAGES, dimsOf, layoutPages, minimumPages } from '../binderLayout';
import type { Binder } from '../types';

interface AlbumDetailsProps {
  binder: Binder;
  isOpen: boolean;
  onClose: () => void;
  onSaved: (next: Binder) => void;
}

/** Rename an album, describe its theme and set how many pages it has. */
export function AlbumDetailsDialog(props: AlbumDetailsProps) {
  return (
    <Modal isOpen={props.isOpen} onClose={props.onClose} size="small" ariaLabel="Album details">
      <h2 className="font-display text-[24px] leading-tight">Album details</h2>
      {/* Mounted per opening, so the form starts from the album as it is now. */}
      {props.isOpen ? <DetailsForm {...props} /> : null}
    </Modal>
  );
}

function DetailsForm({ binder, onClose, onSaved }: AlbumDetailsProps) {
  const dims = dimsOf(binder);
  const fewest = minimumPages(binder);
  const [name, setName] = useState(binder.name);
  const [theme, setTheme] = useState(binder.themeDescription ?? '');
  const [pages, setPages] = useState(() => layoutPages(binder).length);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const trimmed = name.trim();
  const tooFew = pages < fewest;

  const save = async () => {
    if (!trimmed || tooFew) return;
    setBusy(true);
    setProblem(null);
    try {
      // No version check: these fields do not move cards, and the server refuses
      // to remove a page that holds cards in the album as it is now.
      const next = await binderService.updateAlbum(binder.id, {
        name: trimmed,
        themeDescription: theme.trim() ? theme.trim() : null,
        pages,
      });
      onSaved(next);
      onClose();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Not saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="mt-4 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="block text-[13px]">
        Name
        <input
          className="input mt-1"
          value={name}
          maxLength={80}
          required
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="block text-[13px]">
        Theme <span className="text-ink-muted">(optional)</span>
        <textarea
          className="input mt-1 min-h-[4.5rem] py-2"
          value={theme}
          maxLength={300}
          onChange={(e) => setTheme(e.target.value)}
        />
      </label>
      <label className="block text-[13px]">
        Pages
        <span className="mt-1 flex items-center gap-3">
          <input
            type="number"
            className="input w-28"
            min={fewest}
            max={MAX_ALBUM_PAGES}
            value={pages}
            aria-describedby="album-pages-note"
            onChange={(e) =>
              setPages(Math.max(1, Math.min(MAX_ALBUM_PAGES, Number(e.target.value) || 1)))
            }
          />
          <span className="font-mono text-[12.5px] tabular-nums text-ink-muted">
            {pages * dims.perPage} pockets
          </span>
        </span>
      </label>
      <p
        id="album-pages-note"
        className={tooFew ? 'text-[13px] text-loss' : 'text-[12.5px] text-ink-muted'}
        role={tooFew ? 'alert' : undefined}
      >
        {tooFew
          ? `Page ${fewest} still holds cards. Move them to an earlier page before removing it.`
          : fewest > 1
            ? `Cards sit on pages 1 to ${fewest}, so the album keeps at least ${fewest} pages.`
            : 'Pages you add start empty.'}
      </p>
      {problem ? (
        <p role="alert" className="text-[13px] text-loss">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy || !trimmed || tooFew}>
          {busy ? 'Saving…' : 'Save details'}
        </button>
      </div>
    </form>
  );
}
