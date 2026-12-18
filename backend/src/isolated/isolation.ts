/**
 * Isolated dev/test mode.
 *
 * `TCG_ISOLATED=1` boots the API so that nothing it does can reach production:
 *
 *   - the database path must be given explicitly, must live under an `.isolated`
 *     directory or the OS temp directory (or be `:memory:`), and must already
 *     exist unless `TCG_ISOLATED_CREATE_DB=1` says an empty one is intended;
 *   - the port must be given explicitly and may not be the live port (3001);
 *   - provider, mail, cloud and error-reporting credentials are blanked;
 *   - scheduled jobs and startup background work stay off;
 *   - outbound connections to anything but loopback are refused
 *     (`TCG_ISOLATED_ALLOW_HOSTS` lists exceptions);
 *   - email goes to a local folder instead of SMTP.
 *
 * Everything here is pure so it can be tested without booting the server. The
 * side effects live in `preflight.ts`.
 */
import os from 'os';
import path from 'path';

export const LIVE_PORT = 3001;
export const ISOLATED_JWT_SECRET = 'isolated-dev-only-secret-never-use-in-production-0001';

/** Credentials that must never be present in an isolated process. */
export const SCRUBBED_ENV_KEYS = [
  'POKEMON_TCG_API_KEY',
  'TCGCSV_API_KEY',
  'APIFY_API_TOKEN',
  'PKMNPRICES_API_KEY',
  'YOUTUBE_API_KEY',
  'GROQ_API_KEY',
  'EBAY_CLIENT_ID',
  'EBAY_CLIENT_SECRET',
  'EBAY_VERIFICATION_TOKEN',
  'EBAY_NOTIFICATION_ENDPOINT',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'DEAL_ALERT_EMAIL',
  'SENTRY_DSN',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
] as const;

export interface IsolationConfig {
  enabled: boolean;
  /** Absolute directory for mail sink, logs and uploads. */
  storageDir: string;
  mailSinkDir: string;
  jobsEnabled: boolean;
  startupTasksEnabled: boolean;
  allowHosts: string[];
  allowCreateDb: boolean;
}

const truthy = (value: string | undefined): boolean =>
  value != null && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());

export function isIsolatedEnv(envVars: NodeJS.ProcessEnv = process.env): boolean {
  return truthy(envVars.TCG_ISOLATED);
}

