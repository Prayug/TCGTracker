import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, X } from 'lucide-react';
import { Basis } from '../../../components/exchange/Price';
import { formatCurrency } from '../../../utils/cardDisplay';
import type { Deal, IncorrectMatchReason } from '../types';
import {
  INCORRECT_MATCH_LABELS,
  INCORRECT_MATCH_REASONS,
  MATCH_CHECK_LABELS,
  REVIEW_REASON_LABELS,
  RISK_FLAG_LABELS,
  isLiveAuction,
} from '../types';
import { moneyView } from '../moneyView';
import { qualifiedBecause } from '../qualified';
import { safeHttpUrl } from '../safeHttpUrl';
import { DealPair, SavingLine } from './DealCard';

const CHECK_STATUS_LABELS = {
  confirmed: 'Stated in the listing',
  assumed: 'Assumed',
  not_stated: 'Not stated',
} as const;

export type MatchVerdictHandler = (
  deal: Deal,
  verdict: 'correct' | 'incorrect',
  reason: IncorrectMatchReason | null
) => void;

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-rule pt-4">
      <h3 className="mb-2 text-[15px] font-medium text-ink-primary">{title}</h3>
      {children}
    </section>
  );
}

/**
 * The listing and the print it was matched to, side by side, with the money
 * and the one-tap verdict. A dialog: Escape closes it and focus returns to
 * where it was. It is drawn on the document body, so the page column's
 * spacing cannot push it down and leave the header usable behind it.
 */
