/* @refresh reset */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useGame } from '../../../contexts/GameContext';
import { useAuth } from '../../../hooks/useAuth';
import { dismissDeal, fetchSavedDeals, saveDeal, unsaveDeal } from '../../../services/dealsApi';
import type { Deal, DealGame, SavedEbayDeal } from '../types';

function isAbort(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return (err as { code?: string }).code === 'ERR_CANCELED';
  }
  return false;
}

export function useSavedDeals() {
  const { game } = useGame();
  const { isAuthenticated, openAuthModal } = useAuth();
  // Rows are kept with the game they were read for, so a game switch never shows
  // the other game's saved listings, even for the moment before the new list arrives.
  const [store, setStore] = useState<{ game: DealGame; rows: SavedEbayDeal[] } | null>(null);
  const [loading, setLoading] = useState(false);
  /** The game whose last load failed: its list is not known to be complete (never "none saved"). */
  const [failedFor, setFailedFor] = useState<DealGame | null>(null);
  /** What happened to the last save or remove, when it did not go through. */
  const [actionError, setActionError] = useState<string | null>(null);
  /** Only the newest load may write: a late answer for an earlier load is dropped. */
  const latest = useRef(0);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const mine = (latest.current += 1);
      if (!isAuthenticated) {
        setStore(null);
        setFailedFor(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const rows = await fetchSavedDeals(game, signal);
        if (!signal?.aborted && mine === latest.current) {
          setStore({ game, rows });
          setFailedFor(null);
        }
      } catch (err) {
        if (!isAbort(err) && !signal?.aborted && mine === latest.current) setFailedFor(game);
      } finally {
        if (!signal?.aborted && mine === latest.current) setLoading(false);
      }
    },
    [game, isAuthenticated]
  );

  useEffect(() => {
    const controller = new AbortController();
    setActionError(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const saved = useMemo(() => (store?.game === game ? store.rows : []), [store, game]);

  const toggleSave = useCallback(
    async (deal: Deal) => {
      if (!isAuthenticated) {
        openAuthModal('login');
        return;
      }
      const existing = saved.some((row) => row.ebayListingId === deal.listingId);
      setActionError(null);
      try {
        if (existing) await unsaveDeal(deal.listingId);
        else await saveDeal(deal, game);
      } catch {
        setActionError(
          existing
            ? `Could not remove ${deal.cardName} from Saved. Try again.`
            : `Could not save ${deal.cardName}. Try again.`
        );
        return;
      }
      await load();
    },
    [game, isAuthenticated, load, openAuthModal, saved]
  );

  /** Unsave by listing id, for saved rows the current feed no longer carries. */
  const remove = useCallback(
    async (listingId: string) => {
      if (!isAuthenticated) return;
      setActionError(null);
      try {
        await unsaveDeal(listingId);
      } catch {
        setActionError('Could not remove that listing from Saved. Try again.');
        return;
      }
      await load();
    },
    [isAuthenticated, load]
  );

  const dismiss = useCallback(
    async (listingId: string) => {
      if (!isAuthenticated) return;
      await dismissDeal(listingId, game);
      await load();
    },
    [game, isAuthenticated, load]
  );

  const savedIds = useMemo(() => new Set(saved.map((row) => row.ebayListingId)), [saved]);

  return {
    saved,
    savedIds,
    loading,
    failed: failedFor === game,
    actionError,
    toggleSave,
    remove,
    dismiss,
    refresh: () => void load(),
    isAuthenticated,
  };
}
