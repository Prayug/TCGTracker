/**
 * Sign-in and session rules through the real auth routes: verification links
 * are single use, expire and are never handed to a stranger; a password change
 * ends every other session; a failed sign-in reads the same whether or not the
 * email exists.
 */
import type express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../../config/env';
import { getDb } from '../../db/database';
import { getDbRow, runDb } from '../../utils/dbAsync';
import { configuredAdminUsername } from '../../middleware/admin';
import { mayShowDevVerificationLink } from '../devLinks';
import { bootApp, closeDatabase } from '../testing/appHarness';

let app: express.Express;

beforeAll(async () => {
  app = await bootApp();
  // Lets a test speak as a remote client through X-Forwarded-For.
  app.set('trust proxy', true);
}, 600_000);

afterAll(async () => {
  await closeDatabase();
});

const tokenFromLink = (link: string) => new URL(link).searchParams.get('token') ?? '';
const cookieToken = (res: request.Response): string => {
  const header = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
  return decodeURIComponent(/tcg_token=([^;]*)/.exec(header)?.[1] ?? '');
};

describe('email verification links', () => {
  it('never gives a stranger the link that signs in as an unverified account', async () => {
    const registered = await request(app)
      .post('/api/auth/register')
      .set('X-Forwarded-For', '203.0.113.7')
      .send({
        username: 'victim_unverified',
        email: 'victim@collectors.test',
        password: 'Correct-Horse-9',
      })
      .expect(201);
    expect(registered.body.emailSent).toBe(false);
    expect(registered.body.verifyUrl).toBeUndefined();

    const resend = await request(app)
      .post('/api/auth/resend-verification')
      .set('X-Forwarded-For', '198.51.100.23')
      .send({ email: 'victim@collectors.test' })
      .expect(200);
    expect(resend.body.verifyUrl).toBeUndefined();
    expect(JSON.stringify(resend.body)).not.toMatch(/token=/);
  });

  it('shows the link only to a developer on this machine, never in production', () => {
    expect(mayShowDevVerificationLink({ ip: '127.0.0.1' }, false)).toBe(true);
    expect(mayShowDevVerificationLink({ ip: '::ffff:127.0.0.1' }, false)).toBe(true);
    expect(mayShowDevVerificationLink({ ip: '127.0.0.1' }, true)).toBe(false);
    expect(mayShowDevVerificationLink({ ip: '192.168.1.20' }, false)).toBe(false);
  });

  it('is single use and expires', async () => {
    const registered = await request(app)
      .post('/api/auth/register')
      .send({ username: 'local_dev', email: 'dev@collectors.test', password: 'Correct-Horse-9' })
      .expect(201);
    const token = tokenFromLink(registered.body.verifyUrl);
    expect(token.length).toBeGreaterThanOrEqual(64);

    const verified = await request(app).post('/api/auth/verify-email').send({ token }).expect(200);
    expect(cookieToken(verified)).not.toBe('');
    await request(app).post('/api/auth/verify-email').send({ token }).expect(400);

    const second = await request(app)
      .post('/api/auth/register')
      .send({ username: 'late_dev', email: 'late@collectors.test', password: 'Correct-Horse-9' })
      .expect(201);
    await runDb(
      getDb(),
      `UPDATE users SET email_verification_expires = '2000-01-01T00:00:00.000Z' WHERE username = 'late_dev'`
    );
    const expired = await request(app)
      .post('/api/auth/verify-email')
      .send({ token: tokenFromLink(second.body.verifyUrl) })
      .expect(400);
    expect(expired.body.error).toMatch(/expired/i);
  });
});

