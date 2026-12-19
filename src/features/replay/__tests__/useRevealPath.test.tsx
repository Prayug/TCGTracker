import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revealPlan } from '../replayModel';
import { useRevealPath } from '../useRevealPath';

const realMatchMedia = window.matchMedia;

function setReducedMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

describe('useRevealPath', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setReducedMotion(false);
  });
  afterEach(() => {
    vi.useRealTimers();
    window.matchMedia = realMatchMedia;
  });

  it('shows nothing until asked', () => {
    const { result } = renderHook(() => useRevealPath(31, false));
    expect(result.current.shown).toBe(0);
    expect(result.current.done).toBe(false);
  });

  it('starts with the entry and steps every 120-220 ms to the whole path', () => {
    const plan = revealPlan(31);
    const { result } = renderHook(() => useRevealPath(31, true));
    expect(result.current.shown).toBe(1);
    act(() => {
      vi.advanceTimersByTime(plan.stepMs - 1);
    });
    expect(result.current.shown).toBe(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.shown).toBe(plan.counts[0]);
    act(() => {
      vi.advanceTimersByTime(plan.stepMs * plan.counts.length);
    });
    expect(result.current.shown).toBe(31);
    expect(result.current.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the final state at once under reduced motion', () => {
    setReducedMotion(true);
    const { result } = renderHook(() => useRevealPath(31, true));
    expect(result.current.shown).toBe(31);
    expect(result.current.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels the walk on unmount', () => {
    const { result, unmount } = renderHook(() => useRevealPath(31, true));
    expect(result.current.shown).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('skips to the end on request', () => {
    const { result } = renderHook(() => useRevealPath(31, true));
    act(() => result.current.skip());
    expect(result.current.shown).toBe(31);
    expect(vi.getTimerCount()).toBe(0);
  });
});
