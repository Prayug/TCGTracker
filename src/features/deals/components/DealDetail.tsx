import { X } from 'lucide-react';
import { formatCurrency, formatPercent } from '../../../utils/cardDisplay';
import type { Deal, IncorrectMatchReason } from '../types';
import {
  EVIDENCE_LABELS,
  INCORRECT_MATCH_LABELS,
  INCORRECT_MATCH_REASONS,
  MATCH_CHECK_LABELS,
  REVIEW_REASON_LABELS,
  RISK_FLAG_LABELS,
  isLiveAuction,
} from '../types';
import { moneyView } from '../moneyView';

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

function formatUpdated(iso: string | null): string {
  if (!iso) return 'Unknown';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return iso;
  const hours = ms / 3600000;
  if (hours < 1) return 'Updated just now';
  if (hours < 24) return `Updated ${Math.round(hours)}h ago`;
  return `Updated ${Math.round(hours / 24)}d ago`;
}

export function DealDetail({
  deal,
  onClose,
  onVerdict,
  verdictNote,
}: {
  deal: Deal;
  onClose: () => void;
  /** One tap records whether this match is right; a wrong match takes its reason. */
  onVerdict: MatchVerdictHandler;
  /** What happened to the last tap, e.g. a sign-in prompt or a failure. */
  verdictNote: string | null;
}) {
  const money = moneyView(deal);
  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/50"
        onClick={onClose}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
        role="button"
        tabIndex={0}
        aria-label="Close deal detail"
      />
      <aside className="fixed inset-y-0 right-0 z-50 w-full max-w-md overflow-y-auto border-l border-border-default bg-surface-overlay shadow-elevated">
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h2 className="truncate text-sm font-semibold text-ink-primary">{deal.cardName}</h2>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
            aria-label="Close detail"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-6 p-4">
          {deal.listingImage && (
            <img
              src={deal.listingImage}
              alt=""
              className="mx-auto max-h-64 rounded-xl object-contain"
            />
          )}
          <a
            href={deal.listingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-primary inline-flex h-9 w-full items-center justify-center text-xs"
          >
            View on eBay
          </a>

          <section>
            <h3 className="section-label mb-2">Listing</h3>
            <p className="text-sm text-ink-secondary">{deal.listingTitle}</p>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
              <div>
                <dt className="text-xs text-ink-muted">Type</dt>
                <dd>{deal.listingType === 'auction' ? 'Auction opportunity' : 'Buy It Now'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Condition</dt>
                <dd>{deal.condition || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Seller</dt>
                <dd>
                  {deal.sellerUsername || '—'}
                  {deal.sellerFeedbackPct != null ? ` · ${deal.sellerFeedbackPct}%` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Shipping</dt>
                <dd>
                  {deal.shippingKnown === false
                    ? 'Not stated'
                    : deal.shipping === 0
                      ? 'Free'
                      : formatCurrency(deal.shipping)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Ends</dt>
                <dd>
                  {deal.endDate
                    ? new Date(deal.endDate).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })
                    : '—'}
                </dd>
              </div>
            </dl>
          </section>

          <section>
            <h3 className="section-label mb-2">TCGTracker Match</h3>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <div>
                <dt className="text-xs text-ink-muted">Card</dt>
                <dd>{deal.cardName}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Set</dt>
                <dd>{deal.setName}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Number</dt>
                <dd>{deal.cardNumber || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Language</dt>
                <dd className="uppercase">{deal.language}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Variant</dt>
                <dd>{deal.variantKey || 'normal'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Grade</dt>
                <dd>{deal.gradeLabel}</dd>
              </div>
            </dl>
          </section>

          <section>
            <h3 className="section-label mb-2">Pricing Comparison</h3>
            <div className="rounded-xl border border-border-subtle bg-surface-inset p-3">
              <p className="text-xs text-ink-muted">{money.label}</p>
              <p className="font-mono text-xl font-semibold text-ink-primary">{money.amount}</p>
              <p className="text-sm text-ink-secondary">{money.parts.join(' + ')}</p>
              <ul className="mt-1 text-xs text-ink-muted">
                {money.caveats.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p className="mt-2 text-sm">
                Market value: {formatCurrency(deal.marketValue)}
                {deal.nmMarketValue != null &&
                deal.conditionFactor != null &&
                deal.conditionFactor < 1
                  ? ` · ${deal.cardConditionLabel || 'played'} (${Math.round(deal.conditionFactor * 100)}% of NM ${formatCurrency(deal.nmMarketValue)})`
                  : ''}
              </p>
              <p className="text-xs text-ink-muted">
                Source: {deal.marketSource}
                {deal.dealCondition === 'graded' ? ` · ${deal.gradeLabel} reference` : ''}
                {deal.marketStale ? ' · stale' : ''} · {formatUpdated(deal.marketUpdatedAt)}
              </p>
              {isLiveAuction(deal) ? (
                <p className="mt-2 text-sm text-ink-secondary">
                  Live auction: this is the current bid, not a final price. Savings show in the last
                  2 hours.
                </p>
              ) : (
                <p className="mt-2 font-medium text-gain">
                  {formatCurrency(deal.discountAmount)} · {formatPercent(deal.discountPercent)}{' '}
                  below market
                </p>
              )}
              {deal.listingType === 'auction' && deal.maxBid != null && (
                <p className="mt-2 text-sm text-ink-secondary">
                  Max bid for {deal.desiredAuctionMargin}% margin: {formatCurrency(deal.maxBid)}
                </p>
              )}
              {money.exit ? (
                <div className="mt-3 border-t border-border-subtle pt-2">
                  <p className="text-sm">
                    If resold at market: {money.exit.proceeds} back
                    {money.exit.net ? ` · ${money.exit.net}` : ''}
                  </p>
                  <p className="text-xs text-ink-muted">{money.exit.detail}</p>
                </div>
              ) : null}
            </div>
          </section>

          <section>
            <h3 className="section-label mb-2">Is this the right card?</h3>
            {deal.reviewReasons?.length ? (
              <ul className="mb-2 space-y-1 text-sm text-warn">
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
                    <dd className={check.status === 'confirmed' ? 'text-ink-primary' : 'text-warn'}>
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
              className="btn-secondary h-9"
            >
              Yes, right card
            </button>
            <p className="mt-3 text-[13px] text-ink-secondary">No, it is a:</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {INCORRECT_MATCH_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  onClick={() => onVerdict(deal, 'incorrect', reason)}
                  className="btn-ghost h-9 border border-border-subtle text-[12.5px]"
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
            <p className="mt-2 text-xs text-ink-muted">
              A wrong match leaves your feed and is used to measure how often matching is right.
            </p>
          </section>

          <section>
            <h3 className="section-label mb-2">Why We Matched It</h3>
            <ul className="space-y-1 text-sm text-ink-secondary">
              {deal.matchEvidence.map((code) => (
                <li key={code}>{EVIDENCE_LABELS[code]}</li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-ink-muted">
              Confidence {deal.matchConfidenceTier} ({Math.round(deal.matchConfidence * 100)}%)
            </p>
          </section>

          {deal.riskFlags.length > 0 && (
            <section>
              <h3 className="section-label mb-2">Warnings</h3>
              <ul className="space-y-1 text-sm text-neon-amber">
                {deal.riskFlags.map((flag) => (
                  <li key={flag}>{RISK_FLAG_LABELS[flag]}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </aside>
    </>
  );
}
