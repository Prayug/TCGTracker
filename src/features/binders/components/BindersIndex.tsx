import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PenLine, Plus, X } from 'lucide-react';
import { BinderPlanner } from './BinderPlanner';
import { BinderPlanReview } from './BinderPlanReview';
import { PagePreview } from './BinderPages';
import { LAYOUT_LABELS, dimsOf, layoutOf, layoutPages, pocketCard } from '../binderLayout';
import { coverFor } from '../binderCovers';
import { CardArt } from '../../../components/exchange/CardArt';
import { ErrorState } from '../../../components/exchange/States';
import { cn } from '@/lib/utils';
import { useBinderPlanner } from '../hooks/useBinderPlanner';
import { binderService } from '../services/binderService';
import { useToast } from '../../../components/common/Toast';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { PageHeader, PageShell } from '../../../components/layout/PageShell';
import { useAuth } from '../../../hooks/useAuth';
import { useGame } from '../../../contexts/GameContext';
import type { Binder } from '../types';
import { AlbumEditor } from '../albums/AlbumEditor';
import { GuestAlbums, NewAlbumForm, OpenAlbumPreview } from '../albums/AlbumStart';
import { SharedAlbumView } from '../albums/SharedAlbumView';

/**
 * Binder library and editor. Albums are shown as objects (cover, spine,
 * first page); opening one shows its pages for arranging. Signed out, the
 * page shows how an album will look and the planner; a shared preview link
 * (`?preview=`) opens read-only without an account.
 */
