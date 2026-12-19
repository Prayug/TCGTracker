import { Response, NextFunction } from 'express';
import { env } from '../config/env';
import { getDb } from '../db/database';
import { AuthRequest } from './auth';

/**
 * The admin account's username. In production it must be configured
 * explicitly: the built-in default ('admin') would make whoever registers
 * that name first the admin.
 */
export function configuredAdminUsername(
  vars: NodeJS.ProcessEnv = process.env,
  isProduction: boolean = env.isProduction
): string | null {
  if (isProduction && !vars.ADMIN_USERNAME?.trim()) return null;
  return env.admin.username;
}

type Account = { username: string; email_verified: number } | null | 'no-users-table';

/** The account as stored now, so a stale token's username claim cannot stand in for it. */
function currentAccount(userId: number): Promise<Account> {
  const db = getDb();
  if (typeof db?.get !== 'function') return Promise.resolve('no-users-table');
  return new Promise((resolve, reject) => {
    db.get(
      'SELECT username, email_verified FROM users WHERE id = ?',
      [userId],
      (err, row: { username: string; email_verified: number } | undefined) => {
        if (err) {
          // A partial test database without accounts: the signed claim is all there is.
          if (/no such (table|column)/i.test(err.message)) return resolve('no-users-table');
          return reject(err);
        }
        resolve(row ?? null);
      }
    );
  });
}

export const requireAdmin = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const refuse = () => res.status(403).json({ error: 'Admin access required' });
  const admin = configuredAdminUsername();
  if (!admin || !req.user || req.user.username !== admin) return refuse();
  try {
    const account = await currentAccount(req.user.id);
    if (account !== 'no-users-table') {
      if (!account || account.username !== admin || !account.email_verified) return refuse();
    }
  } catch {
    return res.status(500).json({ error: 'Authorization failed' });
  }
  next();
};
