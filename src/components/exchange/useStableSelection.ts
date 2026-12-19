import { useState } from 'react';

/**
 * Remembers which print of a group is selected, per `storageKey`, so a
 * refresh shows the same one. Falls back to `initial` (or the first key) when
 * nothing is stored or the stored key is no longer in the group.
 */
export function useStableSelection(
  storageKey: string,
  keys: string[],
  initial?: string
): [string, (key: string) => void] {
  const read = (): string | null => {
    try {
      return window.localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  };
  const [state, setState] = useState<{ storageKey: string; key: string | null }>(() => ({
    storageKey,
    key: read(),
  }));
  if (state.storageKey !== storageKey) setState({ storageKey, key: read() });
  const stored = state.storageKey === storageKey ? state.key : null;
  const selected = stored && keys.includes(stored) ? stored : (initial ?? keys[0] ?? '');
  const select = (key: string) => {
    setState({ storageKey, key });
    try {
      window.localStorage.setItem(storageKey, key);
    } catch {
      /* storage unavailable: the choice still holds for this visit */
    }
  };
  return [selected, select];
}
