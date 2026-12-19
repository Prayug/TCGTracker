#!/usr/bin/env node
/**
 * Serves a production build of the frontend and forwards /api to a local API,
 * the same shape the deployed site has (static files plus an /api rewrite).
 *
 *   node e2e/support/static-server.mjs --dir .isolated/e2e-dist --port 4241 --api http://127.0.0.1:4240
 *
 * Loopback only: it binds to 127.0.0.1, and the API target must be a loopback
 * address on a port other than the live backend's.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const LIVE_PORT = 3001;

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const root = path.resolve(option('dir', '.isolated/e2e-dist'));
const port = Number(option('port', '4241'));
const api = new URL(option('api', 'http://127.0.0.1:4240'));

if (!['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname)) {
  console.error(`Refusing API target ${api.origin}: only a loopback API is allowed.`);
  process.exit(2);
}
if (Number(api.port) === LIVE_PORT || port === LIVE_PORT) {
  console.error(`Port ${LIVE_PORT} belongs to the live backend.`);
  process.exit(2);
}
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error(`No build at ${root}. Run: npx vite build --outDir ${root} --emptyOutDir`);
  process.exit(2);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
};

function proxy(req, res) {
  const upstream = http.request(
    {
      hostname: api.hostname,
      port: api.port,
      path: req.url,
      method: req.method,
      // A fresh connection per request. The API's keep-alive timer can close a pooled one
      // while its single thread is busy quoting, and the request on it is lost (a 502).
      agent: false,
      // The Host header stays the frontend's, as it would behind a rewrite.
      headers: { ...req.headers, 'x-forwarded-host': req.headers.host ?? '' },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    }
  );
  upstream.on('error', (error) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `API unreachable: ${error.message}` }));
  });
  req.pipe(upstream);
}

function sendFile(res, file, status = 200) {
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const hashed = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(status, {
    'content-type': type,
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    proxy(req, res);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const file = path.join(root, path.normalize(pathname));
  if (!file.startsWith(root)) {
    res.writeHead(403).end();
    return;
  }
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    sendFile(res, file);
    return;
  }
  // A missing asset is a real 404; any other path is a client-side route.
  if (path.extname(pathname)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  sendFile(res, path.join(root, 'index.html'));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`serving ${root} on http://127.0.0.1:${port} (api -> ${api.origin})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