export function readIsolation(envVars: NodeJS.ProcessEnv = process.env): IsolationConfig {
  const enabled = isIsolatedEnv(envVars);
  const storageDir = path.resolve(
    envVars.TCG_ISOLATED_STORAGE || path.join(os.tmpdir(), 'tcgtracker-isolated')
  );
  return {
    enabled,
    storageDir,
    mailSinkDir: path.join(storageDir, 'mail'),
    jobsEnabled: enabled ? truthy(envVars.TCG_ISOLATED_JOBS) : true,
    startupTasksEnabled: enabled ? truthy(envVars.TCG_ISOLATED_STARTUP_TASKS) : true,
    allowHosts: (envVars.TCG_ISOLATED_ALLOW_HOSTS || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    allowCreateDb: truthy(envVars.TCG_ISOLATED_CREATE_DB),
  };
}

const realTmpRoots = (): string[] => {
  const roots = new Set<string>([os.tmpdir(), '/tmp', '/private/tmp', '/var/folders']);
  return [...roots].map((r) => path.resolve(r));
};

/** True when a database path is safe to open from an isolated process. */
export function isIsolatedDatabasePath(databasePath: string): boolean {
  if (databasePath === ':memory:') return true;
  const resolved = path.resolve(databasePath);
  const segments = resolved.split(path.sep);
  if (segments.includes('.isolated')) return true;
  return realTmpRoots().some((root) => resolved === root || resolved.startsWith(root + path.sep));
}

export interface PreflightInput {
  env: NodeJS.ProcessEnv;
  fileExists: (p: string) => boolean;
}

export interface PreflightResult {
  ok: boolean;
  errors: string[];
}

/**
 * Validate an isolated boot. Returns every problem at once so a developer can
 * fix the command line in one pass.
 */
export function validateIsolatedBoot({
  env: envVars,
  fileExists,
}: PreflightInput): PreflightResult {
  const errors: string[] = [];
  const cfg = readIsolation(envVars);
  if (!cfg.enabled) return { ok: true, errors };

  const dbPath = envVars.DATABASE_PATH;
  if (!dbPath) {
    errors.push(
      'DATABASE_PATH is required in isolated mode. Point it at a file under .isolated/ or the temp directory; there is no fallback to the live database.'
    );
  } else if (!isIsolatedDatabasePath(dbPath)) {
    errors.push(
      `DATABASE_PATH "${dbPath}" is not an isolated location. Use a path under an .isolated/ directory or the OS temp directory, or ":memory:".`
    );
  } else if (dbPath !== ':memory:' && !fileExists(path.resolve(dbPath)) && !cfg.allowCreateDb) {
    errors.push(
      `DATABASE_PATH "${dbPath}" does not exist. Create it from a snapshot or fixture first, or set TCG_ISOLATED_CREATE_DB=1 to start from an empty database on purpose.`
    );
  }

  const port = envVars.PORT;
  if (!port) {
    errors.push('PORT is required in isolated mode (anything except the live port 3001).');
  } else if (Number.parseInt(port, 10) === LIVE_PORT) {
    errors.push('PORT 3001 belongs to the live backend. Pick another port for isolated mode.');
  }

  if (envVars.NODE_ENV === 'production') {
    errors.push('NODE_ENV=production cannot be combined with TCG_ISOLATED=1.');
  }

  return { ok: errors.length === 0, errors };
}

/**
 * The environment an isolated process should run with. Credentials are set to
 * empty strings rather than deleted so a later `dotenv.config()` cannot load
 * them back from a developer's `.env`.
 */
export function isolatedEnvOverrides(envVars: NodeJS.ProcessEnv): Record<string, string> {
  const cfg = readIsolation(envVars);
  const overrides: Record<string, string> = {};
  for (const key of SCRUBBED_ENV_KEYS) overrides[key] = '';
  overrides.CLOUD_SYNC_ENABLED = 'false';
  overrides.DEAL_WATCH_ENABLED = 'false';
  overrides.JWT_SECRET =
    envVars.JWT_SECRET && envVars.TCG_ISOLATED_KEEP_JWT === '1'
      ? envVars.JWT_SECRET
      : ISOLATED_JWT_SECRET;
  overrides.NODE_ENV = envVars.NODE_ENV === 'test' ? 'test' : 'development';
  overrides.LOG_FILE = path.join(cfg.storageDir, 'backend.log');
  overrides.TCG_ISOLATED_STORAGE = cfg.storageDir;
  if (!envVars.CORS_ORIGIN) {
    overrides.CORS_ORIGIN = 'http://localhost:5173';
  }
  return overrides;
}

/**
 * Environment keys that route requests through a proxy. A proxy on loopback
 * would carry a request past the loopback-only network guard, so an isolated
 * process removes them and connects directly, where the guard can refuse it.
 */
export function proxyEnvKeys(envVars: NodeJS.ProcessEnv): string[] {
  const pattern =
    /^(?:(?:global_agent_|npm_config_|yarn_|docker_)?(?:all|http|https|ftp)_proxy|npm_config_proxy|node_use_env_proxy)$/i;
  return Object.keys(envVars).filter((key) => pattern.test(key));
}

/** Remove every proxy setting from the environment; returns the keys removed. */
export function scrubProxyEnv(envVars: NodeJS.ProcessEnv): string[] {
  const removed = proxyEnvKeys(envVars);
  for (const key of removed) delete envVars[key];
  return removed;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::ffff:127.0.0.1']);

/** Whether an outbound connection is allowed from an isolated process. */
export function isHostAllowed(host: string | undefined, allowHosts: string[]): boolean {
  if (!host) return true; // defaults to localhost
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (LOOPBACK_HOSTS.has(normalized)) return true;
  if (normalized.endsWith('.localhost')) return true;
  return allowHosts.some((allowed) => normalized === allowed || normalized.endsWith('.' + allowed));
}
