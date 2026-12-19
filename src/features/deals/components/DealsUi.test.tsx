import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Deal, DealMoney, SavedEbayDeal } from '../types';
import { printLabel } from '../labels';
import { qualifiedBecause } from '../qualified';
import { DealCard } from './DealCard';
import { DealDetail } from './DealDetail';
import { DealFeed } from './DealFeed';
import { SavedDeals } from './SavedDeals';
import { savedRowMoney } from '../savedMoney';

vi.mock('../../../services/dealsApi', () => ({
  fetchMatchPrecision: vi.fn(),
}));

const money: DealMoney = {
  currency: 'USD',
  priceCents: 8_000,
  priceIsFinal: true,
  shippingCents: 499,
  shippingAllowanceCents: 500,
  taxRatePpm: null,
  taxCents: null,
  deliveredCents: 8_499,
  deliveredLowCents: 8_499,
  deliveredHighCents: 8_499,
  uncertainty: ['tax_not_included'],
  exit: {
    saleCents: 12_000,
    sellingFeesCents: 1_630,
    outboundShippingCents: 500,
    proceedsCents: 9_870,
  },
  netAfterResaleCents: 1_371,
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
    listingId: 'v1|200|0',
    listingUrl: 'https://www.ebay.com/itm/200',
    listingTitle: 'Umbreon VMAX 215/203 Evolving Skies alt art NM',
    listingImage: 'https://i.ebayimg.com/images/g/x/s-l500.jpg',
    listingType: 'bin',
    condition: 'Ungraded',
    sellerUsername: 'seller',
    sellerFeedbackPct: 99.8,
    sellerFeedbackScore: 1200,
    listingPrice: 80,
    shipping: 4.99,
    shippingKnown: true,
    allInCost: 84.99,
    currency: 'USD',
    endDate: null,
    hoursRemaining: null,
    cardId: 'swsh7-215',
    uniqueIdentifier: 'swsh7-215|holofoil',
    cardName: 'Umbreon VMAX',
    setId: 'swsh7',
    setName: 'Evolving Skies',
    cardNumber: '215',
    rarity: null,
    language: 'en',
    variantKey: 'holofoil',
    cardImage: null,
    dealCondition: 'raw',
    gradeLabel: 'Raw',
    grader: null,
    grade: null,
    marketValue: 120,
    marketSource: 'TCGplayer market',
    marketUpdatedAt: '2026-02-28T00:00:00Z',
    marketStale: false,
    discountAmount: 35.01,
    discountPercent: 29.2,
    dealScore: 80,
    scoreBreakdown: {},
    matchConfidence: 0.95,
    matchConfidenceTier: 'high',
    matchEvidence: ['exact_card_number', 'set_match'],
    matchChecks: [
      { field: 'number', status: 'confirmed' },
      { field: 'set', status: 'confirmed' },
      { field: 'print', status: 'confirmed' },
      { field: 'condition', status: 'assumed' },
    ],
    riskFlags: [],
    liquidityScore: null,
    liquidityLabel: null,
    maxBid: null,
    desiredAuctionMargin: null,
    feed: 'deal',
    money,
    ...patch,
  }) as unknown as Deal;

const noop = () => undefined;

afterEach(() => {
  vi.clearAllMocks();
});

