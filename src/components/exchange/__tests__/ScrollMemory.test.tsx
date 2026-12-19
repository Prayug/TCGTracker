import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { ScrollMemory } from '../ScrollMemory';

let y = 0;
let navigate: NavigateFunction = () => undefined;

function Grab() {
  navigate = useNavigate();
  return null;
}

function scrollReaderTo(top: number) {
  y = top;
  window.dispatchEvent(new Event('scroll'));
}

beforeEach(() => {
  y = 0;
  sessionStorage.clear();
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
  // The browser moves at once and reports the scroll a frame later; the save
  // must not depend on which happens first, so this stub reports at once.
  window.scrollTo = vi.fn((a: number | ScrollToOptions, b?: number) => {
    scrollReaderTo(typeof a === 'object' ? (a.top ?? 0) : (b ?? 0));
  }) as typeof window.scrollTo;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function mount() {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={['/browse?q=umbreon']}>
        <ScrollMemory />
        <Grab />
      </MemoryRouter>
    </StrictMode>
  );
}

describe('ScrollMemory', () => {
  it('brings the reader back to where they were on the page they left', () => {
    mount();
    act(() => scrollReaderTo(430));

    act(() => navigate('/card/swsh7-215'));
    expect(y).toBe(0);

    act(() => navigate(-1));
    expect(y).toBe(430);
  });

  it('starts a new page at the top and keeps the place on a query-only change', () => {
    mount();
    act(() => scrollReaderTo(300));
    act(() => navigate('/browse?q=umbreon&sort=price'));
    expect(y).toBe(300);
    act(() => navigate('/sets'));
    expect(y).toBe(0);
  });

  it('remembers the second page too when the reader goes back and forward', () => {
    mount();
    act(() => scrollReaderTo(430));
    act(() => navigate('/card/swsh7-215'));
    act(() => scrollReaderTo(900));
    act(() => navigate(-1));
    expect(y).toBe(430);
    act(() => navigate(1));
    expect(y).toBe(900);
  });
});
