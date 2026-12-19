import type { Request } from 'express';
import { env } from '../config/env';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * A verification link may be put in an API response only for a developer on
 * this machine whose server cannot send mail. Anywhere else it would hand a
 * sign-in to whoever typed the address: `POST /verify-email` verifies the
 * account and opens a session.
 */
export function mayShowDevVerificationLink(
  req: Pick<Request, 'ip'>,
  isProduction: boolean = env.isProduction
): boolean {
  return !isProduction && LOOPBACK.has(req.ip ?? '');
}
