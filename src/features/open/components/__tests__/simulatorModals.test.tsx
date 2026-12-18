import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { PackRevealModal } from '../PackRevealModal';
import { BoxSessionModal } from '../BoxSessionModal';
import { BulkOpenModal } from '../BulkOpenModal';
import { valueOfCards } from '../../services/packOdds';
import type { BoxSession, BulkOpenSession, OpenedPack, PullCard } from '../../types';

// focus-trap needs a layout engine to find tabbable nodes, which jsdom lacks.
// The dialog shell itself stays real, so its own close button is in the count.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// The tear and the fan are animation; these tests drive what they report.
vi.mock('../PackTear', () => ({
  PackTear: ({ onOpened }: { onOpened: () => void }) => (
    <button type="button" onClick={onOpened}>
      Tear open
    </button>
  ),
}));
vi.mock('../PackFan', async () => {
  const react = await import('react');
  return {
    PackFan: ({
      cards,
      onDone,
      onFlippedChange,
    }: {
      cards: PullCard[];
      onDone?: () => void;
      onFlippedChange?: (indices: number[]) => void;
    }) => {
      const [flipped, setFlipped] = react.useState<number[]>([]);
      react.useEffect(() => {
        onFlippedChange?.(flipped);
        if (flipped.length === cards.length) onDone?.();
      }, [flipped, cards.length, onDone, onFlippedChange]);
      return (
        <button type="button" onClick={() => setFlipped((prev) => [...prev, prev.length])}>
          Flip next card
        </button>
      );
    },
  };
});

function card(n: number, marketPrice?: number, isChase = false): PullCard {
  return {
    id: `OP05-${String(n).padStart(3, '0')}`,
    name: `Test Card ${n}`,
    number: `OP05-${String(n).padStart(3, '0')}`,
    rarity: isChase ? 'SEC' : 'C',
    marketPrice,
    isChase,
  };
}

function pack(id: string, cards: PullCard[]): OpenedPack {
  return {
    id,
    code: 'OP-05',
    setName: 'Awakening of the New Era',
    cards,
    hits: cards.filter((c) => c.isChase),
    openedAt: '2026-12-01T10:00:00.000Z',
    mode: 'pack',
  };
}

function box(id: string, packs: OpenedPack[]): BoxSession {
  return {
    id,
    code: 'OP-05',
    setName: 'Awakening of the New Era',
    packs,
    openedAt: '2026-12-01T10:00:00.000Z',
    hits: packs.flatMap((p) => p.hits ?? []),
    // Deliberately wrong: the modals must add the cards up themselves.
    totalValue: 999999,
  };
}

const noop = () => undefined;
const flipNext = () => fireEvent.click(screen.getByRole('button', { name: 'Flip next card' }));

describe('valueOfCards', () => {
  it('is unknown, not zero, when nothing has a price', () => {
    expect(valueOfCards([])).toEqual({ cents: null, priced: 0, unpriced: 0 });
    expect(valueOfCards([card(1), card(2, 0), card(3, Number.NaN), card(4, -5)])).toEqual({
      cents: null,
      priced: 0,
      unpriced: 4,
    });
  });

  it('adds priced cards in whole cents and counts the rest apart', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in floating point; in cents it is 30.
    expect(valueOfCards([card(1, 0.1), card(2, 0.2), card(3), undefined, null])).toEqual({
      cents: 30,
      priced: 2,
      unpriced: 1,
    });
    expect(valueOfCards([card(1, 319.38), card(2, 45.63), card(3, 38.08)]).cents).toBe(40309);
  });
});

