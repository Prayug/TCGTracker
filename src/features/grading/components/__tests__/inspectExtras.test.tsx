import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AxisOutcome, GradingResult } from '../../../../types/grading';
import { CenteringRuler } from '../CenteringRuler';
import { isPictureSource } from '../../pictureSource';
import { StraightenedPair } from '../StraightenedPair';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function result(extra: Partial<GradingResult> = {}): GradingResult {
  return {
    id: '5',
    cardId: '',
    cardName: 'Card',
    game: 'pokemon',
    imageUrl: PNG,
    backImageUrl: PNG,
    ...extra,
  } as unknown as GradingResult;
}

describe('original beside the straightened card', () => {
  it('shows both images for the side when the service sent the straightened one', () => {
    render(
      <StraightenedPair result={result({ rectified: { front: PNG, back: null } })} side="front" />
    );
    expect(screen.getByAltText('The front as photographed')).toBeTruthy();
    expect(screen.getByAltText('The front straightened for measuring')).toBeTruthy();
  });

  it('shows nothing for a side without a straightened image', () => {
    const { container } = render(
      <StraightenedPair result={result({ rectified: { front: PNG, back: null } })} side="back" />
    );
    expect(container.innerHTML).toBe('');
  });

  it('accepts only picture addresses', () => {
    expect(isPictureSource(PNG)).toBe(true);
    expect(isPictureSource('https://example.test/a.jpg')).toBe(true);
    expect(isPictureSource('javascript:alert(1)')).toBe(false);
    expect(isPictureSource('data:text/html,hi')).toBe(false);
    expect(isPictureSource(null)).toBe(false);
  });
});

describe('centering ruler', () => {
  const axis = (back: unknown): AxisOutcome =>
    ({
      score: 9,
      status: 'measured',
      reason: null,
      uncertainty: null,
      sources: [],
      sides: {
        front: {
          score: 9,
          status: 'measured',
          reason: null,
          uncertainty: null,
          measurement: {
            bordersMm: { left: 2.8, right: 3.6, top: 3.2, bottom: 3.2 },
            boundSigmas: 2,
            leftRight: { ratio: 56.3, low: 54.9, high: 57.8 },
            topBottom: { ratio: 50, low: 50, high: 51.2 },
          },
        },
        back,
      },
    }) as AxisOutcome;

  it('reads out the measured split and its bounds as text', () => {
    render(
      <CenteringRuler result={result({ axes: { centering: axis(null) } } as never)} side="front" />
    );
    expect(screen.getByText('56.3/43.7')).toBeTruthy();
    expect(screen.getByText(/between 54.9\/45.1 and 57.8\/42.2/)).toBeTruthy();
    expect(screen.getByText(/Borders 2.80 and 3.60 mm, right wider/)).toBeTruthy();
  });

  it('says not measured for a withheld side, never a centred split', () => {
    render(
      <CenteringRuler
        result={result({
          axes: {
            centering: axis({
              score: null,
              status: 'withheld',
              reason: 'The bottom border is cut off.',
              uncertainty: null,
            }),
          },
        } as never)}
        side="back"
      />
    );
    expect(screen.getByText(/Not measured: The bottom border is cut off./)).toBeTruthy();
    expect(screen.queryByText('50/50')).toBeNull();
  });
});
