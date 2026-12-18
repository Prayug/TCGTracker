import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { deriveEmptyView, deriveFeedView } from '../feedView';
import type { Deal, DealMoney, DealsMeta } from '../types';
import { DealCard } from './DealCard';
import { DealDetail } from './DealDetail';
import { DealFeed } from './DealFeed';
import { DealFeedStatus } from './DealFeedStatus';

const NOW = Date.parse('2026-03-01T12:00:00Z');

const meta = (patch: Partial<DealsMeta> = {}) =>
  ({
    ebayConfigured: true,
    cached: false,
    fetchedAt: new Date(NOW).toISOString(),
    cacheExpiresAt: null,
    error: null,
    candidateStrategy: 'marketplace',
    listingsScanned: 300,
    listingsFetched: 300,
    ebayTotal: null,
    scanning: false,
    state: 'fresh',
    ...patch,
  }) as DealsMeta;

const money: DealMoney = {
  currency: 'USD',
  priceCents: 8_000,
  priceIsFinal: true,
  shippingCents: null,
  shippingAllowanceCents: 500,
  taxRatePpm: null,
  taxCents: null,
  deliveredCents: null,
  deliveredLowCents: 8_000,
  deliveredHighCents: 8_500,
  uncertainty: ['shipping_unknown', 'tax_not_included'],
  exit: {
    saleCents: 12_000,
    sellingFeesCents: 1_630,
    outboundShippingCents: 500,
    proceedsCents: 9_870,
  },
  netAfterResaleCents: 1_370,
  assumptions: {
    status: 'assumed',
    marketplaceFeePpm: 132_500,
    fixedFeeCents: 40,
    source: 'eBay trading card fees',
    asOf: '2026-01-01',
  },
};

const deal = (patch: Partial<Deal> = {}) =>
  ({
    listingId: 'v1|100|0',
    listingUrl: 'https://www.ebay.com/itm/100',
    listingTitle: 'Charizard 4/102 Base Set Holo',
    listingImage: null,
    listingType: 'bin',
    condition: 'Ungraded',
    sellerUsername: 'seller',
    sellerFeedbackPct: 99.8,
    sellerFeedbackScore: 1200,
    listingPrice: 80,
    shipping: 0,
    shippingKnown: false,
    allInCost: 80,
    currency: 'USD',
    endDate: null,
    hoursRemaining: null,
    cardId: 'base1-4',
    uniqueIdentifier: 'base1-4|holo',
    cardName: 'Charizard',
    setId: 'base1',
    setName: 'Base Set',
    cardNumber: '4/102',
    rarity: null,
    language: 'en',
    variantKey: 'holo',
    cardImage: null,
    dealCondition: 'raw',
    gradeLabel: 'Raw',
    grader: null,
    grade: null,
    marketValue: 120,
    marketSource: 'tcgplayer',
    marketUpdatedAt: null,
    marketStale: false,
    discountAmount: 40,
    discountPercent: 33.3,
    dealScore: 80,
    scoreBreakdown: {},
    matchConfidence: 0.9,
    matchConfidenceTier: 'high',
    matchEvidence: [],
    riskFlags: [],
    liquidityScore: null,
    liquidityLabel: null,
    maxBid: null,
    money,
    ...patch,
  }) as unknown as Deal;

const noop = () => undefined;

function status(input: Partial<Parameters<typeof deriveFeedView>[0]>) {
  const view = deriveFeedView({
    meta: meta(),
    connection: 'online',
    receivedAt: NOW,
    fromDevice: false,
    nextAttemptAt: null,
    now: NOW,
    ...input,
  });
  const { container } = render(
    <DealFeedStatus view={view} refresh={undefined} pausedHidden={false} now={NOW} />
  );
  return container.querySelector('section') as HTMLElement;
}

describe('feed status on screen', () => {
  it('shows reconnecting with the age of the deals still on screen', () => {
    const el = status({
      connection: 'reconnecting',
      receivedAt: NOW - 4 * 60_000,
      nextAttemptAt: NOW + 8_000,
    });
    expect(el).toHaveAttribute('data-feed-state', 'reconnecting');
    expect(el).toHaveTextContent('Cannot reach TCGTracker');
    expect(el).toHaveTextContent('Trying again in 8s. Showing deals from 4 min ago.');
    // The age is said once, not twice.
    expect(el).not.toHaveTextContent('These deals are from');
    expect(el).toHaveTextContent('Check a listing on eBay before relying on its price.');
  });

  it('shows offline, quota and a stale crawl as different things', () => {
    expect(status({ connection: 'offline' })).toHaveTextContent('You are offline');
    expect(
      status({
        meta: meta({
          state: 'upstream_quota',
          stateDetail: {
            retryAt: new Date(NOW + 3 * 3_600_000).toISOString(),
            stalledForMs: null,
            staleReason: null,
          },
        }),
      })
    ).toHaveTextContent('eBay search limit reached');
    expect(
      status({
        meta: meta({
          state: 'stale_crawl',
          stateDetail: { retryAt: null, stalledForMs: null, staleReason: 'crawl_incomplete' },
        }),
      })
    ).toHaveTextContent('The last scan did not finish');
  });

  it('says when a refresh did not start a new scan, and when updates were paused', () => {
    const view = deriveFeedView({
      meta: meta(),
      connection: 'online',
      receivedAt: NOW,
      fromDevice: false,
      nextAttemptAt: null,
      now: NOW,
    });
    render(
      <DealFeedStatus
        view={view}
        refresh={{ requested: true, accepted: false, reason: 'too_soon', nextAllowedAt: null }}
        pausedHidden
        now={NOW}
      />
    );
    expect(screen.getByText(/A scan finished moments ago/)).toBeInTheDocument();
    expect(
      screen.getByText(/Updates paused while this tab was in the background/)
    ).toBeInTheDocument();
  });
});

