import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GradingClaim, GradingResult } from '../../../../types/grading';
import { orderedClaims } from '../../findings';
import { FindingsList } from '../FindingsList';
import { StraightenedPair } from '../StraightenedPair';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const claim = (over: Partial<GradingClaim>): GradingClaim => ({
  id: 'c',
  kind: 'whitening',
  category: 'corners',
  side: 'front',
  severity: 'minor',
  confidence: 0.74,
  label: 'Whitening on the top left corner',
  region: { x: 0, y: 0, width: 0.14, height: 0.14 },
  regionSpace: 'rectified',
  crop: null,
  mergedFrom: null,
  affectsScore: true,
  ...over,
});

const result = (claims: GradingClaim[], extra: Partial<GradingResult> = {}) =>
  ({
    id: '3',
    imageUrl: PNG,
    backImageUrl: PNG,
    claims,
    cannotRuleOut: [
      { kind: 'light_scratches', reason: 'Fine scratches only show under raking light.' },
    ],
    ...extra,
  }) as unknown as GradingResult;

describe('findings mapped to the card', () => {
  const claims = [
    claim({ id: 'reflect', label: 'Bright patch', affectsScore: false, severity: 'moderate' }),
    claim({
      id: 'minor',
      label: 'Small edge nick',
      side: 'back',
      severity: 'minor',
      mergedFrom: 3,
    }),
    claim({ id: 'major', label: 'Corner wear', severity: 'major', crop: PNG }),
  ];

  it('orders score-changing findings first, then by severity', () => {
    expect(orderedClaims(result(claims)).map((c) => c.id)).toEqual(['major', 'minor', 'reflect']);
  });

  it('lists side, severity, merged detections and what does not change the score', () => {
    const onSelect = vi.fn();
    render(<FindingsList result={result(claims)} activeId={null} onSelect={onSelect} />);
    expect(screen.getByText(/Back · minor .* 3 overlapping detections counted once/)).toBeTruthy();
    expect(screen.getByText(/does not change the score/)).toBeTruthy();
    expect(screen.getByText('What these photos cannot rule out')).toBeTruthy();
    fireEvent.click(screen.getByText('Small edge nick'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'minor', side: 'back' }));
  });

  it('numbers the marks on the straightened card to match the list, for that side only', () => {
    const ordered = orderedClaims(result(claims));
    const { container } = render(
      <StraightenedPair
        result={result(claims, { rectified: { front: PNG, back: null } } as Partial<GradingResult>)}
        side="front"
        claims={ordered}
        activeId="major"
      />
    );
    const marks = Array.from(container.querySelectorAll('[data-mark]'));
    expect(marks.map((m) => m.getAttribute('data-mark'))).toEqual(['major', 'reflect']);
    expect(marks.map((m) => m.textContent)).toEqual(['1', '3']);
    expect(marks[0].className).toMatch(/border-warn/);
  });

  it('renders nothing when there are no findings and nothing to rule out', () => {
    const { container } = render(
      <FindingsList
        result={result([], { cannotRuleOut: [] } as Partial<GradingResult>)}
        activeId={null}
        onSelect={() => undefined}
      />
    );
    expect(container.innerHTML).toBe('');
  });
});
