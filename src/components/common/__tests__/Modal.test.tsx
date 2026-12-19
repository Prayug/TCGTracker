import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

// focus-trap needs a layout engine to find tabbable nodes, which jsdom lacks.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

import { Modal } from '../Modal';
import { returnFocusTarget } from '../focusReturn';

function Harness({ removeOpener }: { removeOpener: boolean }) {
  const [open, setOpen] = useState(false);
  const [openerShown, setOpenerShown] = useState(true);
  return (
    <main id="main-content" tabIndex={-1}>
      {openerShown ? (
        <button type="button" onClick={() => setOpen(true)}>
          Remove lot
        </button>
      ) : null}
      <Modal isOpen={open} onClose={() => setOpen(false)} ariaLabel="Remove this lot?">
        <button
          type="button"
          onClick={() => {
            if (removeOpener) setOpenerShown(false);
            setOpen(false);
          }}
        >
          Confirm
        </button>
      </Modal>
    </main>
  );
}

describe('Modal focus return', () => {
  it('returns focus to the control that opened it', async () => {
    const user = userEvent.setup();
    render(<Harness removeOpener={false} />);
    await user.click(screen.getByRole('button', { name: 'Remove lot' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove lot' })).toHaveFocus());
  });

  it('moves focus to the main content when the opener has left the page', async () => {
    const user = userEvent.setup();
    render(<Harness removeOpener />);
    await user.click(screen.getByRole('button', { name: 'Remove lot' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
  });

  it('moves focus into the dialog when it opens', async () => {
    const user = userEvent.setup();
    render(<Harness removeOpener={false} />);
    await user.click(screen.getByRole('button', { name: 'Remove lot' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove this lot?' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it('never picks a detached element or the body', () => {
    const detached = document.createElement('button');
    expect(returnFocusTarget(detached)).toBeNull();
    expect(returnFocusTarget(document.body)).toBeNull();
    expect(returnFocusTarget(null)).toBeNull();
  });
});
