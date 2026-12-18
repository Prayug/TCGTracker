/* @refresh reset */
import { Percent } from 'lucide-react';
import { PageEmptyState } from '../../../components/common/PageEmptyState';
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
        <PageEmptyState
          icon={Percent}
          title={emptyView.title}
          message={emptyView.message}
          action={
            action ? (
              <button type="button" onClick={() => onEmptyAction(action)} className="btn-secondary">
                {ACTION_LABELS[action]}
              </button>
            ) : undefined
          }
        />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
      {deals.map((deal) => (
        <DealCard
          key={deal.listingId}
          deal={deal}
          review={tab === 'review'}
          saved={savedIds.has(deal.listingId) || Boolean(deal.saved)}
          onOpen={() => onOpen(deal)}
          onSave={() => onSave(deal)}
          onDismiss={() => onDismiss(deal)}
          onOpenCard={() => onOpenCard(deal)}
        />
      ))}
    </div>
  );
}
