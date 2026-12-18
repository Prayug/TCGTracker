import { useEffect, useRef } from 'react';

const AUTO_PAGES = 3;

/**
 * Hybrid pagination: the first three pages load as you scroll, then an
 * explicit button takes over so the footer stays reachable and the scroll
 * position stays predictable.
 */
export function useIncrementalReveal({
  loaded,
  pageSize,
  hasMore,
  busy,
  loadMore,
}: {
  /** Cards on screen. */
  loaded: number;
  pageSize: number;
  hasMore: boolean;
  /** A page is already on its way. */
  busy: boolean;
  loadMore: () => void;
}) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const autoMode = hasMore && loaded < pageSize * AUTO_PAGES;
  const latest = useRef({ busy, loadMore });
  latest.current = { busy, loadMore };

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !autoMode || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !latest.current.busy) latest.current.loadMore();
      },
      { rootMargin: '600px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
    // Re-observe after each page so a sentinel still in view asks for the next one.
  }, [autoMode, loaded]);

  return { autoMode, sentinelRef };
}
