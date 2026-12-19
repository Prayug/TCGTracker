import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PackTear } from '../PackTear';

describe('PackTear', () => {
  it('opens from the keyboard-reachable button and hands over once', () => {
    vi.useFakeTimers();
    const onOpened = vi.fn();
    render(<PackTear title="Romance Dawn" code="OP01" count={12} onOpened={onOpened} />);
    const button = screen.getByRole('button', { name: /tear open/i });
    fireEvent.click(button);
    fireEvent.click(button);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onOpened).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    vi.useRealTimers();
  });

  it('never hands over after the pack has gone away', () => {
    vi.useFakeTimers();
    const onOpened = vi.fn();
    const { unmount } = render(
      <PackTear title="Romance Dawn" code="OP01" count={12} onOpened={onOpened} />
    );
    fireEvent.click(screen.getByRole('button', { name: /tear open/i }));
    unmount();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(onOpened).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('is drawn in ink and paper and holds still until it is opened', () => {
    render(<PackTear title="Romance Dawn" code="OP01" count={12} onOpened={() => {}} />);
    const wrapper = screen.getByTestId('pack-wrapper');
    expect(wrapper.getAttribute('style') ?? '').not.toMatch(/gradient/);
    expect(wrapper.className).not.toMatch(/gradient|animate-/);
    expect(screen.getByRole('status').textContent).toMatch(/Drag across the top/);
  });
});
