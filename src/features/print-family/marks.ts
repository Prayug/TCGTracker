import { useEffect, useState } from 'react';

export interface Marks {
  paid: string;
  target: string;
}

/** A collector's paid price and target for one card, kept in this browser only. */
export function useMarks(cardId: string): [Marks, (next: Partial<Marks>) => void] {
  const storageKey = `tcg.compose.c.marks:${cardId}`;
  const read = (): Marks => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      const parsed = raw ? (JSON.parse(raw) as Partial<Marks>) : {};
      return { paid: parsed.paid ?? '', target: parsed.target ?? '' };
    } catch {
      return { paid: '', target: '' };
    }
  };
  const [state, setState] = useState<{ key: string; marks: Marks }>(() => ({
    key: storageKey,
    marks: read(),
  }));
  useEffect(() => {
    setState((s) => (s.key === storageKey ? s : { key: storageKey, marks: read() }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read only when the card changes
  }, [storageKey]);
  const marks = state.key === storageKey ? state.marks : { paid: '', target: '' };
  const update = (next: Partial<Marks>) => {
    const merged = { ...marks, ...next };
    setState({ key: storageKey, marks: merged });
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(merged));
    } catch {
      /* storage unavailable: the marks still work for this visit */
    }
  };
  return [marks, update];
}
