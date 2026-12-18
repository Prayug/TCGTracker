import { useSyncExternalStore } from 'react';

/**
 * A small typed store on localStorage for settings that every screen reads.
 *
 * - One JSON document per key, with a version, so a later shape can migrate it.
 * - Read through `parse`, field by field: a corrupt, foreign or older value
 *   falls back to defaults instead of throwing or leaking a wrong type.
 * - Synchronous reads through `useSyncExternalStore`; other tabs follow through
 *   the `storage` event.
 * - Storage that is full or blocked (private mode) keeps the value in memory
 *   for this tab and reports it through `persisted()`.
 */
export interface LocalStore<T> {
  get(): T;
  set(next: T | ((current: T) => T)): void;
  reset(): void;
  subscribe(listener: () => void): () => void;
  /** False when the last write could not be saved to this browser. */
  persisted(): boolean;
  /** The value to render before the browser's storage can be read. */
  defaults(): T;
}

export interface LocalStoreOptions<T> {
  key: string;
  version: number;
  defaults: T;
  /**
   * Build a valid value from whatever was stored. `raw` is the parsed `data`
   * field and `version` the version it was written with. Must never throw.
   */
  parse(raw: unknown, version: number): T;
}

interface Envelope {
  v: number;
  data: unknown;
}

function readEnvelope(key: string): Envelope | null {
  try {
    const text = window.localStorage.getItem(key);
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    const { v, data } = parsed as Partial<Envelope>;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return { v, data };
  } catch {
    return null;
  }
}

export function createLocalStore<T>(options: LocalStoreOptions<T>): LocalStore<T> {
  const { key, version, defaults, parse } = options;
  const listeners = new Set<() => void>();
  let cache: T | undefined;
  let saved = true;
  let listening = false;

  const load = (): T => {
    if (typeof window === 'undefined') return defaults;
    const envelope = readEnvelope(key);
    if (!envelope) return defaults;
    try {
      return parse(envelope.data, envelope.v);
    } catch {
      return defaults;
    }
  };

  const get = (): T => {
    if (cache === undefined) cache = load();
    return cache;
  };

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== key) return;
    cache = load();
    emit();
  };

  const write = (value: T) => {
    cache = value;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(key, JSON.stringify({ v: version, data: value }));
        saved = true;
      } catch {
        saved = false;
      }
    }
    emit();
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (!listening && typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
      listening = true;
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && listening && typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
        listening = false;
      }
    };
  };

  return {
    get,
    set(next) {
      const current = get();
      const value = typeof next === 'function' ? (next as (c: T) => T)(current) : next;
      write(value);
    },
    reset() {
      cache = defaults;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.removeItem(key);
          saved = true;
        } catch {
          saved = false;
        }
      }
      emit();
    },
    subscribe,
    persisted: () => saved,
    defaults: () => defaults,
  };
}

/** React binding: re-renders when the stored value changes, in this tab or another. */
export function useLocalStore<T>(store: LocalStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.defaults);
}

/** Narrowing helpers for `parse` functions. */
export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** A safe integer inside [min, max], else the fallback. */
export function asInteger(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

export function asOneOf<const T extends readonly string[]>(
  value: unknown,
  allowed: T,
  fallback: T[number]
): T[number] {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T[number])
    : fallback;
}
