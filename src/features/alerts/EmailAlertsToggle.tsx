import { useEffect, useId, useState } from 'react';
import {
  alertErrorMessage,
  alertServiceFrontend,
  type AlertPreferences,
} from '../../services/alertService';

/**
 * Email is opt-in: alerts always land in the bell, and email is sent only
 * after the collector turns it on here. The control is not offered when the
 * server has no mail service.
 */
export function EmailAlertsToggle() {
  const id = useId();
  const [prefs, setPrefs] = useState<AlertPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    alertServiceFrontend
      .getPreferences()
      .then((next) => {
        if (live) setPrefs(next);
      })
      .catch(() => {
        if (live) setPrefs(null);
      });
    return () => {
      live = false;
    };
  }, []);

  if (!prefs || (!prefs.emailAvailable && !prefs.emailEnabled)) return null;

  const change = async (on: boolean) => {
    setSaving(true);
    setError(null);
    try {
      setPrefs(await alertServiceFrontend.setPreferences({ emailEnabled: on }));
    } catch (caught) {
      setError(alertErrorMessage(caught) ?? 'That didn’t save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border-t border-border-subtle px-4 py-2">
      <label
        htmlFor={id}
        className="flex min-h-11 cursor-pointer items-center gap-3 text-[13px] text-ink-primary"
      >
        <input
          id={id}
          type="checkbox"
          className="h-4 w-4 accent-accent"
          aria-describedby={`${id}-hint`}
          checked={prefs.emailEnabled}
          disabled={saving}
          onChange={(event) => void change(event.target.checked)}
        />
        Email me when an alert fires
      </label>
      <p id={`${id}-hint`} className="-mt-2 pb-1 pl-7 text-meta text-ink-muted">
        Alerts always land here; email is extra.
      </p>
      {error ? (
        <p role="alert" className="pb-1 text-meta text-loss">
          {error}
        </p>
      ) : null}
    </div>
  );
}
