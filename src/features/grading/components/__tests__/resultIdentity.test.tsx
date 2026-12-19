import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GradingResult } from '../../../../types/grading';
import { GradingResultView } from '../GradingResultView';

function result(partial: Partial<GradingResult> = {}): GradingResult {
  return {
    id: '77',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    game: 'pokemon',
    centering: {
      score: 9.5,
      details: '',
      defects: [],
      deviations: { leftRight: 52, topBottom: 51 },
    },
    corners: { score: 8.5, details: 'Light whitening on one corner.', defects: [] },
    edges: { score: 9, details: '', defects: [] },
    surface: { score: 9, details: '', defects: [] },
    totalScore: 880,
    grade: 8.8,
    gradeLabel: 'Near Mint-Mint',
    imageUrl: '',
    backImageUrl: '',
    timestamp: '',
    confidence: 0.8,
    ...partial,
  };
}

const market = { raw: 1482, psa: { 8: 1643.88, 9: 2089.04, 10: 3505.47 } };

describe('the grade result before and after the print is confirmed', () => {
  it('shows no outcome chart or prices for a name the collector has not confirmed', () => {
    const { container } = render(
      <GradingResultView result={result({ cardConfirmed: false })} market={market} />
    );
    expect(container.querySelector('[data-outcome-chart]')).toBeNull();
    expect(screen.getByText('Confirm which print this is to see prices')).toBeTruthy();
    expect(container.textContent).not.toContain('$1,482');
  });

  it('shows the chart once the print is confirmed', () => {
    const { container } = render(
      <GradingResultView result={result({ cardConfirmed: true })} market={market} />
    );
    expect(container.querySelector('[data-outcome-chart]')).not.toBeNull();
    expect(screen.queryByText('Confirm which print this is to see prices')).toBeNull();
  });

  it('asks which printing in place of prices while a shared id is unresolved', () => {
    const { container } = render(
      <GradingResultView
        result={result({ cardConfirmed: true })}
        market={market}
        printChoice={<p>2 printings carry OP05-119_p1. Which one is yours?</p>}
      />
    );
    expect(screen.getByText('2 printings carry OP05-119_p1. Which one is yours?')).toBeTruthy();
    expect(container.querySelector('[data-outcome-chart]')).toBeNull();
    expect(screen.queryByText(/comps missing/)).toBeNull();
  });

  it('never says a step has no issues when its notes name one', () => {
    render(<GradingResultView result={result({ cardConfirmed: true })} market={market} />);
    expect(screen.queryByText(/No corners issues/)).toBeNull();
  });

  it('shows a loss as a loss when a cheap card costs more to sell than it fetches', () => {
    const { container } = render(
      <GradingResultView
        result={result({ cardConfirmed: true })}
        market={{ raw: 0.58, psa: { 8: 3, 9: 5, 10: 12 } }}
      />
    );
    const text = container.textContent ?? '';
    expect(text).toMatch(/Selling raw loses \$\d+\.\d\d after fees and postage/);
    expect(text).not.toMatch(/You keep \$/);
    expect(text).toMatch(/Lose \$\d+\.\d\d/);
    expect(text).not.toMatch(/Keep \$/);
  });

  it('does not say no raw price is on file while prices are still loading', () => {
    const { rerender } = render(
      <GradingResultView result={result({ cardConfirmed: true })} market={null} marketLoading />
    );
    expect(screen.getByText('Looking up prices for this print')).toBeTruthy();
    expect(screen.queryByText(/No raw price on file/)).toBeNull();

    rerender(
      <GradingResultView
        result={result({ cardConfirmed: true })}
        market={null}
        marketLoading={false}
      />
    );
    expect(screen.queryByText('Looking up prices for this print')).toBeNull();
    expect(screen.getByText(/No raw price on file/)).toBeTruthy();
  });
});
