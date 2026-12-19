import { useEffect, useState } from 'react';
import { ErrorState, LoadingTiles } from '../../../components/exchange/States';
import type { SharedAlbum } from '../types';
import { sharedAsBinder } from './sharedAlbum';
import { LAYOUT_LABELS, layoutPages } from '../binderLayout';
import { PocketFace } from '../components/BinderPages';
import { binderService } from '../services/binderService';

/** The private read-only preview behind a share link. Works signed out; shows no prices or account data. */
export function SharedAlbumView({ token }: { token: string }) {
  const [album, setAlbum] = useState<SharedAlbum | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setAlbum(null);
    setError(null);
    binderService
      .getShared(token)
      .then((a) => live && setAlbum(a))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [token]);

  if (error) {
    return (
      <ErrorState title="This preview link is not active">
        The owner may have turned it off or made a new one. Ask them for the current link.
      </ErrorState>
    );
  }
  if (!album) return <LoadingTiles count={6} label="Opening the album" />;

  const binder = sharedAsBinder(album);
  const pages = layoutPages(binder);
  const owned = album.pockets.filter((p) => p.kind === 'owned' && !p.mirror).length;
  const planned = album.pockets.filter((p) => p.kind === 'planned').length;
  return (
    <div className="space-y-6">
      <header>
        <p className="text-[12.5px] text-ink-muted">Shared album, read-only</p>
        <h1 className="font-display text-[clamp(1.8rem,3.2vw,2.6rem)] leading-tight">
          {album.name}
        </h1>
        <p className="mt-1 text-[13px] text-ink-secondary">
          {LAYOUT_LABELS[album.layout]} pages · {pages.length} page{pages.length === 1 ? '' : 's'} ·{' '}
          {owned} owned · {planned} planned
          {album.themeDescription ? ` · ${album.themeDescription}` : ''}
        </p>
      </header>
      <ol className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
        {pages.map((page, i) => (
          <li key={i}>
            <div className="binder-page rounded-xl p-3 sm:p-4">
              <div
                className="grid gap-x-2 gap-y-1"
                style={{ gridTemplateColumns: `repeat(${album.cols}, minmax(0, 1fr))` }}
              >
                {page.map((p) => (
                  <PocketFace key={p.index} pocket={p} caption />
                ))}
              </div>
            </div>
            <p className="mt-1 font-mono text-[11px] text-ink-muted">Page {i + 1}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