export const BindersIndex: React.FC = () => {
  const planner = useBinderPlanner();
  const { fetchConstraints } = planner;
  // The library is loaded here, not through the planner, so a failed load
  // shows as unavailable instead of as an empty shelf.
  const [binders, setBinders] = useState<Binder[]>([]);
  const { showToast } = useToast();
  const { user, openAuthModal } = useAuth();
  const { game: appGame } = useGame();
  const [params, setParams] = useSearchParams();
  const openId = Number(params.get('b')) || null;
  const planning = params.get('new') === '1';
  const creating = params.get('new') === 'album';
  const previewToken = params.get('preview');
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const signedIn = Boolean(user);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setBinders(await binderService.listBinders());
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (previewToken) return;
    if (signedIn) void load();
    else setLoaded(true);
    void fetchConstraints();
  }, [signedIn, previewToken, load, fetchConstraints]);

  const go = (patch: Record<string, string | null>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v == null) next.delete(k);
        else next.set(k, v);
      }
      return next;
    });

  if (previewToken) {
    return (
      <PageShell wide className="space-y-8">
        <SharedAlbumView token={previewToken} />
      </PageShell>
    );
  }

  const open = signedIn ? (binders.find((b) => b.id === openId) ?? null) : null;

  const save = async (name: string) => {
    const saved = await planner.createBinderWithPlan(name);
    if (saved) {
      await load();
      showToast('Binder saved', 'success');
      go({ new: null, b: String(saved.id) });
    }
  };

  const remove = async () => {
    if (deleteId == null) return;
    if (await planner.deleteBinder(deleteId)) {
      showToast('Binder deleted', 'info');
      setBinders((list) => list.filter((b) => b.id !== deleteId));
      if (openId === deleteId) go({ b: null });
    }
    setDeleteId(null);
  };

  const plannerPanel = planning ? (
    <section
      aria-label="Binder planner"
      className="grid gap-8 border-b border-rule pb-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
    >
      <BinderPlanner
        loading={planner.loading}
        error={planner.error}
        plan={planner.plan}
        constraintOptions={planner.constraintOptions}
        generatePlan={planner.generatePlan}
        fetchConstraints={planner.fetchConstraints}
        clearError={planner.clearError}
      />
      <div>
        {planner.plan && planner.plan.filledSlots > 0 ? (
          <BinderPlanReview plan={planner.plan} onSave={save} saving={planner.saving} />
        ) : (
          <OpenAlbumPreview layout="3x3" />
        )}
        {!signedIn ? (
          <p className="mt-3 text-[12.5px] text-ink-muted">
            You can plan as a guest.{' '}
            <button
              type="button"
              onClick={() => openAuthModal('login')}
              className="text-accent hover:underline"
            >
              Sign in
            </button>{' '}
            to save binders to your account.
          </p>
        ) : null}
      </div>
    </section>
  ) : null;

  return (
    <PageShell wide className="space-y-8">
      {open ? (
        <AlbumEditor
          key={open.id}
          binder={open}
          onBack={() => go({ b: null })}
          onDelete={() => setDeleteId(open.id)}
          onChanged={() => void load()}
        />
      ) : (
        <>
          <PageHeader
            title="Binders"
            meta={
              signedIn && binders.length
                ? `${binders.length} album${binders.length === 1 ? '' : 's'}`
                : undefined
            }
            actions={
              signedIn ? (
                <>
                  <button
                    type="button"
                    onClick={() => go({ new: creating ? null : 'album' })}
                    className={creating ? 'btn-secondary' : 'btn-primary'}
                    aria-expanded={creating}
                  >
                    {creating ? (
                      <X className="h-4 w-4" aria-hidden />
                    ) : (
                      <Plus className="h-4 w-4" aria-hidden />
                    )}
                    {creating ? 'Close' : 'New album'}
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ new: planning ? null : '1' })}
                    className="btn-secondary"
                    aria-expanded={planning}
                  >
                    {planning ? (
                      <X className="h-4 w-4" aria-hidden />
                    ) : (
                      <PenLine className="h-4 w-4" aria-hidden />
                    )}
                    {planning ? 'Close planner' : 'Describe a theme'}
                  </button>
                </>
              ) : planning ? (
                <button type="button" onClick={() => go({ new: null })} className="btn-secondary">
                  <X className="h-4 w-4" aria-hidden />
                  Close planner
                </button>
              ) : null
            }
          />

          {!signedIn ? (
            <>
              {plannerPanel}
              {!planning ? (
                <GuestAlbums
                  onSignIn={() => openAuthModal('login')}
                  onDescribe={() => go({ new: '1' })}
                />
              ) : null}
            </>
          ) : (
            <>
              {creating ? (
                <section
                  aria-label="New album"
                  className="grid gap-8 border-b border-rule pb-8 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]"
                >
                  <NewAlbumForm
                    defaultGame={appGame}
                    onCreated={(b) => {
                      showToast(`${b.name} is ready`, 'success');
                      void load();
                      go({ new: null, b: String(b.id) });
                    }}
                    onCancel={() => go({ new: null })}
                  />
                  <p className="self-center text-[13.5px] text-ink-secondary lg:max-w-[40ch]">
                    An album starts empty. Put copies you own straight into pockets, plan prints you
                    still need, and change the page layout later without losing a card.
                  </p>
                </section>
              ) : null}
              {plannerPanel}

              {!loaded ? (
                <div
                  className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:grid-cols-4"
                  aria-busy="true"
                >
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="skeleton aspect-[4/5] rounded-md" />
                  ))}
                </div>
              ) : loadError ? (
                <ErrorState title="Your albums did not load" onRetry={() => void load()}>
                  {loadError}
                </ErrorState>
              ) : binders.length === 0 && !planning && !creating ? (
                <section className="grid items-center gap-10 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                  <OpenAlbumPreview layout="3x3" />
                  <div>
                    <h2 className="font-display text-[clamp(1.8rem,3.4vw,2.8rem)] leading-[1.04]">
                      Start your first album
                    </h2>
                    <p className="mt-2 max-w-[52ch] text-[14px] text-ink-secondary">
                      Name it and pick 4, 9 or 12-pocket pages, or describe a theme and a budget and
                      let the planner fill a page with real catalog cards.
                    </p>
                    <div className="mt-5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => go({ new: 'album' })}
                        className="btn-primary"
                      >
                        <Plus className="h-4 w-4" aria-hidden />
                        New album
                      </button>
                      <button
                        type="button"
                        onClick={() => go({ new: '1' })}
                        className="btn-secondary"
                      >
                        <PenLine className="h-4 w-4" aria-hidden />
                        Describe a theme
                      </button>
                    </div>
                  </div>
                </section>
              ) : (
                <ul className="grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {binders.map((b) => (
                    <li key={b.id}>
                      <Album binder={b} onOpen={() => go({ b: String(b.id), new: null })} />
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}

      <ConfirmDialog
        isOpen={deleteId !== null}
        title="Delete this binder?"
        message="The binder and its pages are removed. Copies in your vault stay there, and nothing is sold or bought."
        confirmLabel="Delete binder"
        variant="destructive"
        onConfirm={() => void remove()}
        onCancel={() => setDeleteId(null)}
      />
    </PageShell>
  );
};

