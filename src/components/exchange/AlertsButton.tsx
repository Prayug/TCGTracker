import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell } from 'lucide-react';
import { unifiedAlertService, type AlertDigestEntry } from '../../services/unifiedAlertService';
import { cardWishlistService, type WishlistItem } from '../../services/cardWishlistService';
import { useGame } from '../../contexts/GameContext';
import { useAuth } from '../../hooks/useAuth';
import { formatCurrency } from '../../utils/cardDisplay';
import { AlertInboxList } from '../../features/alerts/AlertInbox';
import { useAlertInbox } from '../../features/alerts/useAlertInbox';
import { EmailAlertsToggle } from '../../features/alerts/EmailAlertsToggle';
import { cn } from '@/lib/utils';

/**
 * The bell. Signed in, it opens the account's alert inbox: each crossing with
 * its price basis, the previous eligible observation and when it fired, plus
 * the alerts still watching. Wishlist cards at or under their target are
 * shown for everyone; they are local state.
 */
export function AlertsButton() {
  const { game } = useGame();
  const { isAuthenticated } = useAuth();
  const [open, setOpen] = useState(false);
  const [digest, setDigest] = useState<AlertDigestEntry[]>([]);
  const [atTarget, setAtTarget] = useState<WishlistItem[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const server = useAlertInbox(isAuthenticated);
  const { refresh: refreshServer } = server;

  const refreshLocal = useCallback(() => {
    setDigest(isAuthenticated ? [] : unifiedAlertService.getDigest().slice(0, 8));
    setAtTarget(cardWishlistService.getAtTarget(game).slice(0, 6));
  }, [game, isAuthenticated]);

  useEffect(() => {
    refreshLocal();
    window.addEventListener('tcg:alert-digest-updated', refreshLocal);
    window.addEventListener('tcg:wishlist-updated', refreshLocal);
    return () => {
      window.removeEventListener('tcg:alert-digest-updated', refreshLocal);
      window.removeEventListener('tcg:wishlist-updated', refreshLocal);
    };
  }, [refreshLocal]);

  useEffect(() => {
    if (!open) return;
    void refreshServer();
    // Keyboard users land in the panel; Tab then stays inside it until Escape.
    panelRef.current?.focus();
  }, [open, refreshServer]);

  const trapTab = useCallback((event: KeyboardEvent) => {
    if (!panelRef.current) return;
    const focusable = Array.from(
      panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled])'
      )
    );
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panelRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
      else if (e.key === 'Tab') trapTab(e);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close, trapTab]);

  const serverUnread = server.inbox?.unreadCount ?? 0;
  const unread = serverUnread + digest.filter((d) => !d.read).length + atTarget.length;
  const hasServerItems =
    (server.inbox?.items.length ?? 0) > 0 ||
    server.watching.length > 0 ||
    server.status !== 'ready';
  const nothing =
    digest.length === 0 && atTarget.length === 0 && !(isAuthenticated && hasServerItems);

  return (
    <div className="relative" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className="btn-icon relative"
        aria-label={unread > 0 ? `Alerts, ${unread} need attention` : 'Alerts'}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <Bell className="h-[18px] w-[18px]" strokeWidth={1.6} />
        {unread > 0 ? (
          <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-loss px-1 font-mono text-[10px] font-semibold leading-none text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Alerts"
          tabIndex={-1}
          className="fixed inset-x-3 top-[calc(3.5rem+env(safe-area-inset-top))] z-50 overflow-hidden rounded-lg border border-border-default bg-surface-overlay shadow-popover sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[24rem]"
        >
          <div className="flex min-h-11 items-center justify-between border-b border-border-subtle px-4">
            <p className="text-[13px] font-semibold">Alerts</p>
            {serverUnread > 0 ? (
              <button
                type="button"
                className="h-11 px-1 text-[12.5px] text-accent hover:underline"
                onClick={() => void server.markRead({ all: true })}
              >
                Mark all read
              </button>
            ) : digest.some((d) => !d.read) ? (
              <button
                type="button"
                className="h-11 px-1 text-[12.5px] text-accent hover:underline"
                onClick={() => {
                  unifiedAlertService.markDigestRead();
                  refreshLocal();
                }}
              >
                Mark read
              </button>
            ) : null}
          </div>

          {nothing ? (
            <div className="px-4 py-5 text-[13px] text-ink-secondary">
              {isAuthenticated ? (
                <>
                  <p className="text-ink-primary">No alerts have fired.</p>
                  <p className="mt-1 text-meta text-ink-muted">
                    Set one from any card. It fires once when a fresh market price crosses your
                    line, and again only after the price moves back and crosses again.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-ink-primary">Nothing needs your attention.</p>
                  <p className="mt-1 text-meta text-ink-muted">
                    Wishlist cards at or under their target show up here.{' '}
                    <Link
                      to="/settings"
                      className="text-accent hover:underline"
                      onClick={() => close(false)}
                    >
                      Sign in
                    </Link>{' '}
                    to get price alerts checked after every price update.
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="max-h-[min(70vh,34rem)] overflow-y-auto overscroll-contain">
              {isAuthenticated ? (
                <AlertInboxList state={server} onNavigate={() => close(false)} />
              ) : null}
              {atTarget.length > 0 ? (
                <ul
                  aria-label="Wishlist at target"
                  className="border-t border-border-subtle first:border-t-0"
                >
                  {atTarget.map((item) => (
                    <li key={item.id} className="border-b border-border-subtle last:border-0">
                      <Link
                        to={`/card/${encodeURIComponent(item.card.id)}`}
                        onClick={() => close(false)}
                        className="flex min-h-11 items-baseline justify-between gap-3 px-4 py-2.5 hover:bg-surface-hover"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-serif text-[14px]">
                            {item.card.name}
                          </span>
                          <span className="text-meta text-gain">Wishlist · at or under target</span>
                        </span>
                        <span className="shrink-0 text-right font-mono text-[12.5px] tabular-nums">
                          target {formatCurrency(item.targetPrice ?? 0)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
              {digest.length > 0 ? (
                <ul aria-label="Alerts on this device">
                  {digest.map((entry) => (
                    <li key={entry.id} className="border-b border-border-subtle last:border-0">
                      <Link
                        to={`/card/${encodeURIComponent(entry.cardId)}`}
                        onClick={() => {
                          unifiedAlertService.markDigestRead(entry.id);
                          close(false);
                        }}
                        className={cn(
                          'flex min-h-11 items-baseline justify-between gap-3 px-4 py-2.5 hover:bg-surface-hover',
                          entry.read && 'opacity-70'
                        )}
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-serif text-[14px]">
                            {entry.cardName}
                          </span>
                          <span className="text-meta text-ink-muted">
                            {entry.condition === 'above' ? 'Rose above' : 'Fell below'}{' '}
                            {formatCurrency(entry.targetPrice)} ·{' '}
                            {new Date(entry.triggeredAt).toLocaleDateString()}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[12.5px] tabular-nums">
                          {formatCurrency(entry.currentPrice)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
          {isAuthenticated ? <EmailAlertsToggle /> : null}
        </div>
      ) : null}
    </div>
  );
}
