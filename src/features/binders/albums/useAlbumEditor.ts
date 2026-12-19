import { useCallback, useEffect, useRef, useState } from 'react';
import type { Binder } from '../types';
import {
  EMPTY_HISTORY,
  arrangementOf,
  inversePlacements,
  moveMany,
  movePocket,
  recordStep,
  redoStep,
  undoStep,
  type AlbumHistory,
  type AlbumStep,
  type MoveResult,
} from '../binderLayout';
import { AlbumApiError, binderService } from '../services/binderService';

export type SaveState =
  | { status: 'idle' }
  | { status: 'saving'; label: string }
  | { status: 'saved'; at: Date; label: string }
  | { status: 'error'; message: string; retry?: () => void }
  | { status: 'conflict'; message: string; retry?: () => void };

const CHANNEL = 'tcg-albums';
const NOTHING_TO_MOVE = 'Nothing to move.';

/** Tell other tabs an album changed, so they reload it before their next edit. */
function broadcast(binder: Binder) {
  try {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(CHANNEL);
    ch.postMessage({ id: binder.id, version: binder.version ?? 1 });
    ch.close();
  } catch {
    /* other tabs will see the change on their next save */
  }
}

const arrangeIntent = (compute: (b: Binder) => MoveResult, label: string) => (b: Binder) => {
  const before = arrangementOf(b);
  const r = compute(b);
  if (!r.ok) return r.reason;
  if (r.placements.length === 0) return NOTHING_TO_MOVE;
  const step: AlbumStep = {
    kind: 'arrange',
    label,
    forward: r.placements,
    backward: inversePlacements(before, r.placements),
  };
  return { send: (v: number) => binderService.arrange(b.id, v, r.placements), step };
};

const sendStep = (b: Binder, step: AlbumStep) => (v: number) =>
  step.kind === 'arrange'
    ? binderService.arrange(b.id, v, step.forward)
    : binderService.lockPockets(b.id, v, step.slotIds, step.locked);

/**
 * Album editing: every change is saved straight away against the version this
 * tab last saw. When another tab or device got there first the server answers
 * with the album as it now is; the editor switches to it, clears undo (its
 * steps describe the old arrangement) and offers to apply the change again on
 * top of the latest version.
 */
