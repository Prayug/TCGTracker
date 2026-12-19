import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { rememberSection } from '../../app/navigation';

const KEY = 'tcg.scroll';
/** Positions kept per tab; the oldest entries go first. */
const MAX_ENTRIES = 100;

function readPositions(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

function writePosition(key: string, y: number): void {
  const positions = readPositions();
  delete positions[key];
  positions[key] = Math.max(0, Math.round(y));
  const keys = Object.keys(positions);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete positions[old];
  try {
    sessionStorage.setItem(KEY, JSON.stringify(positions));
  } catch {
    /* storage unavailable */
  }
}

/**
 * Scroll restoration for BrowserRouter: going Back restores where you were
 * (catalog → card → back lands on the same row); a new navigation starts at
 * the top. Query-only changes (filters, ?card=) keep the current position.
 * Also records the last section per area so the rail can return to it.
 *
 * The position is tracked while the reader scrolls and saved in a layout
 * effect cleanup, which runs inside the commit: by the time a passive effect
 * would run, the next page has already scrolled to the top and the page being
 * left would be remembered at 0.
 */
export function ScrollMemory() {
  const location = useLocation();
  const navType = useNavigationType();
  const prevPath = useRef(location.pathname);
  const lastY = useRef(0);

  useEffect(() => {
    rememberSection(location.pathname, location.search);
  }, [location.pathname, location.search]);

  useLayoutEffect(() => {
    const key = location.key;
    const pathChanged = prevPath.current !== location.pathname;
    prevPath.current = location.pathname;

    let frame = 0;
    let restoringTo: number | null = null;
    const saved = navType === 'POP' ? readPositions()[key] : undefined;
    if (saved != null) {
      // Content may still be loading; retry briefly until the page is tall enough.
      restoringTo = saved;
      let tries = 0;
      const attempt = () => {
        window.scrollTo(0, saved);
        if (Math.abs(window.scrollY - saved) > 4 && tries++ < 20) {
          frame = requestAnimationFrame(attempt);
        } else {
          restoringTo = null;
        }
      };
      attempt();
    } else if (pathChanged && navType !== 'POP') {
      window.scrollTo(0, 0);
    }
    lastY.current = window.scrollY;

    const track = () => {
      lastY.current = window.scrollY;
    };
    // A restore still under way keeps its target: leaving mid-restore must
    // not overwrite where the reader was with where the page had got to.
    const save = () => writePosition(key, restoringTo ?? lastY.current);
    window.addEventListener('scroll', track, { passive: true });
    window.addEventListener('pagehide', save);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', track);
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [location.key, location.pathname, navType]);

  return null;
}
