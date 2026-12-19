import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import type { AlertInboxItem, PriceAlert } from '../../services/alertService';
import { cardPath } from '../../components/exchange/paths';
import { fireTime, readingOn, readingValue, statusLine } from './alertText';
import type { AlertInboxState } from './useAlertInbox';

function InboxRow({
  item,
  onOpen,
}: {
  item: AlertInboxItem;
  onOpen: (item: AlertInboxItem) => void;
}) {
  const { payload } = item;
  const unread = item.readAt == null;
  return (
    <li className="border-b border-border-subtle last:border-0">
      <Link
        to={cardPath(item.cardId)}
        onClick={() => onOpen(item)}
        className={cn(
          'block min-h-11 border-l-2 px-4 py-2.5 hover:bg-surface-hover focus-visible:bg-surface-hover',
          unread ? 'border-accent' : 'border-transparent'
        )}
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-serif text-[15px] text-ink-primary">
            {item.cardName}
          </span>
          <span className="shrink-0 font-mono text-[13px] tabular-nums text-ink-primary">
            {readingValue(payload.observation)}
          </span>
        </span>
        <span className="mt-0.5 block text-meta text-ink-secondary">
          {unread ? <span className="text-accent">New · </span> : null}
          {payload.rule.description}
          {payload.previous ? `; was ${readingOn(payload.previous)}` : null}
        </span>
        <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-muted">
          {payload.observation.basis} · fired {fireTime(payload.firedAt)}
        </span>
        {item.earlierUnread > 0 ? (
          <span className="mt-0.5 block text-[11.5px] text-ink-muted">
            {item.earlierUnread === 1
              ? 'It also fired once earlier while you were away.'
              : `It also fired ${item.earlierUnread} times earlier while you were away.`}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

function WatchingRow({ alert, onOpen }: { alert: PriceAlert; onOpen: () => void }) {
  const previous = alert.status?.previous ?? null;
  return (
    <li className="border-b border-border-subtle last:border-0">
      <Link
        to={cardPath(alert.card_id)}
        onClick={onOpen}
        className="block min-h-11 px-4 py-2.5 hover:bg-surface-hover focus-visible:bg-surface-hover"
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-serif text-[14px] text-ink-primary">
            {alert.card_name}
          </span>
          {previous ? (
            <span className="shrink-0 font-mono text-[12.5px] tabular-nums text-ink-secondary">
              {readingValue(previous)}
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block text-meta text-ink-secondary">
          {alert.description ?? 'Price alert'}
        </span>
        <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-muted">
          {previous ? `Last eligible price ${readingOn(previous)}, ${previous.basis}. ` : null}
          {statusLine(alert.status)}
        </span>
      </Link>
    </li>
  );
}

/** The fired alerts (newest first) and the alerts still watching. */
export function AlertInboxList({
  state,
  onNavigate,
}: {
  state: AlertInboxState;
  onNavigate: () => void;
}) {
  const { inbox, watching, status } = state;
  if (status === 'loading' && !inbox) {
    return (
      <p className="px-4 py-4 text-[13px] text-ink-muted" role="status">
        Loading your alerts…
      </p>
    );
  }
  if (status === 'error' && !inbox) {
    return (
      <div className="px-4 py-4" role="alert">
        <p className="text-[13px] text-ink-primary">Your alerts didn’t load.</p>
        <button
          type="button"
          className="btn-secondary mt-2 h-11 px-3 text-[12.5px] sm:h-8"
          onClick={() => void state.refresh()}
        >
          Try again
        </button>
      </div>
    );
  }
  const items = inbox?.items ?? [];
  const fired = new Set(items.map((item) => item.alertId));
  const quiet = watching.filter((alert) => !fired.has(alert.id));
  if (items.length === 0 && quiet.length === 0) return null;
  return (
    <>
      {items.length > 0 ? (
        <ul aria-label="Fired alerts">
          {items.slice(0, 20).map((item) => (
            <InboxRow
              key={item.eventId}
              item={item}
              onOpen={(opened) => {
                if (opened.readAt == null) void state.markRead({ eventId: opened.eventId });
                onNavigate();
              }}
            />
          ))}
        </ul>
      ) : null}
      {quiet.length > 0 ? (
        <section aria-label="Watching">
          <p className="border-y border-border-subtle bg-surface-inset px-4 py-1.5 text-meta text-ink-secondary">
            Watching {quiet.length === 1 ? '1 alert' : `${quiet.length} alerts`}
          </p>
          <ul>
            {quiet.slice(0, 8).map((alert) => (
              <WatchingRow key={alert.id} alert={alert} onOpen={onNavigate} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
