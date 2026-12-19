import { Bookmark, ExternalLink, X } from 'lucide-react';
import { Artwork } from '../../../components/exchange/Artwork';
import { Basis } from '../../../components/exchange/Price';
import { formatCurrency, formatPercent } from '../../../utils/cardDisplay';
import { cn } from '@/lib/utils';
import type { Deal } from '../types';
import { REVIEW_REASON_LABELS, RISK_FLAG_LABELS, isLiveAuction } from '../types';
import { formatCents, moneyView, underMarket } from '../moneyView';
import { printLabel } from '../labels';
import { qualifiedBecause } from '../qualified';
import { safeHttpUrl } from '../safeHttpUrl';
import { PriceRuler } from './PriceRuler';

const CONFIDENCE_LABEL: Record<Deal['matchConfidenceTier'], string> = {
  high: 'Strong match',
  medium: 'Likely match',
  low: 'Weak match, check the listing',
  unresolved: 'Unconfirmed match',
};

function formatTimeRemaining(hours: number | null): string | null {
  if (hours == null) return null;
  if (hours < 0) return 'Ended';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m left`;
  if (hours < 24) return `${Math.round(hours)}h left`;
  return `${Math.round(hours / 24)}d left`;
}

/**
 * How far under the market estimate the delivered total shown beside it sits
 * (tax included when the reader gave a rate). An auction's is at its current bid.
 */
export function SavingLine({ deal, className }: { deal: Deal; className?: string }) {
  const under = underMarket(deal);
  const atBid = deal.listingType === 'auction' ? ' at the current bid' : '';
  if (under.cents <= 0) {
    return (
      <p className={cn('text-[13px] text-ink-secondary', className)}>
        {under.cents === 0
          ? `At the market estimate, delivered${atBid}`
          : `${formatCents(-under.cents)} over the market estimate, delivered${atBid}`}
      </p>
    );
  }
  return (
    <p className={cn('text-[13px] font-medium text-ink-primary', className)}>
      <span aria-hidden className="mr-1 text-gain">
        ▼
      </span>
      {formatCents(under.cents)} ({formatPercent(under.percent)}) under the market estimate
      {atBid}
    </p>
  );
}

/** The seller's photo and the print it was matched to, side by side at card proportions. */
export function DealPair({ deal, lead = false }: { deal: Deal; lead?: boolean }) {
  const frame = lead ? 'w-[8.5rem] sm:w-[11rem]' : 'w-[4.25rem] sm:w-[5.25rem]';
  return (
    <div className="flex items-start gap-2">
      <figure className={cn('m-0 shrink-0', frame)}>
        {deal.listingImage ? (
          <img
            src={deal.listingImage}
            alt={`Seller's photo: ${deal.listingTitle}`}
            loading={lead ? 'eager' : 'lazy'}
            className="aspect-[5/7] w-full rounded-sm border border-rule bg-surface-inset object-contain"
          />
        ) : (
          <span className="grid aspect-[5/7] w-full place-items-center rounded-sm border border-dashed border-border-strong px-1 text-center text-[11px] text-ink-muted">
            No seller photo
          </span>
        )}
        <figcaption className="mt-1 text-[11.5px] leading-tight text-ink-muted">Listing</figcaption>
      </figure>
      <figure className={cn('m-0 shrink-0', frame)}>
        <Artwork
          card={{
            id: deal.cardId,
            name: deal.cardName,
            number: deal.cardNumber ?? undefined,
            set: { id: deal.setId, name: deal.setName },
            images: deal.cardImage ? { small: deal.cardImage, large: deal.cardImage } : undefined,
          }}
          printName={printLabel(deal.variantKey) ?? undefined}
          size={lead ? 'large' : 'small'}
          flat={!lead}
          alt={`Matched print: ${deal.cardName}`}
        />
        <figcaption className="mt-1 text-[11.5px] leading-tight text-ink-muted">
          Matched print
        </figcaption>
      </figure>
    </div>
  );
}

/**
 * One eBay listing beside the exact print it was matched to and that print's
 * market price. The listing figure is an asking price or a current bid, never
 * a sale; the market figure carries its source and date; resale proceeds come
 * from the shared cost engine on the server.
 */