describe('a deal shows the listing beside the print it matched', () => {
  it('puts the seller photo and the matched print side by side, with why it qualified', () => {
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
    expect(screen.getByAltText(/Seller's photo: Umbreon VMAX 215\/203/)).toBeInTheDocument();
    expect(screen.getByText('Listing')).toBeInTheDocument();
    expect(screen.getByText('Matched print')).toBeInTheDocument();
    expect(screen.getByText('Delivered')).toBeInTheDocument();
    expect(screen.getByText('$84.99')).toBeInTheDocument();
    expect(
      screen.getByText('Stated in the listing: number, set and print; assumed: condition.')
    ).toBeInTheDocument();
  });

  it('labels an auction ceiling as a bid after fees, never as a purchase', () => {
    render(
      <DealCard
        deal={deal({
          listingType: 'auction',
          endDate: new Date(Date.now() + 30 * 3_600_000).toISOString(),
          hoursRemaining: 30,
          maxBid: 78.9,
          desiredAuctionMargin: 15,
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
    expect(
      screen.getByText('Bid up to $78.90 to keep 15% of $98.70 after fees, delivered.')
    ).toBeInTheDocument();
  });

  it('measures the saving from the delivered total shown beside it, tax included', () => {
    // $80 + $4.99 shipping + 8.25% tax on both = $92.00 delivered, against $120 market.
    const taxed: DealMoney = {
      ...money,
      taxRatePpm: 82_500,
      taxCents: 701,
      deliveredCents: 9_200,
      deliveredLowCents: 9_200,
      deliveredHighCents: 9_200,
      uncertainty: [],
      netAfterResaleCents: 670,
    };
    const props = { saved: false, onOpen: noop, onSave: noop, onDismiss: noop, onOpenCard: noop };
    const { unmount } = render(<DealCard deal={deal({ money: taxed })} {...props} />);
    expect(screen.getByText('$92.00')).toBeInTheDocument();
    expect(screen.getByText(/\$28\.00 \(23\.3%\) under the market estimate/)).toBeInTheDocument();
    expect(screen.queryByText(/\$35\.01/)).toBeNull();
    unmount();
    render(
      <DealDetail
        deal={deal({ money: taxed })}
        onClose={noop}
        onVerdict={noop}
        verdictNote={null}
      />
    );
    expect(screen.getByText(/\$28\.00 \(23\.3%\) under/)).toBeInTheDocument();
    expect(screen.queryByText(/\$35\.01/)).toBeNull();
  });

  it('an auction in its last hours shows its saving at the current bid, never as an ask', () => {
    render(
      <DealCard
        deal={deal({
          listingType: 'auction',
          endDate: new Date(Date.now() + 1 * 3_600_000).toISOString(),
          hoursRemaining: 1,
          maxBid: 78.9,
          desiredAuctionMargin: 15,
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
    expect(screen.getByText(/under the market estimate at the current bid/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Bid \$84\.99 against/ })).toBeInTheDocument();
  });

  it('sets the best deal large and keeps the review queue a plain list', () => {
    const deals = [deal(), deal({ listingId: 'v1|201|0', cardName: 'Umbreon V' })];
    const props = {
      deals,
      emptyView: null,
      savedIds: new Set<string>(),
      onOpen: noop,
      onSave: noop,
      onDismiss: noop,
      onOpenCard: noop,
      onEmptyAction: noop,
    };
    const { unmount } = render(<DealFeed {...props} tab="best" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Umbreon VMAX' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Umbreon V' })).toBeInTheDocument();
    unmount();
    render(<DealFeed {...props} tab="review" />);
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Check the match' })).toHaveLength(2);
  });
});

describe('printLabel', () => {
  it('turns finish keys into words', () => {
    expect(printLabel('reverseHolofoil')).toBe('Reverse holofoil');
    expect(printLabel('1stEditionHolofoil')).toBe('1st edition holofoil');
    expect(printLabel('holofoil')).toBe('Holofoil');
    expect(printLabel(null)).toBeNull();
  });
});

describe('qualifiedBecause', () => {
  it('falls back to the match evidence when there are no checks', () => {
    expect(qualifiedBecause({ matchChecks: [], matchEvidence: ['exact_card_number'] })).toBe(
      'Matched on the number.'
    );
    expect(qualifiedBecause({ matchChecks: undefined, matchEvidence: [] })).toBeNull();
  });

  it('names what the listing leaves out', () => {
    expect(
      qualifiedBecause({
        matchChecks: [
          { field: 'set', status: 'not_stated' },
          { field: 'language', status: 'assumed' },
        ],
        matchEvidence: [],
      })
    ).toBe('Assumed: language; not stated: set.');
  });
});

describe('deal detail dialog', () => {
  it('takes focus, closes on Escape and gives focus back', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    const { unmount } = render(
      <DealDetail deal={deal()} onClose={onClose} onVerdict={noop} verdictNote={null} />
    );
    expect(screen.getByRole('dialog', { name: 'Umbreon VMAX' })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close detail' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

const savedRow = (patch: Partial<SavedEbayDeal> = {}): SavedEbayDeal => ({
  id: 1,
  userId: 7,
  game: 'pokemon',
  ebayListingId: 'v1|200|0',
  cardId: 'swsh7-215',
  uniqueIdentifier: 'swsh7-215|holofoil',
  listingUrl: 'https://www.ebay.com/itm/200',
  listingPrice: 80,
  shippingPrice: 4.99,
  marketPriceSnapshot: 120,
  discountPercentSnapshot: 29.2,
  matchConfidence: 0.95,
  listingEndTime: null,
  status: 'active',
  createdAt: '2026-02-20T10:00:00Z',
  updatedAt: '2026-02-20T10:00:00Z',
  currentMarketValue: 131.5,
  ...patch,
});

describe('saved deals', () => {
  const base = {
    loading: false,
    failed: false,
    signedIn: true,
    known: new Map<string, Deal>(),
    onSignIn: noop,
    onRetry: noop,
    onRemove: noop,
  };

  it('works in cents: asked with shipping, market then and now, and the move since saved', () => {
    expect(savedRowMoney(savedRow())).toEqual({
      askedCents: 8_499,
      thenCents: 12_000,
      nowCents: 13_150,
      underNowCents: 4_651,
      moveCents: 1_150,
    });
    expect(savedRowMoney(savedRow({ currentMarketValue: null })).nowCents).toBeNull();
  });

  it('shows each saved listing with its breakdown and names it from the feed when it can', () => {
    render(<SavedDeals {...base} saved={[savedRow()]} known={new Map([['v1|200|0', deal()]])} />);
    expect(screen.getByRole('heading', { name: 'Umbreon VMAX' })).toBeInTheDocument();
    expect(screen.getByText('$84.99')).toBeInTheDocument();
    expect(screen.getByText('$131.50')).toBeInTheDocument();
    expect(screen.getByText(/\+\$11\.50 since saved/)).toBeInTheDocument();
    expect(screen.getByText("$46.51 under today's market at the saved price.")).toBeInTheDocument();
  });

  it('says unknown when there is no current price, never $0', () => {
    render(<SavedDeals {...base} saved={[savedRow({ currentMarketValue: null })]} />);
    expect(screen.getByText('No current price')).toBeInTheDocument();
    expect(screen.queryByText('$0.00')).toBeNull();
  });

  it('never calls a failed load "no saved deals"', () => {
    const onRetry = vi.fn();
    render(<SavedDeals {...base} failed saved={[]} onRetry={onRetry} />);
    expect(screen.getByText('Saved deals did not load')).toBeInTheDocument();
    expect(screen.queryByText('No saved deals')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('asks a guest to sign in instead of showing an empty list', () => {
    render(<SavedDeals {...base} signedIn={false} saved={[]} />);
    expect(screen.getByText('Sign in to keep deals')).toBeInTheDocument();
  });
});

describe('match precision on the page', () => {
  it('reports the synthetic benchmark, and the reviewed tally for a signed-in reader', async () => {
    const api = await import('../../../services/dealsApi');
    const { MatchPrecision } = await import('./MatchPrecision');
    vi.mocked(api.fetchMatchPrecision).mockResolvedValue({
      synthetic: {
        cases: 130,
        accepted: 36,
        acceptedCorrect: 36,
        acceptPrecision: 1,
        exactRecall: 0.8571,
        reviewRate: 0.0615,
        classes: [
          {
            class: 'exact',
            support: 42,
            truePositives: 36,
            predicted: 36,
            precision: 1,
            recall: 0.8571,
            review: 6,
            wrongAccepts: 0,
          },
        ],
      },
      reviewed: null,
      tally: {
        confirmed: 3,
        rejected: 1,
        byReason: { damaged: 1 },
        observedPrecision: 0.75,
      },
    });
    render(<MatchPrecision signedIn />);
    await waitFor(() =>
      expect(screen.getByText(/On 130 hand-labelled listings/)).toBeInTheDocument()
    );
    expect(screen.getByText(/precision 100%/)).toBeInTheDocument();
    expect(screen.getByText('Exact print and grade')).toBeInTheDocument();
    expect(
      screen.getByText(/People reviewed 4 matches: 3 confirmed, 1 rejected \(1 damaged copy\)/)
    ).toBeInTheDocument();
    expect(screen.getByText(/75\.0% right as shown/)).toBeInTheDocument();
  });
});