describe('the single pack dialog', () => {
  const opened = pack('p1', [card(1, 0.25), card(2), card(3, 12.5, true)]);

  it('shows no value before a card is turned, then only what has been turned', () => {
    render(
      <PackRevealModal
        pack={opened}
        isOpen
        onClose={noop}
        onSave={() => true}
        onOpenAnother={noop}
      />
    );
    const value = () => screen.getByTestId('pack-running-value');

    expect(screen.getByText('Revealed so far')).toBeInTheDocument();
    expect(value()).toHaveTextContent('—');
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tear open' }));
    flipNext();
    expect(value()).toHaveTextContent('$0.25');
    expect(screen.queryByText(/unpriced/)).not.toBeInTheDocument();

    flipNext();
    expect(value()).toHaveTextContent('$0.25');
    expect(screen.getByText('1 unpriced')).toBeInTheDocument();

    flipNext();
    expect(value()).toHaveTextContent('$12.75');
    expect(screen.getByText('Pack value')).toBeInTheDocument();
    expect(screen.getByText('1 unpriced')).toBeInTheDocument();
  });

  it('keeps a pack of unpriced cards unknown even when every card is turned', () => {
    render(
      <PackRevealModal
        pack={pack('p2', [card(1), card(2)])}
        isOpen
        onClose={noop}
        onSave={() => true}
        onOpenAnother={noop}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tear open' }));
    flipNext();
    flipNext();
    expect(screen.getByTestId('pack-running-value')).toHaveTextContent('—');
    expect(screen.getByText('2 unpriced')).toBeInTheDocument();
  });

  it('is a named dialog with exactly one close control', () => {
    const onClose = vi.fn();
    render(
      <PackRevealModal
        pack={opened}
        isOpen
        onClose={onClose}
        onSave={() => true}
        onOpenAnother={noop}
      />
    );
    const dialog = screen.getByRole('dialog', { name: 'Awakening of the New Era pack, simulated' });
    const closers = within(dialog).getAllByRole('button', { name: /close/i });
    expect(closers).toHaveLength(1);
    fireEvent.click(closers[0]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('the booster box dialog', () => {
  const session = box('b1', [
    pack('b1-p1', [card(1, 1.1), card(2)]),
    pack('b1-p2', [card(3, 2.2), card(4, 3.3)]),
  ]);

  it('counts finished packs in full and the pack in hand only as it is turned', () => {
    render(<BoxSessionModal session={session} isOpen onClose={noop} onSave={() => true} />);
    const value = () => screen.getByTestId('box-running-value');

    expect(value()).toHaveTextContent('—');
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
    expect(screen.getByText('Revealed so far')).toBeInTheDocument();

    flipNext();
    expect(value()).toHaveTextContent('$1.10');
    flipNext();
    expect(value()).toHaveTextContent('$1.10');
    expect(screen.getByText('1 unpriced')).toBeInTheDocument();

    // The second pack starts face down: only the finished pack counts.
    fireEvent.click(screen.getByRole('button', { name: 'Next pack' }));
    expect(value()).toHaveTextContent('$1.10');
    flipNext();
    expect(value()).toHaveTextContent('$3.30');
    flipNext();
    expect(value()).toHaveTextContent('$6.60');

    fireEvent.click(screen.getByRole('button', { name: 'See box summary' }));
    expect(screen.getByText('Box value')).toBeInTheDocument();
    expect(value()).toHaveTextContent('$6.60');
    expect(screen.getByText('1 unpriced')).toBeInTheDocument();
  });

  it('never counts the next pack before one of its cards is turned, not even for a frame', () => {
    render(<BoxSessionModal session={session} isOpen onClose={noop} onSave={() => true} />);
    flipNext();
    flipNext();

    // Every value the footer paints is a fresh node, so the records hold them all.
    const painted: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => painted.push(node.textContent ?? ''));
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    fireEvent.click(screen.getByRole('button', { name: 'Next pack' }));
    for (const record of observer.takeRecords()) {
      record.addedNodes.forEach((node) => painted.push(node.textContent ?? ''));
    }
    observer.disconnect();

    expect(screen.getByTestId('box-running-value')).toHaveTextContent('$1.10');
    // $6.60 is the whole box: it would mean pack two was counted face down.
    expect(painted.filter((text) => text.includes('$6.60'))).toEqual([]);
    expect(screen.getByRole('button', { name: 'Flip remaining cards' })).toBeDisabled();
  });

  it('is a named dialog with one close icon beside its own Close session button', () => {
    render(<BoxSessionModal session={session} isOpen onClose={noop} onSave={() => true} />);
    const dialog = screen.getByRole('dialog', {
      name: 'Awakening of the New Era booster box, simulated',
    });
    expect(within(dialog).getAllByRole('button', { name: 'Close dialog' })).toHaveLength(1);
    expect(within(dialog).queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close session' })).toBeInTheDocument();
  });
});

describe('the case and bulk dialog', () => {
  const boxes = [
    box('c1', [pack('c1-p1', [card(1, 319.38, true), card(2)])]),
    box('c2', [pack('c2-p1', [card(3, 45.63, true), card(4, 38.08)])]),
  ];
  const session: BulkOpenSession = {
    id: 'bulk-1',
    code: 'OP-05',
    setName: 'Awakening of the New Era',
    boxes,
    boxCount: 2,
    packCount: 2,
    openedAt: '2026-12-01T10:00:00.000Z',
    hits: boxes.flatMap((b) => b.hits),
    totalValue: 999999,
    isCase: false,
  };

  it('totals the cards it holds in cents and says how many have no price', () => {
    render(
      <BulkOpenModal
        session={session}
        isOpen
        onClose={noop}
        onSave={() => true}
        onRipAgain={noop}
      />
    );
    expect(screen.getByTestId('bulk-total-value')).toHaveTextContent('$403.09');
    expect(screen.getByText('1 unpriced')).toBeInTheDocument();
  });

  it('saves every card of the opening, priced or not', () => {
    const onSave = vi.fn(() => true);
    render(
      <BulkOpenModal session={session} isOpen onClose={noop} onSave={onSave} onRipAgain={noop} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save all pulls' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const [cards, code, setName] = onSave.mock.calls[0] as unknown as [PullCard[], string, string];
    expect(cards.map((c) => c.id)).toEqual(['OP05-001', 'OP05-002', 'OP05-003', 'OP05-004']);
    expect(code).toBe('OP-05');
    expect(setName).toBe('Awakening of the New Era');
  });

  it('is a named dialog with one close icon and one Close button', () => {
    render(
      <BulkOpenModal
        session={session}
        isOpen
        onClose={noop}
        onSave={() => true}
        onRipAgain={noop}
      />
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Awakening of the New Era bulk opening, simulated',
    });
    expect(within(dialog).getAllByRole('button', { name: 'Close dialog' })).toHaveLength(1);
    expect(within(dialog).getAllByRole('button', { name: 'Close' })).toHaveLength(1);
  });
});
