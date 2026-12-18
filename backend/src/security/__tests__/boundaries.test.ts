/**
 * Request boundaries: cross-site requests and origins in the production
 * configuration, the body limit, a public payload's size caps, and
 * formula-safe CSV from the API.
 */
import express from 'express';
import request from 'supertest';
import { csvCell, protectCell, toCsv } from '../csv';

const PROD_ORIGIN = 'https://tcgtracker.example.test';

/** The app's CORS and CSRF middleware loaded fresh with NODE_ENV=production. */
function productionApp(): express.Express {
  const saved = { NODE_ENV: process.env.NODE_ENV, CORS_ORIGIN: process.env.CORS_ORIGIN };
  process.env.NODE_ENV = 'production';
  process.env.CORS_ORIGIN = PROD_ORIGIN;
  try {
    let app!: express.Express;
    jest.isolateModules(() => {
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { corsMiddleware } = require('../../middleware/security');
      const { csrfProtection } = require('../../middleware/csrf');
      /* eslint-enable @typescript-eslint/no-require-imports */
      app = express();
      app.use(corsMiddleware());
      app.use(csrfProtection);
      app.use(express.json({ limit: '20mb' }));
      app.post('/api/thing', (_req, res) => {
        res.json({ ok: true });
      });
      app.get('/api/thing', (_req, res) => {
        res.json({ ok: true });
      });
      app.use(
        (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
          res.status(err.message.startsWith('CORS') ? 403 : 500).json({ error: 'refused' });
        }
      );
    });
    return app;
  } finally {
    process.env.NODE_ENV = saved.NODE_ENV;
    process.env.CORS_ORIGIN = saved.CORS_ORIGIN;
  }
}

describe('cross-site requests in the production configuration', () => {
  const app = productionApp();

  it('lets the configured site through', async () => {
    const res = await request(app)
      .post('/api/thing')
      .set('Origin', PROD_ORIGIN)
      .send({})
      .expect(200);
    expect(res.headers['access-control-allow-origin']).toBe(PROD_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('refuses a foreign site, and a private LAN address that development allows', async () => {
    for (const origin of [
      'https://evil.example.test',
      'http://192.168.1.20:5173',
      'http://localhost:5173',
    ]) {
      const res = await request(app).post('/api/thing').set('Origin', origin).send({});
      expect(res.status).toBe(403);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('refuses a state change whose only evidence is a foreign Referer', async () => {
    const res = await request(app)
      .post('/api/thing')
      .set('Referer', 'https://evil.example.test/page')
      .send({});
    expect(res.status).toBe(403);
  });

  it('does not treat a look-alike host as the configured site', async () => {
    const res = await request(app)
      .post('/api/thing')
      .set('Referer', `${PROD_ORIGIN}.evil.example.test/x`)
      .send({});
    expect(res.status).toBe(403);
  });
});

describe('body limit', () => {
  it('answers 413 for a JSON body over the limit before any route runs', async () => {
    const app = express();
    app.use(express.json({ limit: '1kb' }));
    const route = jest.fn((_req: express.Request, res: express.Response) => res.json({}));
    app.post('/x', route);
    const res = await request(app)
      .post('/x')
      .send({ blob: 'x'.repeat(2048) });
    expect(res.status).toBe(413);
    expect(route).not.toHaveBeenCalled();
  });
});

describe('formula-safe CSV from the API', () => {
  it('protects upstream names that would run as formulas and keeps numbers', () => {
    expect(protectCell('=HYPERLINK("http://example.test")')).toBe(
      '\'=HYPERLINK("http://example.test")'
    );
    expect(protectCell('-1+cmd|x')).toBe("'-1+cmd|x");
    expect(protectCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(-12.5)).toBe('-12.5');
    expect(csvCell(null)).toBe('');
    expect(
      toCsv(
        [
          ['productName', 'price'],
          ['=cmd', 1.5],
        ],
        '\n'
      )
    ).toBe("productName,price\n'=cmd,1.5");
  });
});

describe('file-serving routes', () => {
  it('serve only generated snapshot names: traversal and other files read as missing', async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const fs = require('fs') as typeof import('fs');
    const os = require('os') as typeof import('os');
    const path = require('path') as typeof import('path');
    const { createPublicSnapshotRouter } = require('../../routes/publicSnapshot');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tcg-snapshot-'));
    const served = path.join(root, 'served');
    fs.mkdirSync(served);
    fs.writeFileSync(path.join(served, 'manifest.json'), '{"ok":true}');
    fs.writeFileSync(path.join(root, 'secret.json'), '{"secret":true}');
    const app = express();
    app.use('/snapshot', createPublicSnapshotRouter(served));
    try {
      await request(app).get('/snapshot/manifest.json').expect(200);
      for (const attempt of [
        '/snapshot/..%2Fsecret.json',
        '/snapshot/%2e%2e%2fsecret.json',
        '/snapshot/..%5Csecret.json',
        '/snapshot/secret.json',
      ]) {
        const res = await request(app).get(attempt);
        expect(res.status).toBe(404);
        expect(res.text).not.toContain('secret');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
