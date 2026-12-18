import { ExternalLink } from 'lucide-react';
import { EmptyState } from '../../../components/exchange/States';
import { formatCents } from '../moneyView';
import { savedRowMoney } from '../savedMoney';
import { safeHttpUrl } from '../safeHttpUrl';
import type { Deal, SavedEbayDeal } from '../types';
import { DealPair } from './DealCard';

const STATUS_LABELS: Record<SavedEbayDeal['status'], string> = {
  active: 'Listed',
  ended: 'Ended',
  sold: 'Sold',
  dismissed: 'Dismissed',
};

/** "PSA 10" or "Raw", from what the row recorded when it was saved. */
function basisLabel(basis: SavedEbayDeal['basis']): string | null {
  if (!basis) return null;
  if (basis.condition === 'raw') return 'Raw';
  const grade = [basis.grader?.toUpperCase(), basis.grade].filter(Boolean).join(' ');
  return grade || 'Graded';
}

/**
 * Listings the reader saved, each with what it asked when saved and the
 * market then and now. Unknown stays unknown: a failed load is never "nothing saved".
 */
export function SavedDeals({
  saved,
  loading,
  failed,
  signedIn,
  known,
  onSignIn,
  onRetry,
  onRemove,
}: {
  saved: SavedEbayDeal[];
  loading: boolean;
  failed: boolean;
  signedIn: boolean;
  /** Listings the current feed carries, by listing id, to show names and art. */
  known: Map<string, Deal>;
  onSignIn: () => void;
  onRetry: () => void;
  onRemove: (listingId: string) => void;
}) {
  if (!signedIn) {
    return (
      <EmptyState
        title="Sign in to keep deals"
        action={
          <button type="button" onClick={onSignIn} className="btn-secondary h-11 sm:h-9">
            Sign in
          </button>
        }
      >
        A saved listing keeps the market price it was compared with, so you can see later whether
        the price moved.
      </EmptyState>
    );
  }
  if (failed && saved.length === 0) {
    return (
      <EmptyState
        title="Saved deals did not load"
        action={
          <button type="button" onClick={onRetry} className="btn-secondary h-11 sm:h-9">
            Try again
          </button>
        }
      >
        Your saved listings are still stored; this page could not read them just now.
      </EmptyState>
    );
  }
  const refreshFailed = failed ? (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-3 border-l-2 border-warn pl-3 text-[13px] text-ink-primary"
    >
      Saved deals could not be refreshed; this is the list from earlier.
      <button type="button" onClick={onRetry} className="btn-ghost h-11 sm:h-9">
        Try again
      </button>
    </p>
  ) : null;
  if (loading && saved.length === 0) {
    return <p className="py-6 text-[13px] text-ink-muted">Loading saved deals…</p>;
  }
  if (saved.length === 0) {
    return (
      <EmptyState title="No saved deals">
        Save a listing from the feed to keep the market price it was compared with.
      </EmptyState>
    );
  }

  return (
    <>
      {refreshFailed}
      <ul aria-label="Saved deals" className="divide-y divide-rule border-b border-rule">
        {saved.map((row) => {
          const deal = known.get(row.ebayListingId);
          const money = savedRowMoney(row);
          const listingHref = safeHttpUrl(row.listingUrl);
          // An older server sends no basis at all; a row saved before it was recorded sends null.
          const notCompared = row.basis === null;
          const slab = row.basis?.condition === 'graded';
          return (
            <li
              key={row.id}
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 py-4"
              data-saved-listing={row.ebayListingId}
            >
              {deal ? (
                <DealPair deal={deal} />
              ) : (
                <span className="grid aspect-[5/7] w-[4.25rem] place-items-center rounded-sm border border-dashed border-border-strong px-1 text-center text-[11px] text-ink-muted sm:w-[5.25rem]">
                  Not in the current scan
                </span>
              )}
              <div className="min-w-0">
                <h3 className="font-display text-[17px] leading-tight text-ink-primary">
                  {deal?.cardName ?? row.basis?.cardName ?? `Card ${row.cardId}`}
                </h3>
                <p className="text-[12.5px] text-ink-muted">
                  {[
                    deal?.setName,
                    deal?.gradeLabel ?? basisLabel(row.basis),
                    STATUS_LABELS[row.status],
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  {' · saved '}
                  {new Date(row.createdAt).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                  })}
                </p>
                <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-[13px] min-[420px]:grid-cols-3">
                  <div>
                    <dt className="text-meta text-ink-muted">
                      {row.basis?.shippingKnown === false
                        ? 'Asked when saved, shipping estimated'
                        : 'Asked when saved, with shipping'}
                    </dt>
                    <dd className="font-mono tabular-nums">{formatCents(money.askedCents)}</dd>
                  </div>
                  <div>
                    <dt className="text-meta text-ink-muted">Market when saved</dt>
                    <dd className="font-mono tabular-nums text-ink-secondary">
                      {formatCents(money.thenCents)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-meta text-ink-muted">
                      {slab ? 'Market now, same grade' : 'Market now'}
                    </dt>
                    <dd className="font-mono tabular-nums">
                      {notCompared ? (
                        <span className="font-sans text-ink-muted">
                          Not compared: this save did not record the copy's grade
                        </span>
                      ) : money.nowCents == null ? (
                        <span className="font-sans text-ink-muted">
                          {slab ? 'No current price for this grade' : 'No current price'}
                        </span>
                      ) : (
                        formatCents(money.nowCents)
                      )}
                    </dd>
                    {money.moveCents != null && money.moveCents !== 0 ? (
                      <dd
                        className={
                          money.moveCents > 0 ? 'text-[12px] text-gain' : 'text-[12px] text-loss'
                        }
                      >
                        {money.moveCents > 0 ? '▲ +' : '▼ '}
                        {formatCents(money.moveCents)} since saved
                      </dd>
                    ) : null}
                  </div>
                </dl>
                {money.underNowCents != null ? (
                  <p className="mt-1 text-[12.5px] text-ink-secondary">
                    {money.underNowCents > 0
                      ? `${formatCents(money.underNowCents)} under today's market at the saved price.`
                      : money.underNowCents === 0
                        ? "At today's market at the saved price."
                        : `${formatCents(-money.underNowCents)} over today's market at the saved price.`}
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  {listingHref ? (
                    <a
                      href={listingHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-secondary h-11 sm:h-9"
                    >
                      <ExternalLink className="h-4 w-4" aria-hidden />
                      View on eBay
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onRemove(row.ebayListingId)}
                    className="btn-ghost h-11 sm:h-9"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
