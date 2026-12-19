import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { DateScrubber } from '../DateScrubber';
import { scrubRange } from '../replayModel';

function Harness({ start }: { start: string }) {
  const [day, setDay] = useState(start);
  return <DateScrubber value={day} range={scrubRange('2026-12-18')} onChange={setDay} />;
}

describe('DateScrubber', () => {
  it('is a slider whose value is spoken as a full date', () => {
    render(<Harness start="2026-11-20" />);
    const slider = screen.getByRole('slider', { name: 'Replay date' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Friday, November 20, 2026');
  });

  it('moves by day, week and to either end from the keyboard', () => {
    render(<Harness start="2026-11-20" />);
    const slider = screen.getByRole('slider', { name: 'Replay date' });
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Thursday, November 19, 2026');
    fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Thursday, November 26, 2026');
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Friday, December 18, 2026');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Friday, December 18, 2026');
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Thursday, December 18, 2025');
  });

  it('steps with 44 px buttons that stop at the ends', () => {
    render(<Harness start="2026-12-18" />);
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuetext',
      'Thursday, December 17, 2026'
    );
  });
});
