import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { PackRateStrip } from '../components/PackRateStrip';
import { PackPullSheet } from '../components/PackPullSheet';
import { bracketStanding, versusPrice } from '../packSheetMath';
import { SealedPack } from '../components/SealedPack';
import { drawOf, resolvedPull, starterPack } from './fixtures';
import type { CatalogBracket } from '../types';

const bracket = (
  index: number,
  minCents: number,
  maxCents: number,
  percent: number,
  available: boolean | null = true
): CatalogBracket => ({
  index,
  minCents,
  maxCents,
  configuredPercent: percent,
  candidates: available ? 10 : 0,
  available,
  effectivePercent: available === false ? 0 : percent,
  expectedValueCents: null,
});

describe('the rate strip', () => {
  it('draws each live bracket as wide as its chance, cheapest first', () => {
    const { container } = render(
      <PackRateStrip
        priceCents={2500}
        brackets={[bracket(1, 2500, 5000, 25), bracket(0, 1200, 2500, 75)]}
      />
    );
    const segments = Array.from(container.querySelectorAll<HTMLElement>('[data-standing]'));
    expect(segments.map((segment) => segment.style.width)).toEqual(['75%', '25%']);
    expect(segments.map((segment) => segment.dataset.standing)).toEqual(['below', 'straddles']);
  });

  it('leaves a switched-off bracket out instead of drawing it as a sliver', () => {
    const { container } = render(
      <PackRateStrip
        priceCents={2500}
        brackets={[bracket(0, 1200, 2500, 60), bracket(1, 2500, 5000, 40, false)]}
      />
    );
    const segments = container.querySelectorAll<HTMLElement>('[data-standing]');
    expect(segments).toHaveLength(1);
    expect(segments[0].style.width).toBe('100%');
  });

  it('draws nothing while no bracket can be rolled', () => {
    const { container } = render(
      <PackRateStrip priceCents={2500} brackets={[bracket(0, 1200, 2500, 100, false)]} />
    );
    expect(container.querySelector('[data-testid="pack-rate-strip"]')).toBeNull();
  });

  it('counts a card priced exactly at the pack price as not beating it', () => {
    expect(bracketStanding(bracket(0, 2500, 5000, 10), 2500)).toBe('straddles');
    expect(bracketStanding(bracket(0, 2501, 5000, 10), 2500)).toBe('above');
    expect(bracketStanding(bracket(0, 1200, 2500, 10), 2500)).toBe('below');
  });

  it('uses the share the pool really rolls once it is known', () => {
    const scaled = { ...bracket(0, 1200, 2500, 40), effectivePercent: 80 };
    const { container } = render(
      <PackRateStrip priceCents={2500} brackets={[scaled, bracket(1, 2500, 5000, 20)]} />
    );
    const widths = Array.from(container.querySelectorAll<HTMLElement>('[data-standing]')).map(
      (segment) => segment.style.width
    );
    expect(widths).toEqual(['80%', '20%']);
  });
});

describe('the result against the pack price', () => {
  it('carries a sign and an arrow, so colour is never the only cue', () => {
    const pack = starterPack();
    expect(versusPrice({ valueCents: 3125, pack })).toEqual({
      cents: 625,
      tone: 'gain',
      label: '▲ +$6.25',
    });
    expect(versusPrice({ valueCents: 1240, pack }).label).toBe('▼ -$12.60');
    expect(versusPrice({ valueCents: 2500, pack }).tone).toBe('even');
  });
});

describe('the pulled card sheet', () => {
  it('names the print, gives its value with a basis and keeps the art unobstructed', () => {
    const pull = resolvedPull(drawOf('draw-1'), 3125);
    render(<PackPullSheet pull={pull} />);
    const sheet = screen.getByRole('article', { name: `${pull.card.name}, simulated pull` });
    expect(within(sheet).getByRole('heading', { name: pull.card.name })).toBeTruthy();
    expect(within(sheet).getByText(/Simulated pull · pool price, latest market row/)).toBeTruthy();
    expect(within(sheet).getByText('▲ +$6.25')).toBeTruthy();
    expect(within(sheet).getByText('Pack price')).toBeTruthy();
    // The price sits in the caption column, never over the artwork.
    const art = sheet.querySelector('.card-art');
    expect(art).not.toBeNull();
    expect(art?.textContent ?? '').not.toContain('$31.25');
  });

  it('shows a graded pull with its raw copy for comparison', () => {
    const pull = {
      ...resolvedPull(drawOf('draw-2'), 12000),
      kind: 'slab' as const,
      grader: 'PSA',
      grade: '10',
      rawPriceCents: 3000,
    };
    render(<PackPullSheet pull={pull} />);
    expect(screen.getByText('Graded value')).toBeTruthy();
    expect(screen.getByText(/PSA 10 graded holder/)).toBeTruthy();
    expect(screen.getByText(/4\.0× raw/)).toBeTruthy();
  });
});

describe('the sealed pack', () => {
  it('is a still object that says it is simulated and how much it costs', () => {
    render(<SealedPack name="Starter Pack" priceCents={2500} cardsPerPack={1} boosted />);
    const pack = screen.getByTestId('sealed-pack');
    expect(pack.getAttribute('aria-hidden')).toBe('true');
    expect(pack.textContent).toContain('Simulated · boosted');
    expect(pack.textContent).toContain('$25.00');
    expect(pack.className).not.toMatch(/animate-/);
  });
});
