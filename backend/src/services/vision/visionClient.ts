/**
 * The one place the API talks to the vision service (card-scanner-backend).
 *
 * The browser never calls that service: it calls this API, and this module
 * forwards to the address configured on the server. See
 * card-scanner-backend/CONTRACT.md for the wire format.
 */
import { isIsolatedEnv } from '../../isolated/isolation';

export type VisionGame = 'pokemon' | 'onepiece';
export const VISION_GAMES: VisionGame[] = ['pokemon', 'onepiece'];

export interface VisionConfig {
  baseUrl: string | null;
  /** Where the address came from, for the diagnostics panel. Never the address itself. */
  address: 'configured' | 'default-local' | 'not-configured';
}

const DEFAULT_LOCAL_URL = 'http://127.0.0.1:5001';

/**
 * CARD_SCANNER_URL wins. Without it, a normal install looks for the service on
 * this machine (the documented local setup). An isolated dev/test instance
 * never guesses: it would otherwise send test photos to whatever real service
 * happens to be running on the default port.
 */
export function resolveVisionConfig(env: NodeJS.ProcessEnv = process.env): VisionConfig {
  const raw = (env.CARD_SCANNER_URL || '').trim().replace(/\/+$/, '');
  if (raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return { baseUrl: raw, address: 'configured' };
      }
    } catch {
      // fall through: an unusable address is the same as none
    }
    return { baseUrl: null, address: 'not-configured' };
  }
  if (isIsolatedEnv(env)) return { baseUrl: null, address: 'not-configured' };
  return { baseUrl: DEFAULT_LOCAL_URL, address: 'default-local' };
}

export type VisionFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
  }
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type VisionCallOutcome =
  /** A 2xx JSON answer. */
  | { kind: 'ok'; status: number; body: Record<string, unknown>; replayed: boolean }
  /** A non-2xx JSON answer in the contract's error shape: the service decided. */
  | { kind: 'rejected'; status: number; body: Record<string, unknown> }
  /** No address is configured: nothing was sent. */
  | { kind: 'not_configured' }
  /** The connection was refused: nothing was sent. */
  | { kind: 'unreachable'; detail: string }
  /** No answer in time, or the connection broke mid-way: the service may still finish. */
  | { kind: 'timeout'; detail: string }
  | { kind: 'interrupted'; detail: string }
  /** An answer that is not the contract's JSON (proxy error page, old service). */
  | { kind: 'bad_response'; status: number; detail: string };

export interface VisionCallOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  operationId?: string;
  timeoutMs: number;
  fetchImpl?: VisionFetch;
}

function describeFailure(error: unknown): { code: string; message: string } {
  const err = error as { name?: string; code?: string; message?: string; cause?: unknown };
  const cause = (err?.cause ?? {}) as { code?: string; message?: string };
  return {
    code: cause.code || err?.code || err?.name || 'unknown',
    message: cause.message || err?.message || 'request failed',
  };
}

