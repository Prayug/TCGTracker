import { cn } from '@/lib/utils';
import { formatAge } from '../feedView';
import type { FeedView } from '../feedView';
import type { DealsMeta } from '../types';

const AGE_IN_DETAIL = new Set<FeedView['state']>([
  'offline',
  'reconnecting',
  'server_error',
  'connecting',
]);

const REFRESH_DECLINED: Record<NonNullable<NonNullable<DealsMeta['refresh']>['reason']>, string> = {
  already_running: 'A scan is already running, so your refresh joined it.',
  cooldown: 'eBay has asked us to wait, so no new scan was started.',
  too_soon: 'A scan finished moments ago, so no new one was started.',
};

/**
 * The one line that says what the feed is doing: scanning, waiting on eBay,
 * offline, showing an older scan. Deals stay on screen underneath in every case.
 */
export function DealFeedStatus({
  view,
  refresh,
  pausedHidden,
  now,
}: {
  view: FeedView;
  refresh: DealsMeta['refresh'];
  pausedHidden: boolean;
  now: number;
}) {
  const declined =
    refresh?.requested && !refresh.accepted && refresh.reason
      ? REFRESH_DECLINED[refresh.reason]
      : null;
  return (
    <section
      aria-label="Deal feed status"
      role="status"
      data-feed-state={view.state}
      className={cn(
        'border-l-2 pl-3 text-[13px]',
        view.tone === 'warn' ? 'border-warn' : 'border-rule'
      )}
    >
      <p className="font-medium text-ink-primary">{view.title}</p>
      {view.detail ? <p className="text-ink-secondary">{view.detail}</p> : null}
      {view.showingAsOf != null ? (
        <p className="text-ink-muted">
          {/* These states already give the age in their detail line. */}
          {AGE_IN_DETAIL.has(view.state)
            ? ''
            : `These deals are from ${formatAge(now - view.showingAsOf)}. `}
          Check a listing on eBay before relying on its price.
        </p>
      ) : null}
      {declined ? <p className="text-ink-muted">{declined}</p> : null}
      {pausedHidden ? (
        <p className="text-ink-muted">Updates paused while this tab was in the background.</p>
      ) : null}
    </section>
  );
}
