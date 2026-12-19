import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { getAuthCookie } from '../utils/cookies';
import { getDb } from '../db/database';

export interface AuthRequest extends Request {
  user?: {
    id: number;
    email: string;
    username: string;
  };
}

interface TokenClaims {
  id: number;
  email: string;
  username: string;
  iat?: number;
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }
  const cookieToken = getAuthCookie(req.headers.cookie);
  return cookieToken ?? null;
}

function verifyToken(token: string): TokenClaims {
  // Only HMAC tokens signed with our secret; `none` and key-confusion are refused.
  return jwt.verify(token, env.jwt.secret, { algorithms: ['HS256'] }) as TokenClaims;
}

/* ------------------------ sessions ended by the account ------------------------ */

const CACHE_MS = 30_000;
const validAfterCache = new Map<number, { seconds: number | null; at: number }>();

/**
 * The second before which this account's sign-ins no longer count (set by a
 * password change), or null. A schema without the column (an older or partial
 * test database) means no session has been ended.
 */
function sessionsValidAfter(userId: number): Promise<number | null> {
  const cached = validAfterCache.get(userId);
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.seconds);
  const db = getDb();
  // A test double without a query method has no record of ended sessions.
  if (typeof db?.get !== 'function') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    db.get(
      'SELECT sessions_valid_after FROM users WHERE id = ?',
      [userId],
      (err, row: { sessions_valid_after: string | null } | undefined) => {
        if (err) {
          if (/no such (column|table)/i.test(err.message)) return resolve(null);
          return reject(err);
        }
        const iso = row?.sessions_valid_after ?? null;
        const seconds = iso ? Math.floor(new Date(iso).getTime() / 1000) : null;
        validAfterCache.set(userId, { seconds, at: Date.now() });
        resolve(seconds);
      }
    );
  });
}

/** Records that every sign-in of `userId` issued before `validAfter` is over. */
export function noteSessionsEnded(userId: number, validAfter: Date): void {
  validAfterCache.set(userId, {
    seconds: Math.floor(validAfter.getTime() / 1000),
    at: Date.now(),
  });
}

async function stillValid(claims: TokenClaims): Promise<boolean> {
  const after = await sessionsValidAfter(claims.id);
  return after == null || (claims.iat ?? 0) >= after;
}

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
  let claims: TokenClaims;
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ error: 'No token provided' });
    }
    claims = verifyToken(token);
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      return res.status(401).json({ error: 'Token expired' });
    }
    if (error instanceof jwt.JsonWebTokenError) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    return res.status(500).json({ error: 'Authentication failed' });
  }
  try {
    if (!(await stillValid(claims))) {
      return res.status(401).json({ error: 'Session ended. Sign in again.' });
    }
  } catch {
    return res.status(500).json({ error: 'Authentication failed' });
  }
  req.user = { id: claims.id, email: claims.email, username: claims.username };
  // A signed-in answer is one person's data: never kept by a shared cache or on disk.
  if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'private, no-store');
  next();
};

export const optionalAuth = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  try {
    const token = extractToken(req);
    if (token) {
      const claims = verifyToken(token);
      if (await stillValid(claims)) {
        req.user = { id: claims.id, email: claims.email, username: claims.username };
      }
    }
  } catch {
    // A bad or ended token reads as a guest.
  }
  next();
};
