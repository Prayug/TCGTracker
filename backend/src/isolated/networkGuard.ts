/**
 * Refuses outbound connections from an isolated process.
 *
 * The guard sits on `net.Socket.prototype.connect`, the one place every client
 * in this codebase ends up (axios and node http/https, undici/fetch, the raw
 * SMTP client, TLS). Loopback and unix sockets pass; anything else fails with
 * `EISOLATED` and is recorded so a test can assert on what was attempted.
 */
import net from 'net';
import { isHostAllowed } from './isolation';

export interface BlockedConnection {
  host: string;
  port: number | undefined;
  at: string;
}

const blocked: BlockedConnection[] = [];
let installed = false;
let originalConnect: typeof net.Socket.prototype.connect | null = null;

interface ConnectTarget {
  host?: string;
  port?: number;
  path?: string;
}

function readTarget(args: unknown[]): ConnectTarget {
  // net.connect() passes one pre-normalised array: [options, callback].
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first && typeof first === 'object') {
    const o = first as { host?: string; port?: number | string; path?: string };
    return {
      host: o.host,
      port: o.port == null ? undefined : Number(o.port),
      path: o.path,
    };
  }
  if (typeof first === 'number') {
    const rest = Array.isArray(args[0]) ? [] : args;
    return { port: first, host: typeof rest[1] === 'string' ? (rest[1] as string) : undefined };
  }
  if (typeof first === 'string') {
    // A string first argument is a pipe / unix socket path.
    return { path: first };
  }
  return {};
}

/**
 * The unguarded `connect`, kept on the prototype itself. `net` is one object per
 * process while this module can be loaded more than once (each Jest test file
 * gets its own copy), so a later copy replaces an earlier guard instead of
 * wrapping it.
 */
const UNGUARDED = Symbol.for('tcgtracker.isolated.unguardedConnect');
type GuardedPrototype = { [UNGUARDED]?: typeof net.Socket.prototype.connect };

export function installNetworkGuard(allowHosts: string[]): void {
  if (installed) return;
  installed = true;
  const prototype = net.Socket.prototype as typeof net.Socket.prototype & GuardedPrototype;
  originalConnect = prototype[UNGUARDED] ?? prototype.connect;
  prototype[UNGUARDED] = originalConnect;
  const original = originalConnect as (...a: unknown[]) => net.Socket;

  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const target = readTarget(args);
    if (target.path || isHostAllowed(target.host, allowHosts)) {
      return original.apply(this, args);
    }
    const host = target.host ?? 'unknown';
    blocked.push({ host, port: target.port, at: new Date().toISOString() });
    if (blocked.length > 500) blocked.shift();
    const error = new Error(
      `Isolated mode blocked an outbound connection to ${host}${target.port ? ':' + target.port : ''}`
    ) as NodeJS.ErrnoException;
    error.code = 'EISOLATED';
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof net.Socket.prototype.connect;
}

export function uninstallNetworkGuard(): void {
  if (!installed || !originalConnect) return;
  const prototype = net.Socket.prototype as typeof net.Socket.prototype & GuardedPrototype;
  prototype.connect = originalConnect;
  delete prototype[UNGUARDED];
  originalConnect = null;
  installed = false;
}

export function blockedConnections(): BlockedConnection[] {
  return [...blocked];
}

export function clearBlockedConnections(): void {
  blocked.length = 0;
}

export function isNetworkGuardInstalled(): boolean {
  return installed;
}
