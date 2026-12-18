import { useCallback, useState } from 'react';
import type { Binder } from '../types';
import { binderService } from '../services/binderService';
import { usePlannerSession } from '../planner/session';
import type { PlannerOptions, PlannerPlan } from '../planner/types';

/**
 * The binder library calls plus the planner session. The planner itself lives
 * in planner/session.ts so the prompt panel and the page review share one
 * plan; this hook keeps the shape the binder page has always used.
 */
export function useBinderPlanner() {
  const session = usePlannerSession();
  const [binders, setBinders] = useState<Binder[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);

  const fetchConstraints = useCallback(
    (): Promise<PlannerOptions | null> => session.fetchOptions(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  /** Plans from the prompt typed in the planner (the argument is the prompt text, if any). */
  const generatePlan = useCallback(
    (prompt?: string): Promise<PlannerPlan | null> => session.planFromPrompt(prompt),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const listBinders = useCallback(async () => {
    try {
      const result = await binderService.listBinders();
      setBinders(result);
      return result;
    } catch (err: unknown) {
      // Guests get 401: keep an empty list without blocking the planner.
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (!msg.includes('401') && !msg.includes('No token')) setLibraryError(msg);
      return [];
    }
  }, []);

  /** Saves the plan (the server re-checks every subtotal and price) and makes it an album. */
  const createBinderWithPlan = useCallback(
    async (name: string): Promise<{ id: number } | null> => {
      const saved = await session.save(name);
      if (!saved) return null;
      await listBinders();
      return saved.binder ?? (saved.plan.binderId ? { id: saved.plan.binderId } : null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [listBinders]
  );

  const deleteBinder = useCallback(async (id: number) => {
    try {
      await binderService.deleteBinder(id);
      setBinders((prev) => prev.filter((b) => b.id !== id));
      return true;
    } catch (err: unknown) {
      setLibraryError(err instanceof Error ? err.message : 'Failed to delete binder');
      return false;
    }
  }, []);

  const commitToVault = useCallback(async (id: number) => {
    setCommitting(true);
    try {
      return await binderService.commitToVault(id);
    } catch (err: unknown) {
      setLibraryError(err instanceof Error ? err.message : 'Failed to commit to vault');
      return 0;
    } finally {
      setCommitting(false);
    }
  }, []);

  const commitToWishlist = useCallback(async (id: number) => {
    setCommitting(true);
    try {
      return await binderService.commitToWishlist(id);
    } catch (err: unknown) {
      setLibraryError(err instanceof Error ? err.message : 'Failed to commit to wishlist');
      return [];
    } finally {
      setCommitting(false);
    }
  }, []);

  const clearError = useCallback(() => {
    setLibraryError(null);
    session.clearError();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    loading: session.loading,
    saving: session.saving,
    committing,
    error: session.error ?? libraryError,
    plan: session.plan,
    constraintOptions: session.options,
    binders,
    fetchConstraints,
    generatePlan,
    createBinderWithPlan,
    listBinders,
    deleteBinder,
    commitToVault,
    commitToWishlist,
    setError: setLibraryError,
    clearError,
  };
}
