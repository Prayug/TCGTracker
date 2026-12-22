import { setImmediate as nextTurn } from 'timers/promises';

/** Longest a loop holds the thread before other requests get a turn. */
const DEFAULT_SLICE_MS = 10;

/**
 * For long CPU loops on the API's only thread: await the returned function
 * after each step. It resolves at once until the loop has held the thread for
 * `sliceMs`, then waits one turn of the event loop so waiting requests run.
 */
export function createEventLoopBreather(sliceMs: number = DEFAULT_SLICE_MS): () => Promise<void> {
  let sliceStart = performance.now();
  return async () => {
    if (performance.now() - sliceStart < sliceMs) return;
    await nextTurn();
    sliceStart = performance.now();
  };
}
