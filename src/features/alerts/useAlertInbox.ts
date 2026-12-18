import { useCallback, useEffect, useRef, useState } from 'react';
import {
  alertServiceFrontend,
  type AlertInbox,
  type PriceAlert,
} from '../../services/alertService';
import { unifiedAlertService } from '../../services/unifiedAlertService';
import { ALERTS_CHANGED_EVENT } from './createCardAlert';

export interface AlertInboxState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  inbox: AlertInbox | null;
  /** Active alerts, for the "Watching" list. */
  watching: PriceAlert[];
  refresh: () => Promise<void>;
  markRead: (target: { eventId: number } | { all: true }) => Promise<void>;
}

/** The signed-in account's inbox and active alerts. Does nothing for guests. */
export function useAlertInbox(enabled: boolean): AlertInboxState {
  const [status, setStatus] = useState<AlertInboxState['status']>('idle');
  const [inbox, setInbox] = useState<AlertInbox | null>(null);
  const [watching, setWatching] = useState<PriceAlert[]>([]);
  /**
   * Bumped on unmount, sign-out and every new request. A response is applied
   * only if no newer request (or a sign-out, or another account) came after
   * it, so a slow answer can never repaint the bell with an older inbox.
   */
  const generation = useRef(0);

  useEffect(
    () => () => {
      generation.current += 1;
    },
    []
  );

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const ticket = ++generation.current;
    setStatus((current) => (current === 'ready' ? current : 'loading'));
    try {
      const [nextInbox, alerts] = await Promise.all([
        alertServiceFrontend.getInbox(),
        alertServiceFrontend.getAlerts(),
      ]);
      if (ticket !== generation.current) return;
      setInbox(nextInbox);
      setWatching(alerts.filter((alert) => alert.is_active));
      setStatus('ready');
      unifiedAlertService.setServerUnreadCount(nextInbox.unreadCount);
    } catch {
      if (ticket === generation.current) setStatus('error');
    }
  }, [enabled]);

  const markRead = useCallback(async (target: { eventId: number } | { all: true }) => {
    const ticket = ++generation.current;
    try {
      const nextInbox = await alertServiceFrontend.markRead(target);
      if (ticket !== generation.current) return;
      setInbox(nextInbox);
      unifiedAlertService.setServerUnreadCount(nextInbox.unreadCount);
    } catch {
      // The line stays unread; the next refresh shows the server's state.
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      generation.current += 1;
      setInbox(null);
      setWatching([]);
      setStatus('idle');
      unifiedAlertService.setServerUnreadCount(null);
      return;
    }
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const onChanged = () => void refresh();
    document.addEventListener('visibilitychange', onVisible);
    // Sent when an alert is created from a card (CardAlertControl).
    window.addEventListener(ALERTS_CHANGED_EVENT, onChanged);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(ALERTS_CHANGED_EVENT, onChanged);
    };
  }, [enabled, refresh]);

  return { status, inbox, watching, refresh, markRead };
}