export function useAlbumEditor(initial: Binder, onChanged?: (binder: Binder) => void) {
  const [binder, setBinder] = useState(initial);
  const [history, setHistory] = useState<AlbumHistory>(EMPTY_HISTORY);
  const [save, setSave] = useState<SaveState>({ status: 'idle' });
  const binderRef = useRef(binder);
  binderRef.current = binder;
  const inFlight = useRef(false);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    if (initial.id !== binderRef.current.id) {
      setBinder(initial);
      setHistory(EMPTY_HISTORY);
      setSave({ status: 'idle' });
    } else if ((initial.version ?? 1) > (binderRef.current.version ?? 1)) {
      setBinder(initial);
    }
  }, [initial]);

  const accept = useCallback((next: Binder) => {
    setBinder(next);
    onChangedRef.current?.(next);
    broadcast(next);
  }, []);

  const reloadFromElsewhere = useCallback(async () => {
    if (inFlight.current) return;
    try {
      const latest = await binderService.getBinder(binderRef.current.id);
      if ((latest.version ?? 1) !== (binderRef.current.version ?? 1)) {
        setBinder(latest);
        setHistory(EMPTY_HISTORY);
        onChangedRef.current?.(latest);
        setSave({
          status: 'conflict',
          message:
            'This album was changed in another tab or device. You are looking at the latest version.',
        });
      }
    } catch {
      /* keep what we have; the next save will say if it is stale */
    }
  }, []);

  useEffect(() => {
    const onFocus = () => void reloadFromElsewhere();
    window.addEventListener('focus', onFocus);
    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(CHANNEL);
      ch.onmessage = (e: MessageEvent<{ id: number; version: number }>) => {
        if (e.data?.id === binderRef.current.id && e.data.version !== binderRef.current.version) {
          void reloadFromElsewhere();
        }
      };
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      ch?.close();
    };
  }, [reloadFromElsewhere]);

  /**
   * Run one change. `intent` recomputes the change from an album, so a change
   * refused as stale can be retried on the latest version.
   */
  const run = useCallback(
    async (
      label: string,
      intent: (
        b: Binder
      ) => { send: (version: number) => Promise<Binder>; step?: AlbumStep } | string,
      historyAfter?: (h: AlbumHistory, step?: AlbumStep) => AlbumHistory
    ): Promise<string | null> => {
      const current = binderRef.current;
      const planned = intent(current);
      if (typeof planned === 'string') {
        // Refused before saving (a locked pocket, an empty one): say why, change nothing.
        if (planned !== NOTHING_TO_MOVE) setSave({ status: 'error', message: planned });
        return planned;
      }
      inFlight.current = true;
      setSave({ status: 'saving', label });
      try {
        const next = await planned.send(current.version ?? 1);
        accept(next);
        setHistory((h) =>
          historyAfter
            ? historyAfter(h, planned.step)
            : planned.step
              ? recordStep(h, planned.step)
              : h
        );
        setSave({ status: 'saved', at: new Date(), label });
        return null;
      } catch (err) {
        if (err instanceof AlbumApiError && err.code === 'stale_version' && err.body.binder) {
          const latest = err.body.binder as Binder;
          setBinder(latest);
          setHistory(EMPTY_HISTORY);
          onChangedRef.current?.(latest);
          setSave({
            status: 'conflict',
            message: `This album changed in another tab or device, so “${label}” was not applied. You are looking at the latest version.`,
            retry: () => void run(label, intent),
          });
          return 'The album changed elsewhere. Showing the latest version.';
        }
        const message = err instanceof Error ? err.message : 'The change was not saved.';
        setSave({
          status: 'error',
          message,
          retry:
            err instanceof AlbumApiError && (err.status === 0 || err.status >= 500)
              ? () => void run(label, intent, historyAfter)
              : undefined,
        });
        return message;
      } finally {
        inFlight.current = false;
      }
    },
    [accept]
  );

  /** Move the card in slot `slotId` to pocket `to` (swap or insert). */
  const move = useCallback(
    (slotId: number, to: number, mode: 'swap' | 'insert') =>
      run(
        mode === 'insert' ? 'Insert' : 'Move',
        arrangeIntent(
          (b) => {
            const from = arrangementOf(b).find((p) => p.id === slotId);
            if (!from) return { ok: false, reason: 'That card is no longer in this album.' };
            return movePocket(arrangementOf(b), from.index, to, mode);
          },
          mode === 'insert' ? 'Insert' : 'Move'
        )
      ),
    [run]
  );

  const moveSelection = useCallback(
    (slotIds: number[], to: number) =>
      run(
        `Move ${slotIds.length} cards`,
        arrangeIntent(
          (b) => moveMany(arrangementOf(b), slotIds, to),
          `Move ${slotIds.length} cards`
        )
      ),
    [run]
  );

  const setLocked = useCallback(
    (slotIds: number[], locked: boolean) =>
      run(locked ? 'Lock' : 'Unlock', (b) => ({
        send: (v) => binderService.lockPockets(b.id, v, slotIds, locked),
        step: { kind: 'lock', label: locked ? 'Lock' : 'Unlock', slotIds, locked },
      })),
    [run]
  );

  const clear = useCallback(
    (slotIds: number[]) =>
      run('Remove', (b) => ({ send: (v) => binderService.clearPockets(b.id, v, slotIds) })),
    [run]
  );

  const undo = useCallback(() => {
    const u = undoStep(history);
    if (!u) return Promise.resolve(null);
    return run(
      `Undo ${u.send.label.toLowerCase()}`,
      (b) => ({ send: sendStep(b, u.send) }),
      () => u.next
    );
  }, [history, run]);

  const redo = useCallback(() => {
    const r = redoStep(history);
    if (!r) return Promise.resolve(null);
    return run(
      `Redo ${r.send.label.toLowerCase()}`,
      (b) => ({ send: sendStep(b, r.send) }),
      () => r.next
    );
  }, [history, run]);

  /** Apply a server answer from elsewhere (fill, layout, cover) as the latest album. */
  const replace = useCallback(
    (next: Binder, label: string) => {
      accept(next);
      setHistory(EMPTY_HISTORY);
      setSave({ status: 'saved', at: new Date(), label });
    },
    [accept]
  );

  return {
    binder,
    save,
    setSave,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    move,
    moveSelection,
    setLocked,
    clear,
    undo,
    redo,
    replace,
    run,
  };
}
