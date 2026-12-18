/**
 * Log redaction, through the app's own logger: whatever a caller puts in a
 * message or its metadata, no token, link credential, password, email or
 * photo path reaches a transport.
 */
import express from 'express';
import request from 'supertest';
import Transport from 'winston-transport';
import { logger, requestLogger } from '../../utils/logger';
import { redactText, redactValue } from '../redact';

class Capture extends Transport {
  lines: Array<Record<string, unknown>> = [];
  log(info: Record<string, unknown>, done: () => void): void {
    this.lines.push({ ...info });
    done();
  }
}

describe('log redaction', () => {
  it('strips credentials and personal data from text', () => {
    const jwtLike = 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MX0.c2lnbmF0dXJlLWJ5dGVz';
    const out = redactText(
      [
        `GET /api/trades/public/AbCdEf123456789012345678`,
        `/api/show/offer/${'x'.repeat(43)}?ref=1`,
        '/api/binders/shared/sharetoken1234567890',
        '/api/grading/reports/11111111-2222-4333-8444-555555555555/reviews',
        'https://app.example.test/verify-email?token=deadbeefcafe&next=/',
        `Authorization: Bearer ${jwtLike}`,
        'mail to collector.a@fixtures.test failed',
        'saved /srv/tcg/storage/captures/2f6c/front.jpg',
        'C:\\Users\\someone\\Pictures\\card back.png',
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      ].join(' | ')
    );
    for (const secret of [
      'AbCdEf123456789012345678',
      'x'.repeat(43),
      'sharetoken1234567890',
      '11111111-2222-4333-8444-555555555555',
      'deadbeefcafe',
      jwtLike,
      'collector.a@fixtures.test',
      '/srv/tcg/storage/captures',
      'Pictures',
      'iVBORw0KGgo',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('/api/trades/public/[token]');
    expect(out).toContain('?token=[redacted]&next=/');
  });

  it('redacts secret-named fields at any depth and keeps ordinary ones', () => {
    const out = redactValue({
      userId: 7,
      email: 'someone@collectors.test',
      body: { password: 'hunter22', uploadToken: 'u-123', note: 'fine' },
      list: [{ token: 'abc' }],
      range: { from: '2026-11-19', to: '2026-12-18' },
      error: new Error('could not reach someone@collectors.test'),
    }) as Record<string, any>;
    expect(out.userId).toBe(7);
    expect(out.email).toBe('[email]');
    expect(out.body).toEqual({ password: '[redacted]', uploadToken: '[redacted]', note: 'fine' });
    expect(out.list).toEqual([{ token: '[redacted]' }]);
    expect(out.range).toEqual({ from: '2026-11-19', to: '2026-12-18' });
    expect(out.error.message).toBe('could not reach [email]');
  });

  it('applies to every entry the app logger writes', () => {
    const capture = new Capture();
    logger.add(capture);
    try {
      logger.warn('SMTP not configured — verification email not sent', {
        email: 'victim@collectors.test',
        verifyUrl: 'http://localhost:5173/verify-email?token=0123456789abcdef0123',
      });
      logger.info('HTTP Request', {
        method: 'GET',
        url: '/api/show/offer/SECRET_TOKEN_VALUE_1234567',
      });
    } finally {
      logger.remove(capture);
    }
    const written = JSON.stringify(capture.lines);
    expect(written).not.toContain('victim@collectors.test');
    expect(written).not.toContain('0123456789abcdef0123');
    expect(written).not.toContain('SECRET_TOKEN_VALUE_1234567');
    expect(written).toContain('/api/show/offer/[token]');
  });

  it('logs a request inside a router by its full path, with the share token replaced', async () => {
    const app = express();
    app.use(requestLogger);
    const router = express.Router();
    router.get('/public/:token', (_req, res) => {
      res.json({ ok: true });
    });
    app.use('/api/trades', router);
    const capture = new Capture();
    logger.add(capture);
    try {
      await request(app).get('/api/trades/public/TUGML4D2ietGJ-gRbdUrM-gm').expect(200);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      logger.remove(capture);
    }
    const line = capture.lines.find((entry) => entry.message === 'HTTP Request');
    expect(line?.url).toBe('/api/trades/public/[token]');
    expect(JSON.stringify(capture.lines)).not.toContain('TUGML4D2ietGJ-gRbdUrM-gm');
  });
});
