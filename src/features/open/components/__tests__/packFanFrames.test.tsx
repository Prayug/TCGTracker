import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PackFan } from '../PackFan';
import type { PullCard } from '../../types';

// Installed before the animation library loads, because it keeps its own
// reference to requestAnimationFrame: every frame it asks for is counted.
const frames = vi.hoisted(() => {
  const state = { count: 0 };
  const g = globalThis as unknown as {
    requestAnimationFrame?: (callback: (time: number) => void) => number;
  };
  const original = g.requestAnimationFrame?.bind(globalThis);
  g.requestAnimationFrame = (callback) => {
    state.count += 1;
    return original
      ? original(callback)
      : (setTimeout(() => callback(performance.now()), 16) as unknown as number);
  };
  return state;
});

const cards: PullCard[] = Array.from({ length: 4 }, (_, i) => ({
  id: `OP05-00${i}`,
  name: `Card ${i}`,
  number: `OP05-00${i}`,
  rarity: i === 0 ? 'SEC' : 'C',
  marketPrice: i === 0 ? 38.08 : undefined,
  isChase: i === 0,
}));

const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

describe('the pack stack', () => {
  it('stops asking for animation frames once it is closed', async () => {
    const before = frames.count;
    const { unmount } = render(<PackFan cards={cards} />);
    await wait(260);
    fireEvent.click(screen.getByRole('button', { name: 'Flip all cards' }));
    await wait(120);
    expect(frames.count).toBeGreaterThan(before);

    unmount();
    await wait(60);
    const afterClose = frames.count;
    await wait(400);
    expect(frames.count).toBe(afterClose);
  });

  it('announces each flip and captions the card under it, never over the art', async () => {
    render(<PackFan cards={cards} />);
    await wait(260);
    fireEvent.click(screen.getAllByRole('button', { name: 'Face-down card, flip it' })[0]);
    expect(screen.getByRole('status').textContent).toBe('Flipped Card 0, Secret Rare, $38.08');
    await wait(300);
    const caption = screen.getByTestId('reveal-caption');
    expect(caption.textContent).toContain('Secret Rare');
    expect(caption.className).toContain('top-full');
  });

  it('keeps an unpriced card unknown, not $0, when it is announced', async () => {
    render(<PackFan cards={cards} />);
    await wait(260);
    fireEvent.click(screen.getAllByRole('button', { name: 'Face-down card, flip it' })[1]);
    expect(screen.getByRole('status').textContent).toBe('Flipped Card 1, Common, No price');
  });

  it('stacks the cards squarely, with no random rotation', () => {
    const { container } = render(<PackFan cards={cards} />);
    const transforms = Array.from(container.querySelectorAll<HTMLElement>('div[style]'))
      .map((el) => el.style.transform)
      .filter(Boolean);
    expect(transforms.some((value) => value.includes('translateY'))).toBe(true);
    expect(
      transforms.some((value) => /rotate\((?!0)/.test(value) && !value.includes('rotateY'))
    ).toBe(false);
  });
});