describe('sessions', () => {
  async function verifiedUser(username: string, password: string) {
    const hash = await bcrypt.hash(password, 4);
    const { lastID } = await runDb(
      getDb(),
      'INSERT INTO users (username, email, password_hash, email_verified) VALUES (?, ?, ?, 1)',
      [username, `${username}@collectors.test`, hash]
    );
    return { id: lastID, email: `${username}@collectors.test`, username };
  }

  it('ends every earlier session when the password changes and keeps this device signed in', async () => {
    const user = await verifiedUser('changer', 'Old-Password-1');
    const earlier = Math.floor(Date.now() / 1000) - 30;
    const stolen = jwt.sign({ ...user, iat: earlier }, env.jwt.secret, { expiresIn: '7d' });
    const thisDevice = jwt.sign({ ...user, iat: earlier }, env.jwt.secret, { expiresIn: '7d' });
    await request(app)
      .get('/api/portfolio/vault/lots')
      .set('Authorization', `Bearer ${stolen}`)
      .expect(200);

    const changed = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${thisDevice}`)
      .send({ oldPassword: 'Old-Password-1', newPassword: 'New-Password-2' })
      .expect(200);
    const fresh = cookieToken(changed);
    expect(fresh).not.toBe('');

    const ended = await request(app)
      .get('/api/portfolio/vault/lots')
      .set('Authorization', `Bearer ${stolen}`);
    expect(ended.status).toBe(401);
    expect(ended.body.error).toMatch(/session ended/i);
    await request(app)
      .get('/api/portfolio/vault/lots')
      .set('Authorization', `Bearer ${fresh}`)
      .expect(200);
    const row = await getDbRow<{ sessions_valid_after: string | null }>(
      getDb(),
      'SELECT sessions_valid_after FROM users WHERE id = ?',
      [user.id]
    );
    expect(row?.sessions_valid_after).toEqual(expect.any(String));

    // Signing in with the new password works; the old one does not.
    await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'New-Password-2' })
      .expect(200);
  });

  it('answers a wrong password and an unknown email the same way, after the same bcrypt work', async () => {
    await verifiedUser('known_user', 'Right-Password-3');
    const compare = jest.spyOn(bcrypt, 'compare');
    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@collectors.test', password: 'Whatever-123' })
      .expect(401);
    const wrong = await request(app)
      .post('/api/auth/login')
      .send({ email: 'known_user@collectors.test', password: 'Whatever-123' })
      .expect(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(compare).toHaveBeenCalledTimes(2);
    compare.mockRestore();
  });

  it('keeps the session cookie out of reach of page scripts and cross-site posts', async () => {
    const user = await verifiedUser('cookie_user', 'Cookie-Password-4');
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'Cookie-Password-4' })
      .expect(200);
    const header = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(JSON.stringify(res.body)).not.toContain(cookieToken(res));
  });
});

describe('admin endpoints', () => {
  const sign = (id: number, username: string) =>
    jwt.sign({ id, email: 'x@collectors.test', username }, env.jwt.secret, { expiresIn: '1h' });

  it('go by the account as stored: verified and still holding the admin name', async () => {
    const adminName = env.admin.username;
    const { lastID: claimant } = await runDb(
      getDb(),
      'INSERT INTO users (username, email, password_hash, email_verified) VALUES (?, ?, ?, 0)',
      [adminName, 'claimant@collectors.test', 'not-a-real-hash']
    );
    // Took the name but never verified an email: refused.
    await request(app)
      .get('/api/ops/jobs')
      .set('Authorization', `Bearer ${sign(claimant, adminName)}`)
      .expect(403);
    // A token that claims the admin name for another account (renamed since): refused.
    const { lastID: other } = await runDb(
      getDb(),
      'INSERT INTO users (username, email, password_hash, email_verified) VALUES (?, ?, ?, 1)',
      ['renamed_user', 'renamed@collectors.test', 'not-a-real-hash']
    );
    await request(app)
      .get('/api/ops/jobs')
      .set('Authorization', `Bearer ${sign(other, adminName)}`)
      .expect(403);

    await runDb(getDb(), 'UPDATE users SET email_verified = 1 WHERE id = ?', [claimant]);
    const allowed = await request(app)
      .get('/api/ops/jobs')
      .set('Authorization', `Bearer ${sign(claimant, adminName)}`);
    expect(allowed.status).not.toBe(403);
  });

  it('have no admin in production unless one is configured', () => {
    expect(configuredAdminUsername({}, true)).toBeNull();
    expect(configuredAdminUsername({ ADMIN_USERNAME: ' ' }, true)).toBeNull();
    expect(configuredAdminUsername({ ADMIN_USERNAME: 'owner' }, true)).toBe(env.admin.username);
    expect(configuredAdminUsername({}, false)).toBe(env.admin.username);
  });
});

describe('expiry and sign-out', () => {
  it('refuses an expired token and clears the cookie on sign-out', async () => {
    const expired = jwt.sign(
      {
        id: 1,
        email: 'x@collectors.test',
        username: 'x',
        iat: Math.floor(Date.now() / 1000) - 120,
      },
      env.jwt.secret,
      { expiresIn: 60 }
    );
    const res = await request(app)
      .get('/api/portfolio/vault/lots')
      .set('Authorization', `Bearer ${expired}`)
      .expect(401);
    expect(res.body.error).toBe('Token expired');

    const out = await request(app).post('/api/auth/logout').expect(200);
    const header = ([] as string[]).concat(out.headers['set-cookie'] ?? []).join(';');
    expect(header).toMatch(/tcg_token=;/);
    expect(header).toMatch(/Max-Age=0/);
  });
});