export function DealDetail({
  deal,
  onClose,
  onVerdict,
  verdictNote,
  onOpenCard,
}: {
  deal: Deal;
  onClose: () => void;
  /** Opens the matched print's own page: its price history and sales. */
  onOpenCard?: () => void;
  /** One tap records whether this match is right; a wrong match takes its reason. */
  onVerdict: MatchVerdictHandler;
  /** What happened to the last tap, e.g. a sign-in prompt or a failure. */
  verdictNote: string | null;
}) {
  const money = moneyView(deal);
  const live = isLiveAuction(deal);
  const because = qualifiedBecause(deal);
  const listingHref = safeHttpUrl(deal.listingUrl);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // The page re-renders every few seconds; the latest close handler must not re-run the focus effect.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex="0"]'
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);

  return createPortal(
    <>
      <div className="fixed inset-0 z-40 bg-black/50" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="deal-detail-title"
        className="fixed inset-y-0 right-0 z-50 w-full max-w-lg overflow-y-auto border-l border-border bg-surface-raised pb-[env(safe-area-inset-bottom)] shadow-elevated"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-rule bg-surface-raised px-4 py-2">
          <h2
            id="deal-detail-title"
            className="min-w-0 truncate font-display text-[20px] text-ink-primary"
          >
            {deal.cardName}
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
            aria-label="Close detail"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="space-y-4 p-4">
          <DealPair deal={deal} lead />
          <p className="text-[13px] text-ink-secondary">{deal.listingTitle}</p>
          {listingHref ? (
            <a
              href={listingHref}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary h-11 w-full justify-center"
            >
              <ExternalLink className="h-4 w-4" aria-hidden />
              View on eBay
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}

          <DetailSection title="What it costs delivered">
            <p className="text-meta text-ink-muted">{money.label}</p>
            <p className="font-mono text-[22px] tabular-nums text-ink-primary">{money.amount}</p>
            <p className="text-[13px] text-ink-secondary">{money.parts.join(' + ')}</p>
            <ul className="mt-1 text-[12.5px] text-ink-muted">
              {money.caveats.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {deal.listingType === 'auction' && deal.maxBid != null ? (
              <p className="mt-2 text-[13px] text-ink-secondary">
                Bid ceiling for a {deal.desiredAuctionMargin}% margin after fees, delivered:{' '}
                <span className="font-mono tabular-nums">{formatCurrency(deal.maxBid)}</span>
              </p>
            ) : null}
          </DetailSection>

          <DetailSection title="Market evidence for this print">
            <p className="font-mono text-[18px] tabular-nums text-ink-primary">
              {formatCurrency(deal.marketValue)}
            </p>
            <Basis
              kind={deal.marketSource}
              detail={deal.dealCondition === 'graded' ? `${deal.gradeLabel} only` : deal.gradeLabel}
              asOf={deal.marketUpdatedAt}
              stale={deal.marketStale}
              className="text-[12.5px]"
            />
            {deal.nmMarketValue != null &&
            deal.conditionFactor != null &&
            deal.conditionFactor < 1 ? (
              <p className="mt-1 text-[12.5px] text-ink-muted">
                {deal.cardConditionLabel || 'Played'}: {Math.round(deal.conditionFactor * 100)}% of
                the near mint price, {formatCurrency(deal.nmMarketValue)}.
              </p>
            ) : null}
            {live ? (
              <p className="mt-2 text-[13px] text-ink-secondary">
                Live auction: this is the current bid, not a final price. Savings show in the last 2
                hours.
              </p>
            ) : (
              <SavingLine deal={deal} className="mt-2" />
            )}
            {onOpenCard ? (
              <button
                type="button"
                onClick={onOpenCard}
                className="btn-ghost -ml-2 mt-1 h-11 px-2 text-[13px] text-accent sm:h-9"
              >
                Price history and sales for this print
              </button>
            ) : null}
            {money.exit ? (
              <div className="mt-2">
                <p className="text-[13px] text-ink-primary">
                  If resold at market: {money.exit.proceeds} back
                  {money.exit.net ? ` · ${money.exit.net}` : ''}
                </p>
                <p className="text-[12px] text-ink-muted">{money.exit.detail}</p>
              </div>
            ) : null}
          </DetailSection>

          <DetailSection title="Is this the right card?">
            {because ? <p className="mb-2 text-[13px] text-ink-secondary">{because}</p> : null}
            {deal.reviewReasons?.length ? (
              <ul className="mb-2 space-y-1 border-l-2 border-warn pl-2 text-[13px] text-ink-primary">
                {deal.reviewReasons.map((reason) => (
                  <li key={reason}>{REVIEW_REASON_LABELS[reason]}</li>
                ))}
              </ul>
            ) : null}
            {deal.matchChecks?.length ? (
              <dl className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[13px]">
                {deal.matchChecks.map((check) => (
                  <div key={check.field} className="contents">
                    <dt className="text-ink-secondary">{MATCH_CHECK_LABELS[check.field]}</dt>
                    <dd
                      className={
                        check.status === 'confirmed'
                          ? 'text-ink-secondary'
                          : 'font-medium text-ink-primary'
                      }
                    >
                      {CHECK_STATUS_LABELS[check.status]}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {deal.yourVerdict ? (
              <p className="mb-2 text-[13px] text-ink-secondary">
                You marked this match {deal.yourVerdict === 'correct' ? 'right' : 'wrong'}.
              </p>
            ) : null}
            <button
              type="button"
              onClick={() => onVerdict(deal, 'correct', null)}
              className="btn-secondary h-11"
            >
              Yes, right card
            </button>
            <p className="mt-3 text-[13px] text-ink-secondary">No, it is a:</p>
            <div className="mt-1 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {INCORRECT_MATCH_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  onClick={() => onVerdict(deal, 'incorrect', reason)}
                  className="btn-ghost h-11 justify-start border border-border-subtle px-2.5 text-left text-[12.5px]"
                >
                  {INCORRECT_MATCH_LABELS[reason]}
                </button>
              ))}
            </div>
            {verdictNote ? (
              <p className="mt-2 text-[13px] text-ink-secondary" role="status">
                {verdictNote}
              </p>
            ) : null}
            <p className="mt-2 text-[12px] text-ink-muted">
              A wrong match leaves your feed and counts against the match precision shown at the
              foot of this page.
            </p>
          </DetailSection>

          <DetailSection title="Listing">
            <dl className="grid grid-cols-2 gap-2 text-[13px]">
              <div>
                <dt className="text-[12px] text-ink-muted">Type</dt>
                <dd>{deal.listingType === 'auction' ? 'Auction' : 'Buy It Now'}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-muted">Condition stated</dt>
                <dd>{deal.condition || 'Not stated'}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-muted">Seller</dt>
                <dd className="truncate">
                  {deal.sellerUsername || 'Not shown'}
                  {deal.sellerFeedbackPct != null ? ` · ${deal.sellerFeedbackPct}%` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-muted">Ends</dt>
                <dd>
                  {deal.endDate
                    ? new Date(deal.endDate).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })
                    : 'No end time'}
                </dd>
              </div>
            </dl>
            {deal.riskFlags.length > 0 ? (
              <ul className="mt-2 space-y-1 border-l-2 border-warn pl-2 text-[13px] text-ink-primary">
                {deal.riskFlags.map((flag) => (
                  <li key={flag}>{RISK_FLAG_LABELS[flag]}</li>
                ))}
              </ul>
            ) : null}
            <p className="mt-2 text-[12px] text-ink-muted">
              Match confidence {Math.round(deal.matchConfidence * 100)}% ({deal.matchConfidenceTier}
              ).
            </p>
          </DetailSection>
        </div>
      </div>
    </>,
    document.body
  );
}
