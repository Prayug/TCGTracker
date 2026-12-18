/* @refresh reset */
import { EmptyState } from '../../../components/exchange/States';
import type { EmptyAction, EmptyView } from '../feedView';
import type { Deal, DealFeedTab } from '../types';
import { DealCard } from './DealCard';

const ACTION_LABELS: Record<EmptyAction, string> = {
  show_smaller_discounts: 'Show smaller discounts',
  reset_filters: 'Reset filters',
  refresh: 'Refresh',
  open_review: 'Open Review',
};

export function DealFeed({
  deals,
  emptyView,
  tab,
  savedIds,
  onOpen,
  onSave,
  onDismiss,
  onOpenCard,
  onEmptyAction,
}: {
  deals: Deal[];
  /** What to say when there is nothing to list. Null while the first answer is loading. */
  emptyView: EmptyView | null;
  tab: DealFeedTab;
  savedIds: Set<string>;
  onOpen: (deal: Deal) => void;
  onSave: (deal: Deal) => void;
  onDismiss: (deal: Deal) => void;
  onOpenCard: (deal: Deal) => void;
  onEmptyAction: (action: EmptyAction) => void;
}) {
  if (deals.length === 0) {
    // Before the first answer the status line above already says what is happening.
    if (!emptyView || emptyView.kind === 'no_data') return null;
    const action = emptyView.action;
    return (
      <div data-empty-kind={emptyView.kind}>
        <EmptyState
          title={emptyView.title}
          action={
            action ? (
              <button
                type="button"
                onClick={() => onEmptyAction(action)}
                className="btn-secondary h-11 sm:h-9"
              >
                {ACTION_LABELS[action]}
              </button>
            ) : undefined
          }
        >
          {emptyView.message || null}
        </EmptyState>
      </div>
    );
  }

  const review = tab === 'review';
  // The best deal opens the page large; the review queue stays a plain list to work through.
  const [lead, ...rest] = review ? [null, ...deals] : deals;
  const card = (deal: Deal, isLead = false) => (
    <DealCard
      key={deal.listingId}
      deal={deal}
      lead={isLead}
      review={review}
      saved={savedIds.has(deal.listingId) || Boolean(deal.saved)}
      onOpen={() => onOpen(deal)}
      onSave={() => onSave(deal)}
      onDismiss={() => onDismiss(deal)}
      onOpenCard={() => onOpenCard(deal)}
    />
  );

  return (
    <div>
      {lead ? card(lead, true) : null}
      {rest.length ? (
        <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
          {rest.map((deal) => card(deal as Deal))}
        </div>
      ) : null}
    </div>
  );
}
