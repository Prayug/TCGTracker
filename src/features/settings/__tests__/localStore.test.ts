import { afterEach, describe, expect, it, vi } from 'vitest';
import { asBoolean, asInteger, asOneOf, asRecord, createLocalStore } from '../localStore';

interface Shape {
  on: boolean;
  count: number;
}

const DEFAULTS: Shape = { on: false, count: 3 };

function make(key = 'test.store') {
  return createLocalStore<Shape>({
    key,
    version: 2,
    defaults: DEFAULTS,
    parse(raw, version) {
      const r = asRecord(raw);
      return {
        on: asBoolean(r.on, DEFAULTS.on),
        // version 1 stored the count under another name
        count: asInteger(version === 1 ? r.n : r.count, DEFAULTS.count, 0, 10),
      };
    },
  });
}

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('createLocalStore', () => {
  it('returns defaults when nothing is stored, with a stable reference', () => {
    const store = make();
    expect(store.get()).toBe(DEFAULTS);
    expect(store.get()).toBe(store.get());
  });

  it('writes a versioned envelope and notifies subscribers', () => {
    const store = make();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.set({ on: true, count: 5 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem('test.store')!)).toEqual({
      v: 2,
      data: { on: true, count: 5 },
    });
    off();
    store.set((c) => ({ ...c, count: 6 }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get().count).toBe(6);
  });

  it('repairs a corrupt or foreign value field by field instead of throwing', () => {
    window.localStorage.setItem(
      'test.store',
      JSON.stringify({ v: 2, data: { on: 'yes', count: 9 } })
    );
    expect(make().get()).toEqual({ on: false, count: 9 });

    window.localStorage.setItem('test.store', '{not json');
    expect(make().get()).toBe(DEFAULTS);

    window.localStorage.setItem('test.store', JSON.stringify({ v: 2, data: [1, 2] }));
    expect(make().get()).toEqual(DEFAULTS);

    window.localStorage.setItem('test.store', JSON.stringify({ data: { on: true } }));
    expect(make().get()).toBe(DEFAULTS);
  });

  it('hands the stored version to parse so an older shape can migrate', () => {
    window.localStorage.setItem('test.store', JSON.stringify({ v: 1, data: { on: true, n: 7 } }));
    expect(make().get()).toEqual({ on: true, count: 7 });
  });

  it('follows a write from another tab', () => {
    const store = make();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.get().count).toBe(3);
    window.localStorage.setItem(
      'test.store',
      JSON.stringify({ v: 2, data: { on: true, count: 1 } })
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'test.store' }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).toEqual({ on: true, count: 1 });

    window.dispatchEvent(new StorageEvent('storage', { key: 'someone.else' }));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the value for this tab and says so when storage refuses the write', () => {
    const store = make();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    store.set({ on: true, count: 4 });
    expect(store.get()).toEqual({ on: true, count: 4 });
    expect(store.persisted()).toBe(false);
  });

  it('reset removes the stored document and returns to defaults', () => {
    const store = make();
    store.set({ on: true, count: 4 });
    store.reset();
    expect(store.get()).toBe(DEFAULTS);
    expect(window.localStorage.getItem('test.store')).toBeNull();
  });
});

describe('narrowing helpers', () => {
  it('asInteger rejects fractions, out-of-range and non-numbers', () => {
    expect(asInteger(5, 1, 0, 10)).toBe(5);
    expect(asInteger(5.5, 1, 0, 10)).toBe(1);
    expect(asInteger(11, 1, 0, 10)).toBe(1);
    expect(asInteger('5', 1, 0, 10)).toBe(1);
    expect(asInteger(Number.NaN, 1, 0, 10)).toBe(1);
  });

  it('asOneOf only accepts a listed value', () => {
    const allowed = ['a', 'b'] as const;
    expect(asOneOf('b', allowed, 'a')).toBe('b');
    expect(asOneOf('c', allowed, 'a')).toBe('a');
    expect(asOneOf(1, allowed, 'a')).toBe('a');
  });
});