export async function callVision(
  config: VisionConfig,
  path: string,
  options: VisionCallOptions
): Promise<VisionCallOutcome> {
  if (!config.baseUrl) return { kind: 'not_configured' };
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as VisionFetch);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.operationId) headers['X-Operation-Id'] = options.operationId;

  let response: Awaited<ReturnType<VisionFetch>>;
  let text: string;
  try {
    response = await fetchImpl(`${config.baseUrl}${path}`, {
      method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    const { code, message } = describeFailure(error);
    if (code === 'TimeoutError' || code === 'AbortError' || code === 'UND_ERR_HEADERS_TIMEOUT') {
      return { kind: 'timeout', detail: `no answer within ${options.timeoutMs} ms` };
    }
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      return { kind: 'unreachable', detail: code };
    }
    // Isolated mode refuses outbound connections before anything is sent.
    if (code === 'EISOLATED') return { kind: 'unreachable', detail: code };
    return { kind: 'interrupted', detail: `${code}: ${message}` };
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { kind: 'bad_response', status: response.status, detail: 'not JSON' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { kind: 'bad_response', status: response.status, detail: 'not a JSON object' };
  }
  const record = body as Record<string, unknown>;
  if (response.status >= 200 && response.status < 300) {
    return {
      kind: 'ok',
      status: response.status,
      body: record,
      replayed: response.headers.get('x-operation-replayed') === 'true' || record.replayed === true,
    };
  }
  if (typeof record.code === 'string') {
    return { kind: 'rejected', status: response.status, body: record };
  }
  return { kind: 'bad_response', status: response.status, detail: 'error without a code' };
}

// ── Readiness ────────────────────────────────────────────────────────────────

export interface ReferenceIndexStatus {
  ready: boolean;
  cards: number | null;
  version: string | null;
  builtAt: string | null;
  /** False while a build is partial; a partial index is still searchable. */
  complete: boolean | null;
}

export interface InferenceProviderStatus {
  id: string;
  kind: string;
  ready: boolean;
  version: string | null;
  reason: string | null;
  mode: string | null;
  experimental: boolean | null;
}

export type VisionStateCode =
  | 'ok'
  | 'not_configured'
  | 'unreachable'
  | 'timeout'
  | 'bad_response'
  | 'not_ready';

export interface VisionReadiness {
  code: VisionStateCode;
  /** True when the service answered /readiness in the contract's shape. */
  reachable: boolean;
  ready: boolean;
  reason: string | null;
  version: string | null;
  contractVersion: number | null;
  latencyMs: number | null;
  /** null when unknown (service unreachable). A game maps to null when no index is built. */
  referenceIndex: Record<VisionGame, ReferenceIndexStatus | null> | null;
  providers: InferenceProviderStatus[] | null;
  /** Whether the service can read a card from a photo alone. null when unknown. */
  photoReader: { ready: boolean; reason: string | null } | null;
  limits: { maxBytes: number; maxPixels: number } | null;
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const bool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
const obj = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function offline(code: VisionStateCode, reason: string, latencyMs: number | null): VisionReadiness {
  return {
    code,
    reachable: false,
    ready: false,
    reason,
    version: null,
    contractVersion: null,
    latencyMs,
    referenceIndex: null,
    providers: null,
    photoReader: null,
    limits: null,
  };
}

function parseIndex(raw: unknown, withSignature: { value: number }): ReferenceIndexStatus | null {
  const index = obj(raw);
  if (!index) return null;
  const cards = num(index.cards);
  withSignature.value += num(index.withImageSignature) ?? 0;
  return {
    ready: index.ready === true,
    cards,
    version: str(index.version),
    builtAt: str(index.builtAt),
    complete: bool(index.complete),
  };
}

export function parseVisionReadiness(
  body: Record<string, unknown>,
  latencyMs: number
): VisionReadiness {
  const vision = obj(body.vision);
  if (!vision || typeof vision.ready !== 'boolean') {
    return offline(
      'bad_response',
      'The vision service answered, but not with a readiness report. It may be an older version.',
      latencyMs
    );
  }
  const signatures = { value: 0 };
  const indexes = obj(body.referenceIndex) ?? {};
  const referenceIndex = {
    pokemon: parseIndex(indexes.pokemon, signatures),
    onepiece: parseIndex(indexes.onepiece, signatures),
  };
  const rawProviders = obj(body.inference)?.providers;
  const providers: InferenceProviderStatus[] = Array.isArray(rawProviders)
    ? rawProviders
        .map(obj)
        .filter((p): p is Record<string, unknown> => p !== null && str(p.id) !== null)
        .map((p) => ({
          id: str(p.id) as string,
          kind: str(p.kind) ?? 'unknown',
          ready: p.ready === true,
          version: str(p.version),
          reason: str(p.reason),
          mode: str(p.mode),
          experimental: bool(p.experimental),
        }))
    : [];
  const ocr = obj(obj(body.identification)?.ocr);
  const photoReader =
    ocr?.ready === true || signatures.value > 0
      ? { ready: true, reason: null }
      : {
          ready: false,
          reason: str(ocr?.reason) ?? 'This build cannot read a card from a photo alone.',
        };
  const limits = obj(body.limits);
  const maxBytes = num(limits?.maxBytes);
  const maxPixels = num(limits?.maxPixels);

  return {
    code: vision.ready ? 'ok' : 'not_ready',
    reachable: true,
    ready: vision.ready,
    reason: str(vision.reason),
    version: str(body.version),
    contractVersion: num(body.contractVersion),
    latencyMs,
    referenceIndex,
    providers,
    photoReader,
    limits: maxBytes && maxPixels ? { maxBytes, maxPixels } : null,
  };
}

export async function fetchVisionReadiness(
  config: VisionConfig,
  deps: { fetchImpl?: VisionFetch; now?: () => number; timeoutMs?: number } = {}
): Promise<VisionReadiness> {
  const now = deps.now ?? Date.now;
  const started = now();
  const outcome = await callVision(config, '/readiness', {
    method: 'GET',
    timeoutMs: deps.timeoutMs ?? 4_000,
    fetchImpl: deps.fetchImpl,
  });
  const latencyMs = Math.max(0, now() - started);
  switch (outcome.kind) {
    case 'ok':
      return parseVisionReadiness(outcome.body, latencyMs);
    case 'not_configured':
      return offline(
        'not_configured',
        'No vision service address is configured on the server.',
        null
      );
    case 'unreachable':
      return offline('unreachable', 'The vision service is not running.', latencyMs);
    case 'timeout':
      return offline('timeout', 'The vision service did not answer in time.', latencyMs);
    case 'interrupted':
      return offline('unreachable', 'The connection to the vision service dropped.', latencyMs);
    case 'rejected':
    case 'bad_response':
      return offline(
        'bad_response',
        'The vision service answered, but not with a readiness report. It may be an older version.',
        latencyMs
      );
  }
}

// ── What the app can do right now ────────────────────────────────────────────

export type CapabilityCode =
  | 'ok'
  | 'vision_offline'
  | 'vision_not_ready'
  | 'no_reference_index'
  | 'reference_index_partial'
  | 'no_photo_reader'
  | 'no_provider';

export interface Capability {
  ready: boolean;
  code: CapabilityCode;
  reason: string | null;
}

const GAME_NAME: Record<VisionGame, string> = { pokemon: 'Pokémon', onepiece: 'One Piece' };

export function identifyCapability(vision: VisionReadiness, game: VisionGame): Capability {
  if (!vision.reachable || !vision.referenceIndex) {
    return { ready: false, code: 'vision_offline', reason: vision.reason };
  }
  const index = vision.referenceIndex[game];
  if (!index || !index.cards) {
    return {
      ready: false,
      code: 'no_reference_index',
      reason: `No ${GAME_NAME[game]} reference cards have been indexed on the server yet.`,
    };
  }
  // The service refuses any photo while its image pipeline is down, for
  // identification as much as for grading.
  if (!vision.ready) {
    return {
      ready: false,
      code: 'vision_not_ready',
      reason: vision.reason ?? 'The image pipeline on the server is not ready.',
    };
  }
  if (!vision.photoReader?.ready) {
    return {
      ready: false,
      code: 'no_photo_reader',
      reason: vision.photoReader?.reason ?? 'This build cannot read a card from a photo alone.',
    };
  }
  if (index.complete === false || !index.ready) {
    return {
      ready: true,
      code: 'reference_index_partial',
      reason: `Only part of the ${GAME_NAME[game]} catalog is indexed (${index.cards.toLocaleString('en-US')} cards), so some cards will not be found.`,
    };
  }
  return { ready: true, code: 'ok', reason: null };
}

export function gradeCapability(vision: VisionReadiness): Capability {
  if (!vision.reachable) return { ready: false, code: 'vision_offline', reason: vision.reason };
  if (!vision.ready) {
    return {
      ready: false,
      code: 'vision_not_ready',
      reason: vision.reason ?? 'The image pipeline on the server is not ready.',
    };
  }
  if (!vision.providers?.some((provider) => provider.ready)) {
    return {
      ready: false,
      code: 'no_provider',
      reason: 'No grading model is loaded on the server.',
    };
  }
  return { ready: true, code: 'ok', reason: null };
}