/** An album as an object: its cover (a colour or a card's art) with a label plate that opens a little on hover. */
function Album({ binder, onOpen }: { binder: Binder; onOpen: () => void }) {
  const pages = layoutPages(binder);
  const cover = coverFor(binder.id, binder.cover);
  const owned =
    binder.counts?.owned ?? binder.slots.filter((s) => s.kind === 'owned' && !s.mirror).length;
  const planned =
    binder.counts?.planned ??
    binder.slots.filter((s) => (s.kind ?? 'planned') === 'planned').length;
  const art =
    binder.cover?.kind === 'art'
      ? pages.flat().find((p) => p.card?.cardId === binder.cover?.cardId)
      : pages.flat().find((p) => p.card?.imageSmall || p.card?.imageLarge);
  const dims = dimsOf(binder);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group block w-full text-left [perspective:1200px]"
    >
      <span className="relative block aspect-[5/7]">
        {/* First page, revealed when the cover swings */}
        <span className="binder-page absolute inset-0 overflow-hidden rounded-xl p-3">
          <PagePreview binder={binder} />
        </span>
        <span
          className="binder-shell absolute inset-0 flex origin-left flex-col justify-between rounded-xl p-3 transition-transform sm:p-4 duration-200 ease-out [transform-style:preserve-3d] motion-safe:group-hover:[transform:rotateY(-24deg)] motion-safe:group-focus-visible:[transform:rotateY(-24deg)]"
          style={{ background: cover.bg, color: cover.ink }}
        >
          <span aria-hidden className="absolute inset-y-0 left-0 w-4 rounded-l-xl bg-black/25" />
          <span className="relative ml-3 font-mono text-[10.5px] leading-snug opacity-80 sm:text-[11px]">
            {LAYOUT_LABELS[layoutOf(binder)]} · {pages.length} page{pages.length === 1 ? '' : 's'}
          </span>
          {art ? (
            <span
              className={cn(
                'relative mx-auto rounded-[6%] bg-black/25 p-[4%] shadow-[inset_0_2px_8px_rgba(0,0,0,0.5)]',
                binder.cover?.kind === 'art' ? 'w-[58%]' : 'w-[46%]'
              )}
            >
              <CardArt card={pocketCard(art)} />
            </span>
          ) : (
            <span
              aria-hidden
              className={cn('relative mx-auto grid gap-1', dims.rows > 3 ? 'w-[36%]' : 'w-[46%]')}
              style={{ gridTemplateColumns: `repeat(${dims.cols}, minmax(0, 1fr))` }}
            >
              {Array.from({ length: dims.perPage }).map((_, i) => (
                <span key={i} className="block aspect-[63/88] rounded-[3px] bg-black/20" />
              ))}
            </span>
          )}
          <span className="relative ml-3 rounded-lg bg-black/20 px-2.5 py-2 sm:px-3">
            <span className="line-clamp-2 font-display text-[16px] leading-tight [overflow-wrap:anywhere] sm:text-[18px]">
              {binder.name}
            </span>
            <span className="mt-0.5 block text-[12px] leading-snug opacity-80">
              {owned} owned · {planned} planned
            </span>
          </span>
        </span>
      </span>
    </button>
  );
}
