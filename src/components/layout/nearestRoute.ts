import { NAV_AREAS } from '../../app/navigation';

/**
 * Routes a collector can open directly from a link. ":param" stands for one
 * path segment. Development-only and token routes are left out on purpose:
 * the recovery page never suggests them.
 */
export const KNOWN_ROUTES: readonly string[] = [
  '/',
  '/browse',
  '/card/:id',
  '/sets',
  '/sets/:setId',
  '/deals',
  '/vault',
  '/binders',
  '/wishlist',
  '/prices',
  '/market-insights',
  '/investments',
  '/money-flow',
  '/trade',
  '/packs',
  '/open',
  '/scanner',
  '/grading',
  '/show',
  '/show/offer/:token',
  '/journal',
  '/replay/:id',
  '/trade/:shareToken',
  '/capture/:sessionId',
  '/settings',
  '/verify-email',
];

function segmentsOf(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function matchesRoute(route: string, segments: string[]): boolean {
  const parts = segmentsOf(route);
  if (parts.length !== segments.length) return false;
  return parts.every((part, i) => part.startsWith(':') || part === segments[i].toLowerCase());
}

function knownPath(segments: string[]): string | null {
  // Drop trailing segments until a route matches: /sets/swsh7/oops -> /sets/swsh7.
  for (let k = segments.length; k >= 1; k -= 1) {
    const head = segments.slice(0, k);
    if (KNOWN_ROUTES.some((route) => matchesRoute(route, head))) return `/${head.join('/')}`;
  }
  return null;
}

/** True when a path (query and hash ignored) is a page the app has. */
export function isKnownPath(path: string): boolean {
  const segments = segmentsOf(path.split(/[?#]/)[0]);
  if (segments.length === 0) return true;
  return knownPath(segments) === `/${segments.join('/')}`;
}

/** Edit distance where swapping two neighbouring letters counts once (vualt -> vault). */
export function typoDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/**
 * The top-level word a mistyped or renamed first segment most likely meant, or
 * '' for Home.
 */
function correctedTop(word: string): string | null {
  // Area names people type from the rail: /collection -> /vault, /discover -> /browse.
  const area = NAV_AREAS.find((a) => a.id === word || a.label.toLowerCase() === word);
  if (area) return segmentsOf(area.to)[0] ?? '';

  const tops = Array.from(
    new Set(KNOWN_ROUTES.map((route) => segmentsOf(route)[0]).filter(Boolean))
  );
  let best: { top: string; distance: number } | null = null;
  for (const top of tops) {
    const distance = typoDistance(word, top);
    const allowed = top.length <= 4 ? 1 : 2;
    if (distance <= allowed && (!best || distance < best.distance)) best = { top, distance };
  }
  return best?.top ?? null;
}

/**
 * The closest page that exists for a path that does not: a parent route, the
 * same path with a mistyped first word corrected, or null when nothing is
 * close enough to suggest honestly.
 */
export function nearestRoute(pathname: string): string | null {
  const segments = segmentsOf(pathname);
  if (segments.length === 0) return null;
  const parent = knownPath(segments.slice(0, -1));
  const top = correctedTop(segments[0].toLowerCase());
  if (top === '') return '/';
  if (top && top !== segments[0].toLowerCase()) {
    return knownPath([top, ...segments.slice(1)]) ?? `/${top}`;
  }
  return parent;
}

/**
 * Words from the end of a bad path that are worth searching the catalog for:
 * /charizard-ex -> "charizard ex". Empty when the path holds nothing readable.
 */
export function searchWordsFrom(pathname: string): string {
  const segments = segmentsOf(pathname);
  const last = segments[segments.length - 1] ?? '';
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    /* a malformed escape: use the raw text */
  }
  const words = decoded
    .replace(/[-_+.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!/\p{L}/u.test(words)) return '';
  if (KNOWN_ROUTES.some((route) => segmentsOf(route)[0] === words.toLowerCase())) return '';
  return words.slice(0, 60);
}
