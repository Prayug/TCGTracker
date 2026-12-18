/**
 * What we remember when a signed-in session ends underneath the collector (an
 * expired or revoked cookie): who it was and where they were. Kept in
 * sessionStorage so a reload of the same tab can still offer to pick up where
 * they left off; never holds a password or token.
 */
export interface ExpiredSession {
  userId: number;
  email: string;
  username: string;
  /** Path, query and hash of the page they were on. */
  returnTo: string;
}

const KEY = 'tcg.session.expired';

/**
 * A path inside this app. Browsers read "//host" and "/\host" as another site,
 * so those are never returned to.
 */
export function isSafeReturnPath(path: unknown): path is string {
  return typeof path === 'string' && /^\/(?![/\\])/.test(path);
}

function isExpiredSession(value: unknown): value is ExpiredSession {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.userId === 'number' &&
    typeof v.email === 'string' &&
    typeof v.username === 'string' &&
    isSafeReturnPath(v.returnTo)
  );
}

export function readExpiredSession(): ExpiredSession | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isExpiredSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function rememberExpiredSession(session: ExpiredSession): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    /* private mode: recovery still works for this page view */
  }
}

export function forgetExpiredSession(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** The current location as a router path. Only same-origin paths are ever returned to. */
export function currentPath(): string {
  if (typeof window === 'undefined') return '/';
  const { pathname, search, hash } = window.location;
  const path = `${pathname}${search}${hash}`;
  return isSafeReturnPath(path) ? path : '/';
}
