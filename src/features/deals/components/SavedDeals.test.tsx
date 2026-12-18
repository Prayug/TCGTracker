/**
 * Saved rows say what they were compared with: a slab against the same grade
 * today, a row saved before that was recorded against nothing. Synthetic rows.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SavedEbayDeal } from '../types';
import { SavedDeals } from './SavedDeals';

const base: SavedEbayDeal = {
  id: 1,
  userId: 1,
  game: 'pokemon',
  ebayListingId: 'v1|1|0',
  cardId: 'swsh7-215',
  uniqueIdentifier: 'swsh7|215|umbreonvmax|holofoil',
  listingUrl: 'https://www.ebay.com/itm/1',
  listingPrice: 3000,
  shippingPrice: 6,
  marketPriceSnapshot: 3505.47,
  discountPercentSnapshot: 14.2,
  matchConfidence: 0.95,
  listingEndTime: null,
  status: 'active',
  createdAt: '2026-12-01 10:00:00',
  updatedAt: '2026-12-01 10:00:00',
  currentMarketValue: 3600,
  basis: {
    condition: 'graded',
    grader: 'psa',
    grade: '10',
    variantKey: 'holofoil',
    cardName: 'Umbreon VMAX',
    listingTitle: 'PSA 10 Umbreon VMAX 215/203',
    shippingKnown: true,
  },
};

const show = (rows: SavedEbayDeal[], failed = false, onRetry = vi.fn()) =>
  render(
    <SavedDeals
      saved={rows}
      loading={false}
      failed={failed}
      signedIn
      known={new Map()}
      onSignIn={vi.fn()}
      onRetry={onRetry}
      onRemove={vi.fn()}
    />
  );

describe('SavedDeals', () => {
  it('names a saved slab that left the scan and compares it with the same grade', () => {
    show([base]);
    expect(screen.getByRole('heading', { name: 'Umbreon VMAX' })).toBeInTheDocument();
    expect(screen.getByText(/PSA 10 · Listed/)).toBeInTheDocument();
    expect(screen.getByText('Market now, same grade')).toBeInTheDocument();
    expect(screen.getByText('$3,600.00')).toBeInTheDocument();
    expect(screen.getByText(/\$94\.53 since saved/)).toBeInTheDocument();
  });

  it('says a slab with no current price for its grade has none', () => {
    show([{ ...base, currentMarketValue: null }]);
    expect(screen.getByText('No current price for this grade')).toBeInTheDocument();
    expect(screen.queryByText(/since saved/)).toBeNull();
  });

  it('does not compare a row saved before its grade was recorded', () => {
    show([{ ...base, basis: null, currentMarketValue: null }]);
    expect(screen.getByRole('heading', { name: 'Card swsh7-215' })).toBeInTheDocument();
    expect(
      screen.getByText("Not compared: this save did not record the copy's grade")
    ).toBeInTheDocument();
    expect(screen.queryByText(/since saved/)).toBeNull();
    expect(screen.queryByText(/today's market/)).toBeNull();
  });

  it('marks an estimated shipping figure as estimated', () => {
    show([{ ...base, basis: { ...base.basis!, condition: 'raw', shippingKnown: false } }]);
    expect(screen.getByText('Asked when saved, shipping estimated')).toBeInTheDocument();
    expect(screen.getByText(/Raw · Listed/)).toBeInTheDocument();
  });

  it('keeps the earlier list on screen when a refresh fails, and says so', () => {
    const onRetry = vi.fn();
    show([base], true, onRetry);
    expect(screen.getByText(/could not be refreshed/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Umbreon VMAX' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('links an https listing but gives a javascript: or data: listing no link at all', () => {
    const { container } = show([
      base,
      { ...base, id: 2, ebayListingId: 'v1|2|0', listingUrl: 'javascript:alert(1)' },
      { ...base, id: 3, ebayListingId: 'v1|3|0', listingUrl: 'data:text/html,<b>x</b>' },
    ]);
    const hrefs = Array.from(container.querySelectorAll('a[href]')).map((a) =>
      a.getAttribute('href')
    );
    expect(hrefs).toEqual(['https://www.ebay.com/itm/1']);
    expect(screen.getAllByRole('link', { name: /View on eBay/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(3);
  });
});