describe('empty feed on screen', () => {
  const emptyFeed = (m: DealsMeta, onEmptyAction = vi.fn()) => {
    const emptyView = deriveEmptyView({
      meta: m,
      tab: 'best',
      serverDeals: 0,
      tabDeals: 0,
      changedFilters: [],
      defaultBar: { minDiscount: 12, minSavings: 5 },
    });
    render(
      <DealFeed
        deals={[]}
        emptyView={emptyView}
        tab="best"
        savedIds={new Set()}
        onOpen={noop}
        onSave={noop}
        onDismiss={noop}
        onOpenCard={noop}
        onEmptyAction={onEmptyAction}
      />
    );
    return onEmptyAction;
  };

  it('zero matches says no filters are active and offers no filter button', () => {
    emptyFeed(meta({ emptyReason: 'zero_matches' }));
    expect(screen.getByText('No tracked cards among the listings read')).toBeInTheDocument();
    expect(screen.getByText(/No filters are active\./)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('expired deals offer a refresh the reader has to press', () => {
    const onAction = emptyFeed(meta({ emptyReason: 'all_expired' }));
    expect(screen.getByText('The deals found earlier have ended')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onAction).toHaveBeenCalledWith('refresh');
  });

  it('renders nothing before the first answer', () => {
    const { container } = render(
      <DealFeed
        deals={[]}
        emptyView={null}
        tab="best"
        savedIds={new Set()}
        onOpen={noop}
        onSave={noop}
        onDismiss={noop}
        onOpenCard={noop}
        onEmptyAction={noop}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('a deal on screen', () => {
  it('shows a delivered range when shipping is not stated, and resale proceeds after fees', () => {
    render(
      <DealCard
        deal={deal()}
        saved={false}
        onOpen={noop}
        onSave={noop}
        onDismiss={noop}
        onOpenCard={noop}
      />
    );
    expect(screen.getByText('Delivered, estimated')).toBeInTheDocument();
    expect(screen.getByText('$80.00 to $85.00')).toBeInTheDocument();
    expect(screen.getByText(/shipping not stated/)).toBeInTheDocument();
    expect(screen.getByText(/\$98\.70 back if resold at market, after fees/)).toBeInTheDocument();
  });

  it('shows a live auction as a current bid that is not a final price', () => {
    render(
      <DealCard
        deal={deal({
          listingType: 'auction',
          hoursRemaining: 30,
          money: { ...money, priceIsFinal: false, netAfterResaleCents: null },
        })}
        saved={false}
        onOpen={noop}
        onSave={noop}
        onDismiss={noop}
        onOpenCard={noop}
      />
    );
    expect(screen.getByText('Current bid')).toBeInTheDocument();
    expect(screen.getByText('Not a final price')).toBeInTheDocument();
    expect(screen.queryByText(/under the market estimate/)).toBeNull();
    expect(screen.queryByText(/back if resold/)).toBeNull();
  });

  it('lists why a match is in the review queue', () => {
    render(
      <DealCard
        deal={deal({ reviewReasons: ['set_not_named', 'ambiguous_print'] })}
        saved={false}
        review
        onOpen={noop}
        onSave={noop}
        onDismiss={noop}
        onOpenCard={noop}
      />
    );
    expect(screen.getByText('Title does not name the set')).toBeInTheDocument();
    expect(screen.getByText('Title fits more than one print of this card')).toBeInTheDocument();
  });

  it('rejects a wrong match with its reason in one tap, and only opens eBay by a link', () => {
    const onVerdict = vi.fn();
    const d = deal({ matchChecks: [{ field: 'set', status: 'assumed' }] });
    render(<DealDetail deal={d} onClose={noop} onVerdict={onVerdict} verdictNote={null} />);
    expect(screen.getByText('Assumed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Different finish' }));
    expect(onVerdict).toHaveBeenCalledWith(d, 'incorrect', 'wrong_finish');
    fireEvent.click(screen.getByRole('button', { name: 'Damaged copy' }));
    expect(onVerdict).toHaveBeenLastCalledWith(d, 'incorrect', 'damaged');
    fireEvent.click(screen.getByRole('button', { name: 'Different grade or label' }));
    expect(onVerdict).toHaveBeenLastCalledWith(d, 'incorrect', 'wrong_grade');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, right card' }));
    expect(onVerdict).toHaveBeenLastCalledWith(d, 'correct', null);
    const link = screen.getByRole('link', { name: /View on eBay/ });
    expect(link).toHaveAttribute('href', 'https://www.ebay.com/itm/100');
    expect(link).toHaveAttribute('target', '_blank');
  });
});
