import net from 'net';
import os from 'os';
import path from 'path';
import {
  ISOLATED_JWT_SECRET,
  SCRUBBED_ENV_KEYS,
  isHostAllowed,
  isIsolatedDatabasePath,
  isolatedEnvOverrides,
  proxyEnvKeys,
  readIsolation,
  scrubProxyEnv,
  validateIsolatedBoot,
} from '../isolation';
import {
  blockedConnections,
  clearBlockedConnections,
  installNetworkGuard,
  uninstallNetworkGuard,
} from '../networkGuard';

const exists = () => true;
const missing = () => false;

describe('isolated mode preflight', () => {
  it('does nothing when the flag is off', () => {
    expect(validateIsolatedBoot({ env: {}, fileExists: missing })).toEqual({
      ok: true,
      errors: [],
    });
    expect(readIsolation({}).jobsEnabled).toBe(true);
  });

  it('refuses to start without an explicit database path', () => {
    const result = validateIsolatedBoot({
      env: { TCG_ISOLATED: '1', PORT: '4101' },
      fileExists: exists,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/DATABASE_PATH is required/);
  });

  it('refuses the live database location', () => {
    const result = validateIsolatedBoot({
      env: { TCG_ISOLATED: '1', PORT: '4101', DATABASE_PATH: './tcg-prices.db' },
      fileExists: exists,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/not an isolated location/);
  });

  it('refuses a missing database unless an empty one is requested', () => {
    const dbPath = path.join(os.tmpdir(), 'nope', 'x.db');
    const base = { TCG_ISOLATED: '1', PORT: '4101', DATABASE_PATH: dbPath };
    expect(validateIsolatedBoot({ env: base, fileExists: missing }).ok).toBe(false);
    expect(
      validateIsolatedBoot({ env: { ...base, TCG_ISOLATED_CREATE_DB: '1' }, fileExists: missing })
        .ok
    ).toBe(true);
  });

  it('refuses the live port and production mode', () => {
    const dbPath = '/repo/.isolated/run/a/tcg.db';
    const live = validateIsolatedBoot({
      env: { TCG_ISOLATED: '1', PORT: '3001', DATABASE_PATH: dbPath },
      fileExists: exists,
    });
    expect(live.errors.join(' ')).toMatch(/3001 belongs to the live backend/);
    const prod = validateIsolatedBoot({
      env: { TCG_ISOLATED: '1', PORT: '4101', DATABASE_PATH: dbPath, NODE_ENV: 'production' },
      fileExists: exists,
    });
    expect(prod.ok).toBe(false);
  });

  it('accepts .isolated, temp and in-memory databases only', () => {
    expect(isIsolatedDatabasePath(':memory:')).toBe(true);
    expect(isIsolatedDatabasePath('/repo/.isolated/snapshot/tcg-prices.db')).toBe(true);
    expect(isIsolatedDatabasePath(path.join(os.tmpdir(), 'a.db'))).toBe(true);
    expect(isIsolatedDatabasePath('/repo/backend/tcg-prices.db')).toBe(false);
    expect(isIsolatedDatabasePath('/repo/backend/.isolatedish/tcg.db')).toBe(false);
  });

  it('blanks every credential and never keeps a real JWT secret by default', () => {
    const overrides = isolatedEnvOverrides({
      TCG_ISOLATED: '1',
      JWT_SECRET: 'a-real-production-secret-that-is-long-enough',
      EBAY_CLIENT_ID: 'real',
      SMTP_PASSWORD: 'real',
    });
    for (const key of SCRUBBED_ENV_KEYS) expect(overrides[key]).toBe('');
    expect(overrides.JWT_SECRET).toBe(ISOLATED_JWT_SECRET);
    expect(overrides.CLOUD_SYNC_ENABLED).toBe('false');
    expect(overrides.DEAL_WATCH_ENABLED).toBe('false');
  });

  it('keeps jobs and startup work off unless asked', () => {
    expect(readIsolation({ TCG_ISOLATED: '1' }).jobsEnabled).toBe(false);
    expect(readIsolation({ TCG_ISOLATED: '1' }).startupTasksEnabled).toBe(false);
    expect(readIsolation({ TCG_ISOLATED: '1', TCG_ISOLATED_JOBS: '1' }).jobsEnabled).toBe(true);
  });
});

describe('proxy settings in an isolated process', () => {
  it('removes every proxy variable, whatever its case or prefix', () => {
    const env: NodeJS.ProcessEnv = {
      HTTPS_PROXY: 'http://127.0.0.1:9',
      https_proxy: 'http://127.0.0.1:9',
      HTTP_PROXY: 'http://127.0.0.1:9',
      ALL_PROXY: 'socks5://127.0.0.1:9',
      GLOBAL_AGENT_HTTPS_PROXY: 'http://127.0.0.1:9',
      npm_config_https_proxy: 'http://127.0.0.1:9',
      npm_config_proxy: 'http://127.0.0.1:9',
      NODE_USE_ENV_PROXY: '1',
      NO_PROXY: 'localhost',
      PROXY_LIKE_NAME: 'kept',
      DATABASE_PATH: ':memory:',
    };
    const removed = scrubProxyEnv(env);
    expect(removed.sort()).toEqual(
      [
        'ALL_PROXY',
        'GLOBAL_AGENT_HTTPS_PROXY',
        'HTTPS_PROXY',
        'HTTP_PROXY',
        'NODE_USE_ENV_PROXY',
        'https_proxy',
        'npm_config_https_proxy',
        'npm_config_proxy',
      ].sort()
    );
    expect(proxyEnvKeys(env)).toEqual([]);
    expect(env.NO_PROXY).toBe('localhost');
    expect(env.PROXY_LIKE_NAME).toBe('kept');
    expect(env.DATABASE_PATH).toBe(':memory:');
  });
});

describe('isolated network guard', () => {
  afterEach(() => {
    uninstallNetworkGuard();
    clearBlockedConnections();
  });

  it('allows loopback and listed hosts, blocks the rest', () => {
    expect(isHostAllowed('127.0.0.1', [])).toBe(true);
    expect(isHostAllowed('localhost', [])).toBe(true);
    expect(isHostAllowed(undefined, [])).toBe(true);
    expect(isHostAllowed('api.ebay.com', [])).toBe(false);
    expect(isHostAllowed('images.pokemontcg.io', ['pokemontcg.io'])).toBe(true);
    expect(isHostAllowed('evilpokemontcg.io', ['pokemontcg.io'])).toBe(false);
  });

  it('fails an outbound connection with EISOLATED and records it', async () => {
    installNetworkGuard([]);
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      const socket = net.connect({ host: 'api.ebay.com', port: 443 });
      socket.on('error', (err) => resolve(err as NodeJS.ErrnoException));
    });
    expect(error.code).toBe('EISOLATED');
    expect(blockedConnections()).toEqual([
      expect.objectContaining({ host: 'api.ebay.com', port: 443 }),
    ]);
  });

  it('replaces an earlier guard instead of wrapping it, and restores the real connect', () => {
    const unguarded = net.Socket.prototype.connect;
    installNetworkGuard([]);
    const first = net.Socket.prototype.connect;
    expect(first).not.toBe(unguarded);
    // A second copy of the module (as each test file loads) installs over the first.
    jest.isolateModules(() => {
      const second = jest.requireActual<typeof import('../networkGuard')>('../networkGuard');
      second.installNetworkGuard([]);
      expect(net.Socket.prototype.connect).not.toBe(first);
      second.uninstallNetworkGuard();
    });
    expect(net.Socket.prototype.connect).toBe(unguarded);
    uninstallNetworkGuard();
  });

  it('still connects to a loopback server', async () => {
    installNetworkGuard([]);
    const server = net.createServer((socket) => socket.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    const data = await new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      let buffer = '';
      socket.on('data', (chunk) => (buffer += chunk.toString()));
      socket.on('end', () => resolve(buffer));
      socket.on('error', reject);
    });
    expect(data).toBe('ok');
    expect(blockedConnections()).toHaveLength(0);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
