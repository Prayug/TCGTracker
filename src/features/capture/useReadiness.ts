import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchReadiness, ReadinessResult } from '../../services/cardScannerApi';

const RECHECK_WHILE_DOWN_MS = 20_000;

/** A result is "settled" when nothing the pages care about is missing. */
function fullyReady(result: ReadinessResult | null): boolean {
  return (
    result?.api === 'ok' &&
    result.report.capabilities.grade.ready &&
    result.report.vision.ready &&
    result.report.phoneCapture.ready
  );
}

/**
 * The one readiness check both pages share. While something is down it checks
 * again every 20 seconds (only while the tab is visible), so a page left open
 * picks up the service coming back without a reload.
 */
export function useReadiness(load: () => Promise<ReadinessResult> = fetchReadiness): {
  result: ReadinessResult | null;
  checking: boolean;
  refresh: () => void;
} {
  const [result, setResult] = useState<ReadinessResult | null>(null);
  const [checking, setChecking] = useState(true);
  const latest = useRef(0);

  const refresh = useCallback(() => {
    const ticket = (latest.current += 1);
    setChecking(true);
    void load().then((next) => {
      if (ticket !== latest.current) return;
      setResult(next);
      setChecking(false);
    });
  }, [load]);

  useEffect(() => {
    refresh();
    return () => {
      latest.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (!result || fullyReady(result)) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, RECHECK_WHILE_DOWN_MS);
    return () => window.clearInterval(timer);
  }, [result, refresh]);

  return { result, checking, refresh };
}
