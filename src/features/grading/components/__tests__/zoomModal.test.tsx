import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ZoomModal } from '../ZoomModal';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('the photo zoom dialog with a keyboard', () => {
  it('takes focus, keeps Tab inside, closes on Escape and hands focus back', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Expand';
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();

    const { unmount } = render(<ZoomModal imageSrc={PNG} label="Front photo" onClose={onClose} />);
    const close = screen.getByRole('button', { name: 'Close' });
    const reset = screen.getByRole('button', { name: 'Reset' });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(reset);
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