export function DealCard({
  deal,
  saved,
  review = false,
  lead = false,
  onOpen,
  onSave,
  onDismiss,
  onOpenCard,
}: {
  deal: Deal;
  saved: boolean;
  /** In the review queue: the match is not confirmed, so say why instead of calling it a deal. */
  review?: boolean;
  /** The first deal on the page, set large. */
  lead?: boolean;
  onOpen: () => void;
  onSave: () => void;
  onDismiss: () => void;
  onOpenCard: () => void;
}) {
  const remaining = formatTimeRemaining(deal.hoursRemaining);
  const visibleFlags = deal.riskFlags.slice(0, 2);
  const live = isLiveAuction(deal);
  const money = moneyView(deal);
  const listingHref = safeHttpUrl(deal.listingUrl);
  const reviewReasons = review ? (deal.reviewReasons ?? []) : [];
  const because = qualifiedBecause(deal);
  const caption = [
    deal.setName,
    deal.cardNumber ? `No. ${deal.cardNumber}` : null,
    printLabel(deal.variantKey),
    deal.gradeLabel,
  ].filter(Boolean);
  const TitleTag = lead ? 'h2' : 'h3';

  return (
    <article
      className={cn(
        'grid gap-x-4 gap-y-3 border-b border-rule py-4',
        lead
          ? 'grid-cols-1 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-8 sm:py-6'
          : 'grid-cols-[auto_minmax(0,1fr)]'
      )}
      aria-label={`${deal.cardName}, ${review ? 'match to review' : 'deal'}`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="self-start rounded-sm text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:row-span-2"
        aria-label={`Compare the listing with the matched print: ${deal.cardName}`}
      >
        <DealPair deal={deal} lead={lead} />
      </button>

      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <TitleTag
            className={cn(
              'font-display leading-tight text-ink-primary',
              lead ? 'text-[26px] sm:text-[30px]' : 'text-[17px]'
            )}
          >
            <button type="button" onClick={onOpen} className="text-left hover:underline">
              {deal.cardName}
            </button>
          </TitleTag>
          <p className="mt-0.5 text-[12.5px] text-ink-muted">{caption.join(' · ')}</p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary sm:h-9 sm:w-9"
          aria-label={`Dismiss ${deal.cardName} deal`}
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div className={cn('min-w-0', !lead && 'col-span-2 sm:col-span-1 sm:col-start-2')}>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
          <div className="min-w-0">
            <dt className="text-meta text-ink-muted">{live ? 'Current bid' : money.label}</dt>
            <dd
              className={cn(
                'font-mono tabular-nums text-ink-primary',
                lead ? 'text-[24px]' : 'text-[17px]'
              )}
            >
              {live ? formatCurrency(deal.listingPrice) : money.amount}
            </dd>
            <dd className="text-[12px] text-ink-muted">{money.parts.slice(1).join(' · ')}</dd>
            {live ? <dd className="text-[12px] text-ink-muted">Not a final price</dd> : null}
          </div>
          <div className="min-w-0">
            <dt className="text-meta text-ink-muted">Market, this print and grade</dt>
            <dd
              className={cn(
                'font-mono tabular-nums text-ink-secondary',
                lead ? 'text-[24px]' : 'text-[17px]'
              )}
            >
              {formatCurrency(deal.marketValue)}
            </dd>
            <dd>
              <Basis
                kind={deal.marketSource}
                asOf={deal.marketUpdatedAt}
                stale={deal.marketStale}
                className="text-[12px]"
              />
            </dd>
          </div>
        </dl>

        <PriceRuler
          ask={live ? deal.listingPrice : underMarket(deal).deliveredCents / 100}
          market={deal.marketValue}
          askLabel={deal.listingType === 'auction' ? 'Bid' : 'Ask'}
          showSaving={!live}
        />

        {!live ? <SavingLine deal={deal} /> : null}
        {!live && money.exit?.net ? (
          <p className="text-[12.5px] text-ink-secondary">
            {money.exit.proceeds} back if resold at market, after fees: {money.exit.net}
          </p>
        ) : null}
        {deal.listingType === 'auction' ? (
          <p className="mt-1 text-[12.5px] text-ink-secondary">
            {deal.maxBid != null
              ? `Bid up to ${formatCurrency(deal.maxBid)} to keep ${deal.desiredAuctionMargin}% of ${
                  money.exit?.proceeds ?? 'the resale proceeds'
                } after fees, delivered.`
              : money.exit
                ? `No bid keeps a ${deal.desiredAuctionMargin}% margin after fees and shipping.`
                : 'No bid ceiling: this print has no market price to resell against.'}
          </p>
        ) : null}
        {because ? (
          <p className="mt-1 text-[12.5px] text-ink-secondary">
            <span className="text-ink-muted">
              {review ? 'What the listing says: ' : 'Why it qualified: '}
            </span>
            {because}
          </p>
        ) : null}
        {deal.relist ? (
          <p className="text-[12.5px] text-ink-muted">
            Relisted: the same seller listed this copy before
          </p>
        ) : null}
        {deal.fromSnapshot ? (
          <p className="text-[12.5px] text-ink-muted">
            From the last finished scan; not yet seen by the scan running now
          </p>
        ) : null}
        {reviewReasons.length ? (
          <ul className="mt-1 border-l-2 border-warn pl-2 text-[12.5px] text-ink-primary">
            {reviewReasons.map((reason) => (
              <li key={reason}>{REVIEW_REASON_LABELS[reason]}</li>
            ))}
          </ul>
        ) : null}

        <p className="mt-2 text-[12px] text-ink-muted">
          <span
            className={cn(
              deal.matchConfidenceTier === 'low' || deal.matchConfidenceTier === 'unresolved'
                ? 'font-medium text-ink-primary'
                : undefined
            )}
          >
            {CONFIDENCE_LABEL[deal.matchConfidenceTier]}
          </span>
          {' · '}
          {deal.listingType === 'auction' ? (live ? 'Live auction' : 'Auction') : 'Buy It Now'}
          {remaining ? ` · ${remaining}` : ''}
          {deal.liquidityLabel ? ` · ${deal.liquidityLabel}` : ''}
        </p>
        {visibleFlags.length ? (
          <ul className="mt-1 flex flex-wrap gap-x-3 border-l-2 border-warn pl-2 text-[12px] text-ink-primary">
            {visibleFlags.map((flag) => (
              <li key={flag}>{RISK_FLAG_LABELS[flag]}</li>
            ))}
          </ul>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {listingHref ? (
            <a
              href={listingHref}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary h-11 sm:h-9"
            >
              <ExternalLink className="h-4 w-4" aria-hidden />
              View on eBay
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
          <button type="button" onClick={onOpen} className="btn-secondary h-11 sm:h-9">
            {review ? 'Check the match' : 'Compare'}
          </button>
          <button type="button" onClick={onOpenCard} className="btn-ghost h-11 sm:h-9">
            Card details
          </button>
          <button
            type="button"
            onClick={onSave}
            className={cn('btn-ghost h-11 sm:h-9', saved && 'text-accent')}
            aria-pressed={saved}
          >
            <Bookmark className={cn('h-4 w-4', saved && 'fill-current')} aria-hidden />
            {saved ? 'Saved' : 'Save'}
          </button>
        </div>
      </div>
    </article>
  );
}
