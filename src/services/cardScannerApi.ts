/**
 * Card identification and service readiness.
 *
 * Like grading, this talks only to the app's own API. There is no direct
 * address for the vision service in the browser bundle.
 */
import axios from 'axios';
import { buildApiUrl } from '../config/env';
import { checkOperation, errorFromBody, toVisionError, VisionRequestError } from './gradingService';

export type VisionGame = 'pokemon' | 'onepiece';

const client = axios.create({ withCredentials: true, timeout: 45_000 });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

// ── Readiness ────────────────────────────────────────────────────────────────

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

export interface ReferenceIndexStatus {
  ready: boolean;
  cards: number | null;
  version: string | null;
  builtAt: string | null;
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

/** What the API reports about itself and the services behind it, each on its own line. */
export interface ReadinessReport {
  checkedAt: string;
  api: { ready: true; version: string | null };
  vision: {
    ready: boolean;
    code: 'ok' | 'not_configured' | 'unreachable' | 'timeout' | 'bad_response' | 'not_ready';
    reason: string | null;
    version: string | null;
    latencyMs: number | null;
  };
  /** null when unknown because the vision service did not answer. */
  referenceIndex: Record<VisionGame, ReferenceIndexStatus | null> | null;
  inference: { providers: InferenceProviderStatus[] } | null;
  photoReader: { ready: boolean; reason: string | null } | null;
  phoneCapture: {
    ready: boolean;
    reason: string | null;
    ttlSeconds: number;
    limits: { maxBytes: number; maxPixels: number };
  };
  limits: { maxBytes: number; maxPixels: number };
  capabilities: {
    identify: Record<VisionGame, Capability>;
    grade: Capability;
  };
  diagnostics: {
    visionAddress: 'configured' | 'default-local' | 'not-configured';
    contractVersion: number | null;
    isolated: boolean;
  };
}

export type ReadinessResult =
  | { api: 'ok'; report: ReadinessReport }
  /** The app's own API did not answer: nothing behind it can be known. */
  | { api: 'unreachable'; status: number | null };

function parseCapability(raw: unknown): Capability {
  const c = isRecord(raw) ? raw : {};
  return {
    ready: c.ready === true,
    code: (text(c.code) as CapabilityCode | null) ?? 'vision_offline',
    reason: text(c.reason),
  };
}

function parseIndex(raw: unknown): ReferenceIndexStatus | null {
  if (!isRecord(raw)) return null;
  return {
    ready: raw.ready === true,
    cards: finite(raw.cards),
    version: text(raw.version),
    builtAt: text(raw.builtAt),
    complete: typeof raw.complete === 'boolean' ? raw.complete : null,
  };
}

/** Read a readiness payload defensively: anything missing is "not ready" or unknown, never assumed. */
export function parseReadiness(input: unknown): ReadinessReport | null {
  if (!isRecord(input) || !isRecord(input.vision) || !isRecord(input.capabilities)) return null;
  const vision = input.vision;
  const caps = input.capabilities;
  const identify = isRecord(caps.identify) ? caps.identify : {};
  const indexes = isRecord(input.referenceIndex) ? input.referenceIndex : null;
  const providers = isRecord(input.inference) ? input.inference.providers : null;
  const capture = isRecord(input.phoneCapture) ? input.phoneCapture : {};
  const limits = (raw: unknown) => {
    const l = isRecord(raw) ? raw : {};
    return {
      maxBytes: finite(l.maxBytes) ?? 8 * 1024 * 1024,
      maxPixels: finite(l.maxPixels) ?? 24_000_000,
    };
  };
  const diagnostics = isRecord(input.diagnostics) ? input.diagnostics : {};
  const reader = isRecord(input.photoReader) ? input.photoReader : null;
  const codes = ['ok', 'not_configured', 'unreachable', 'timeout', 'bad_response', 'not_ready'];
  const addresses = ['configured', 'default-local', 'not-configured'];

  return {
    checkedAt: text(input.checkedAt) ?? '',
    api: { ready: true, version: text(isRecord(input.api) ? input.api.version : null) },
    vision: {
      ready: vision.ready === true,
      code: (codes.includes(String(vision.code))
        ? vision.code
        : 'unreachable') as ReadinessReport['vision']['code'],
      reason: text(vision.reason),
      version: text(vision.version),
      latencyMs: finite(vision.latencyMs),
    },
    referenceIndex: indexes
      ? { pokemon: parseIndex(indexes.pokemon), onepiece: parseIndex(indexes.onepiece) }
      : null,
    inference: Array.isArray(providers)
      ? {
          providers: providers.filter(isRecord).map((p) => ({
            id: text(p.id) ?? 'unknown',
            kind: text(p.kind) ?? 'unknown',
            ready: p.ready === true,
            version: text(p.version),
            reason: text(p.reason),
            mode: text(p.mode),
            experimental: typeof p.experimental === 'boolean' ? p.experimental : null,
          })),
        }
      : null,
    photoReader: reader ? { ready: reader.ready === true, reason: text(reader.reason) } : null,
    phoneCapture: {
      ready: capture.ready === true,
      reason: text(capture.reason),
      ttlSeconds: finite(capture.ttlSeconds) ?? 600,
      limits: limits(capture.limits),
    },
    limits: limits(input.limits),
    capabilities: {
      identify: {
        pokemon: parseCapability(identify.pokemon),
        onepiece: parseCapability(identify.onepiece),
      },
      grade: parseCapability(caps.grade),
    },
    diagnostics: {
      visionAddress: (addresses.includes(String(diagnostics.visionAddress))
        ? diagnostics.visionAddress
        : 'not-configured') as ReadinessReport['diagnostics']['visionAddress'],
      contractVersion: finite(diagnostics.contractVersion),
      isolated: diagnostics.isolated === true,
    },
  };
}

/** One readiness check, used by both the scanner and the grading page. */
export async function fetchReadiness(): Promise<ReadinessResult> {
  try {
    const res = await client.get(buildApiUrl('/api/grading/readiness'), { timeout: 8_000 });
    const report = parseReadiness(res.data?.data);
    return report ? { api: 'ok', report } : { api: 'unreachable', status: res.status };
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status ?? null;
    return { api: 'unreachable', status };
  }
}

// ── Identification ───────────────────────────────────────────────────────────

export interface IdentifyEvidence {
  kind: string;
  matched: boolean;
  detail: string;
}

/** One print the photo or the typed details could be. */
export interface IdentifyCandidate {
  cardId: string;
  game: VisionGame;
  name: string;
  setCode: string | null;
  setName: string | null;
  number: string | null;
  denominator: string | null;
  language: string | null;
  rarity: string | null;
  /** 0-1 match strength, or null when the service gave none. */
  score: number | null;
  evidence: IdentifyEvidence[];
}

export interface Identification {
  /** matched: one print clearly ahead. ambiguous: several plausible. unknown: none supported. */
  status: 'matched' | 'ambiguous' | 'unknown';
  reason: string | null;
  /** Always true: the collector confirms the print before a price is attached. */
  requiresConfirmation: true;
  game: VisionGame;
  candidates: IdentifyCandidate[];
}

export interface IdentifyHints {
  number?: string;
  denominator?: string;
  setCode?: string;
  name?: string;
  language?: string;
}

export function parseIdentification(input: unknown, game: VisionGame): Identification {
  const raw = isRecord(input) ? input : {};
  const candidates: IdentifyCandidate[] = (Array.isArray(raw.candidates) ? raw.candidates : [])
    .filter(isRecord)
    .flatMap((c) => {
      const cardId = text(c.cardId);
      const name = text(c.name);
      if (!cardId || !name) return [];
      return [
        {
          cardId,
          game: c.game === 'onepiece' ? 'onepiece' : c.game === 'pokemon' ? 'pokemon' : game,
          name,
          setCode: text(c.setCode),
          setName: text(c.setName),
          number: text(c.number),
          denominator: text(c.denominator),
          language: text(c.language),
          rarity: text(c.rarity),
          score: finite(c.score),
          evidence: (Array.isArray(c.evidence) ? c.evidence : []).filter(isRecord).map((e) => ({
            kind: text(e.kind) ?? 'other',
            matched: e.matched === true,
            detail: text(e.detail) ?? '',
          })),
        },
      ];
    });
  const claimed = raw.status === 'matched' || raw.status === 'ambiguous' ? raw.status : 'unknown';
  return {
    status: candidates.length === 0 ? 'unknown' : claimed,
    reason: text(raw.reason),
    requiresConfirmation: true,
    game,
    candidates,
  };
}

/**
 * Ask which print this is, from a photo (data URL), typed details, or both.
 * Throws a {@link VisionRequestError}. Reuse `operationId` to retry.
 */
export async function identifyCard(input: {
  operationId: string;
  game: VisionGame;
  image?: string;
  hints?: IdentifyHints;
  limit?: number;
}): Promise<Identification> {
  try {
    const res = await client.post(
      buildApiUrl('/api/grading/identify'),
      { image: input.image, game: input.game, hints: input.hints, limit: input.limit },
      { headers: { 'X-Operation-Id': input.operationId } }
    );
    const data = res.data?.data;
    if (!isRecord(data) || !isRecord(data.identification)) {
      throw new VisionRequestError({
        code: 'vision_bad_response',
        message: 'The photo service gave an answer this app could not read.',
        operationId: input.operationId,
      });
    }
    return parseIdentification(data.identification, input.game);
  } catch (error) {
    throw toVisionError(error, input.operationId);
  }
}

/** Run an interrupted identification again from the photo the server kept. */
export async function resumeIdentify(
  operationId: string,
  game: VisionGame
): Promise<Identification> {
  try {
    const res = await client.post(buildApiUrl(`/api/grading/operations/${operationId}/resume`));
    const data = res.data?.data;
    if (!isRecord(data) || !isRecord(data.identification)) {
      throw new VisionRequestError({
        code: 'vision_bad_response',
        message: 'The photo service gave an answer this app could not read.',
        operationId,
      });
    }
    return parseIdentification(data.identification, game);
  } catch (error) {
    throw toVisionError(error, operationId);
  }
}

export type IdentifyRecovery =
  | { outcome: 'done'; value: Identification }
  | { outcome: 'failed'; error: VisionRequestError }
  | { outcome: 'running' }
  | { outcome: 'resumable'; error: VisionRequestError }
  | { outcome: 'not-received' }
  | { outcome: 'unreachable' };

/** After a lost answer: ask what became of an identification. Uploads nothing. */
export async function recoverIdentify(
  operationId: string,
  game: VisionGame
): Promise<IdentifyRecovery> {
  let status: Awaited<ReturnType<typeof checkOperation>>;
  try {
    status = await checkOperation(operationId);
  } catch {
    return { outcome: 'unreachable' };
  }
  const body = isRecord(status.response) ? status.response : {};
  const data = isRecord(body.data) ? body.data : {};
  switch (status.state) {
    case 'done':
      return isRecord(data.identification)
        ? { outcome: 'done', value: parseIdentification(data.identification, game) }
        : { outcome: 'not-received' };
    case 'failed':
      return { outcome: 'failed', error: errorFromBody(status.response, null, operationId) };
    case 'running':
      return { outcome: 'running' };
    case 'interrupted':
      return {
        outcome: 'resumable',
        error: errorFromBody(
          { ...(isRecord(status.problem) ? status.problem : {}), resumable: true },
          null,
          operationId
        ),
      };
    default:
      return { outcome: 'not-received' };
  }
}
