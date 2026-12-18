import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { confidenceWords, methodWords, rangeWording } from '../recommendationWording';
import { InvestmentResearch } from '../InvestmentResearch';
import type { BuyThesisAnalysis } from '../../buy-thesis/types';

describe('rangeWording', () => {
  it('never prints a range with identical ends', () => {
    const w = rangeWording(1876.17, 1876.17);
    expect(w?.collapsed).toBe(true);
    expect(w?.text).toBe('$1,876.17');
    expect(w?.note).toMatch(/Evidence is concentrated/);
  });

  it('treats ends equal to the cent as collapsed', () => {
    expect(rangeWording(10.004, 10.001)?.collapsed).toBe(true);
  });

  it('prints a real band low to high', () => {
    expect(rangeWording(1900, 1500)?.text).toBe('$1,500.00 – $1,900.00');
  });

  it('unknown ends are no range at all', () => {
    expect(rangeWording(null, 10)).toBeNull();
  });
});

describe('methodWords', () => {
  it('translates known internal method names', () => {
    expect(methodWords('trimmed_mean_90d_with_percentile_band')).toMatch(/last 90 days/);
  });

  it('replaces unknown identifiers instead of printing them', () => {
    expect(methodWords('weighted_ewma_band_v2')).toBe(
      'Worked out from the observed prices for this print.'
    );
    expect(methodWords('robustMedianBand')).not.toMatch(/robustMedianBand/);
  });

  it('keeps sentences the service already writes', () => {
    expect(methodWords('Only one quote in the 90 days to Dec 18.')).toBe(
      'Only one quote in the 90 days to Dec 18.'
    );
  });
});

describe('confidenceWords', () => {
  it('a collapsed band never reads as high confidence', () => {
    const c = confidenceWords({ tier: 'high', score: 80, collapsed: true });
    expect(c.label).toBe('Low confidence');
    expect(c.note).toMatch(/concentrated/);
  });

  it('a single observation never reads as high confidence', () => {
    expect(
      confidenceWords({ tier: 'high', score: 90, collapsed: false, observations: 1 }).label
    ).toBe('Low confidence');
  });

  it('otherwise states the tier and score', () => {
    expect(confidenceWords({ tier: 'medium', score: 61.6, collapsed: false }).label).toBe(
      'Medium confidence · score 62/100'
    );
  });
});

const thesis = (over: Partial<BuyThesisAnalysis> = {}): BuyThesisAnalysis =>
  ({
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    analyzedAt: '2026-12-18T00:00:00Z',
    currentPrice: 1876.17,
    category: 'hold',
    categoryLabel: 'Hold',
    confidence: { tier: 'high', score: 80, reasons: [] },
    scores: {},
    fairValue: {
      low: 1876.17,
      mid: 1876.17,
      high: 1876.17,
      method: 'trimmed_mean_90d_with_percentile_band',
    },
    signals: [
      {
        id: 's1',
        label: 'Momentum',
        summary: 'Prices rose.',
        bullish: true,
        strength: 0.7,
        evidence: { method: 'trimmed_mean_90d_with_percentile_band', change30d: 0.12 },
      },
    ],
    fakeOpportunityFlags: [],
    dataLimitations: [],
    invalidation: [],
    predictionUsed: false,
    reasoning: { headline: 'Holding steady.', whyBuy: [], whyNot: [], disclaimer: 'Not advice.' },
    ...over,
  }) as unknown as BuyThesisAnalysis;

describe('InvestmentResearch', () => {
  it('renders the live page case without a collapsed range, high confidence or method strings', () => {
    const { container } = render(
      <InvestmentResearch
        thesis={thesis()}
        loading={false}
        error={null}
        headline={1876.17}
        finishLabel="Holofoil"
        disagrees={false}
      />
    );
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/\$1,876\.17\s*–\s*\$1,876\.17/);
    expect(text).not.toMatch(/High confidence/);
    expect(text).toMatch(/Evidence is concentrated/);
    expect(text).not.toMatch(/[a-z0-9]+_[a-z0-9]+_[a-z0-9_]+/i);
  });

  it('reads the why in sentences; the raw signal inputs open on request', () => {
    const { container } = render(
      <InvestmentResearch
        thesis={thesis()}
        loading={false}
        error={null}
        headline={1876.17}
        finishLabel="Holofoil"
        disagrees={false}
      />
    );
    const details = container.querySelector('details');
    expect(details).toBeTruthy();
    expect(details?.open).toBe(false);
    expect(details?.querySelector('summary')?.textContent).toBe('The figures behind these signals');
    // The metric line lives only inside the closed disclosure, not beside the sentence.
    expect(details?.textContent).toMatch(/change30d: 0\.12/);
    const signal = [...container.querySelectorAll('li')].find((li) =>
      li.textContent?.includes('Prices rose.')
    );
    expect(signal?.textContent).not.toMatch(/change30d/);
  });
});
