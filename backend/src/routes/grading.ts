/**
 * Card identification and photo grade estimates.
 *
 * The browser talks to these routes only. They forward to the vision service
 * (card-scanner-backend, see its CONTRACT.md) at the address configured on the
 * server, so a hosted page never reaches for a visitor's own machine.
 *
 *   GET  /readiness                what works right now, reported separately
 *   POST /identify                 photo and/or typed hints -> candidate prints
 *   POST /analyze                  front (+ back) photo -> stored estimate
 *   GET  /operations/:id           did that operation finish? (no upload)
 *   POST /operations/:id/resume    run an interrupted operation again from the
 *                                  photos the server still holds (no upload)
 *   GET  /history, /reports/:id    the signed-in collector's estimates
 *   POST /reports/:id/reviews      own call, dispute or confirmed identity,
 *                                  stored beside the model output
 */
import { createHash, randomUUID } from 'crypto';
import { NextFunction, Response, Router } from 'express';
import type { Database } from 'sqlite3';
import { z } from 'zod';
import { getDb } from '../db/database';
import {
  AXIS_NAMES,
  GradingHistoryEntry,
  GradingReportRow,
  GradingResultRow,
  GradingReviewRow,
  INSERT_GRADING_REPORT_SQL,
  gradingReportParams,
  legacyRowToHistoryEntry,
  reportRowToDto,
  reportRowToHistoryEntry,
  rowToGradingResult,
  summarizeReviews,
} from '../db/gradingSchema';
import { authenticate, AuthRequest, optionalAuth } from '../middleware/auth';
import {
  CaptureSessionStore,
  captureStorageStatus,
  getCaptureSessionStore,
} from '../services/captureSessionStore';
import {
  decodeImagePayload,
  ImageLimits,
  ImageRejection,
  sanitizeImage,
  SanitizedImage,
  toDataUrl,
} from '../services/vision/imageSanitizer';
import {
  OperationEntry,
  OperationKind,
  OperationLedger,
  OperationResponse,
} from '../services/vision/operationLedger';
import {
  callVision,
  fetchVisionReadiness,
  gradeCapability,
  identifyCapability,
  resolveVisionConfig,
  VisionCallOutcome,
  VisionConfig,
  VisionFetch,
  VisionReadiness,
} from '../services/vision/visionClient';
import { isIsolatedEnv } from '../isolated/isolation';
import { logger } from '../utils/logger';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Per-photo caps applied here before anything is forwarded or stored. */
export const GRADING_IMAGE_LIMITS: ImageLimits = {
  maxBytes: 8 * 1024 * 1024,
  maxPixels: 24_000_000,
};
const THUMB_MAX_CHARS = 40_000;
const READINESS_TTL_MS = 3_000;
const OPERATION_CONFLICT = 'This operation id was already used for a different request.';

export interface GradingRouterDeps {
  db: () => Database;
  visionConfig: () => VisionConfig;
  fetchImpl?: VisionFetch;
  now: () => number;
  newId: () => string;
  captureStore: () => CaptureSessionStore;
  ledger: OperationLedger<OperationPayload>;
  timeouts: { identifyMs: number; gradeMs: number; readinessMs: number };
  apiVersion: string | null;
}

interface IdentifyPayload {
  kind: 'identify';
  game: 'pokemon' | 'onepiece';
  body: Record<string, unknown>;
}

interface GradePayload {
  kind: 'grade';
  game: 'pokemon' | 'onepiece';
  body: Record<string, unknown>;
  front: SanitizedImage;
  back: SanitizedImage | null;
  thumb: string | null;
  userId: string | null;
  cardId: string | null;
  cardName: string | null;
  cardConfirmed: boolean;
}

export type OperationPayload = IdentifyPayload | GradePayload;

const gameSchema = z.enum(['pokemon', 'onepiece']);
const shortText = z.string().trim().min(1).max(120);

const identifySchema = z.object({
  image: z.string().min(1).optional(),
  game: gameSchema.default('pokemon'),
  hints: z
    .object({
      number: shortText.optional(),
      denominator: shortText.optional(),
      setCode: shortText.optional(),
      name: shortText.optional(),
      language: shortText.optional(),
    })
    .optional(),
  limit: z.number().int().min(1).max(10).optional(),
});

const analyzeSchema = z.object({
  image: z.string().min(1),
  backImage: z.string().min(1).optional(),
  thumb: z.string().max(THUMB_MAX_CHARS).optional(),
  cardId: z.string().trim().min(1).max(200).optional(),
  cardName: z.string().trim().min(1).max(300).optional(),
  cardConfirmed: z.boolean().optional(),
  game: gameSchema.default('pokemon'),
  extraFrames: z
    .array(z.object({ role: z.string().min(1).max(40), image: z.string().min(1) }))
    .max(8)
    .optional(),
  scanMode: z.enum(['quick', 'precision']).optional(),
});

const halfStep = z
  .number()
  .min(1)
  .max(10)
  .refine((value) => Number.isInteger(value * 2), 'Use whole or half grades from 1 to 10.');

const reviewSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('override'),
    axis: z.enum(['overall', 'centering', 'corners', 'edges', 'surface']),
    /** null withdraws an earlier own call. */
    value: halfStep.nullable(),
    note: z.string().trim().max(500).optional(),
  }),
  z.object({
    kind: z.enum(['dispute', 'confirm']),
    axis: z.enum(['centering', 'corners', 'edges', 'surface']).optional(),
    claimId: z.string().trim().min(1).max(120).optional(),
    label: z.string().trim().min(1).max(300),
    reason: z.enum(['print', 'foil', 'glare', 'shadow', 'other']).optional(),
    note: z.string().trim().max(500).optional(),
  }),
  z.object({
    kind: z.literal('identity'),
    cardId: z.string().trim().min(1).max(200),
    cardName: z.string().trim().min(1).max(300),
  }),
]);

const feedbackSchema = z.object({
  gradingId: z.string().optional(),
  cardId: z.string().optional(),
  cardName: z.string().optional(),
  finishType: z.string().optional(),
  predictedDefect: z.string().min(1),
  predictedCategory: z.string().optional(),
  modelConfidence: z.number().min(0).max(1).optional(),
  verdict: z.enum(['looks-right', 'not-damage']),
  reason: z.enum(['print', 'foil', 'glare', 'shadow', 'other']).optional(),
  location: z
    .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
    .optional(),
});

// ── Small helpers ────────────────────────────────────────────────────────────

const dbRun = (db: Database, sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, params, (err) => (err ? reject(err) : resolve()));
  });
const dbGet = <T>(db: Database, sql: string, params: unknown[] = []): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row as T | undefined)));
  });
const dbAll = <T>(db: Database, sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows as T[]) || [])));
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function problem(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
): OperationResponse {
  return { status, body: { success: false, code, error: message, ...extra } };
}

function invalidRequest(error: z.ZodError): OperationResponse {
  const first = error.errors[0];
  return problem(400, 'invalid_request', first?.message || 'The request was not understood.', {
    detail: { field: first?.path.join('.') || null },
  });
}

function imageProblem(error: ImageRejection, side: string): OperationResponse {
  return problem(error.status, error.code, error.message, { detail: error.detail, side });
}

/** A vision outcome that is not a usable answer, as the browser should see it. */
function visionProblem(outcome: Exclude<VisionCallOutcome, { kind: 'ok' }>): {
  response: OperationResponse;
  /** False when the same request may succeed later without changing anything. */
  definite: boolean;
} {
  switch (outcome.kind) {
    case 'not_configured':
    case 'unreachable':
      return {
        definite: false,
        response: problem(503, 'vision_unavailable', 'Photo recognition is offline right now.'),
      };
    case 'timeout':
    case 'interrupted':
      return {
        definite: false,
        response: problem(
          504,
          'vision_timeout',
          'The photo service did not answer in time. It may still be working.',
          { ambiguous: true }
        ),
      };
    case 'bad_response':
      return {
        definite: false,
        response: problem(
          502,
          'vision_bad_response',
          'The photo service gave an answer this app could not read.'
        ),
      };
    case 'rejected': {
      const { body, status } = outcome;
      const code = String(body.code);
      const message =
        typeof body.error === 'string' ? body.error : 'The photo service refused the request.';
      const extra: Record<string, unknown> = {};
      for (const key of [
        'detail',
        'correction',
        'quality',
        'retakeRecommended',
        'missing',
        'fallback',
        'retryAfterMs',
      ]) {
        if (body[key] !== undefined && body[key] !== null) extra[key] = body[key];
      }
      // Nothing was computed or stored for these: the same photos can be tried again.
      const transient = status >= 500 || code === 'not_ready' || code === 'operation_in_progress';
      return { definite: !transient, response: problem(status, code, message, extra) };
    }
  }
}

/**
 * Which engine produced the scores, for the record. The service names every
 * model it ran under `grading.models`; only the ones in `active` mode changed a
 * score, so those are the engine. Shadow models are not credited.
 */
function engineVersionOf(
  body: Record<string, unknown>,
  grading: Record<string, unknown>
): string | null {
  const active = (Array.isArray(grading.models) ? grading.models : [])
    .filter(isRecord)
    .filter((model) => model.mode === 'active' && typeof model.id === 'string' && model.id)
    .map((model) =>
      typeof model.version === 'string' && model.version
        ? `${model.id}@${model.version}`
        : String(model.id)
    );
  if (active.length > 0) return active.join(', ');
  return typeof body.version === 'string' && body.version.trim() ? body.version.trim() : null;
}

function fingerprintOf(parts: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function operationIdOf(req: AuthRequest): string | OperationResponse {
  const header = req.get('x-operation-id');
  if (!header) {
    return problem(
      400,
      'operation_id_required',
      'This page is out of date. Reload it and try again.'
    );
  }
  if (!UUID.test(header)) {
    return problem(400, 'operation_id_invalid', 'The operation id must be a UUID.');
  }
  return header.toLowerCase();
}

const userIdOf = (req: AuthRequest): string | null => (req.user ? String(req.user.id) : null);

function normalizeIdentification(
  body: Record<string, unknown>,
  game: string
): Record<string, unknown> {
  const raw = isRecord(body.identification) ? body.identification : {};
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null;
  const candidates = (Array.isArray(raw.candidates) ? raw.candidates : [])
    .filter(isRecord)
    .filter((c) => text(c.cardId) && text(c.name))
    .map((c) => ({
      cardId: text(c.cardId),
      game: text(c.game) ?? game,
      name: text(c.name),
      setCode: text(c.setCode),
      setName: text(c.setName),
      number: text(c.number),
      denominator: text(c.denominator),
      language: text(c.language),
      rarity: text(c.rarity),
      score: typeof c.score === 'number' && Number.isFinite(c.score) ? c.score : null,
      evidence: (Array.isArray(c.evidence) ? c.evidence : []).filter(isRecord).map((e) => ({
        kind: text(e.kind) ?? 'other',
        matched: e.matched === true,
        detail: text(e.detail) ?? '',
      })),
    }));
  const claimed = raw.status === 'matched' || raw.status === 'ambiguous' ? raw.status : 'unknown';
  // A match with nothing to show is not a match.
  const status = candidates.length === 0 ? 'unknown' : claimed;
  return {
    status,
    reason: text(raw.reason),
    // The collector always confirms the print. A price is attached only after that.
    requiresConfirmation: true,
    game,
    read: isRecord(raw.read) ? raw.read : null,
    candidates,
    index: isRecord(raw.index) ? raw.index : null,
  };
}

// ── Router ───────────────────────────────────────────────────────────────────

export function createGradingRouter(overrides: Partial<GradingRouterDeps> = {}): Router {
  const now = overrides.now ?? Date.now;
  const deps: GradingRouterDeps = {
    db: getDb,
    visionConfig: () => resolveVisionConfig(),
    now,
    newId: () => randomUUID().replace(/-/g, '').slice(0, 16),
    captureStore: getCaptureSessionStore,
    ledger: new OperationLedger<OperationPayload>({ now }),
    timeouts: { identifyMs: 30_000, gradeMs: 90_000, readinessMs: 4_000 },
    apiVersion: process.env.npm_package_version ?? null,
    ...overrides,
  };
  const router = Router();
  let readinessCache: { at: number; value: VisionReadiness } | null = null;

  async function visionReadiness(): Promise<VisionReadiness> {
    const at = deps.now();
    if (readinessCache && at - readinessCache.at < READINESS_TTL_MS) return readinessCache.value;
    const value = await fetchVisionReadiness(deps.visionConfig(), {
      fetchImpl: deps.fetchImpl,
      now: deps.now,
      timeoutMs: deps.timeouts.readinessMs,
    });
    readinessCache = { at, value };
    return value;
  }

  const send = (res: Response, response: OperationResponse, extra: Record<string, unknown> = {}) =>
    res.status(response.status).json({ ...response.body, ...extra });

  const wrap =
    (handler: (req: AuthRequest, res: Response) => Promise<unknown>) =>
    (req: AuthRequest, res: Response, next: NextFunction) => {
      handler(req, res).catch((error: Error) => {
        logger.error('Grading route failed', { path: req.path, error: error?.message });
        if (res.headersSent) return next(error);
        res.status(500).json({
          success: false,
          code: 'internal_error',
          error: 'Something went wrong on the server. Nothing was saved.',
        });
      });
    };

  async function reviewsFor(ids: string[]): Promise<Map<string, GradingReviewRow[]>> {
    const grouped = new Map<string, GradingReviewRow[]>();
    if (ids.length === 0) return grouped;
    const rows = await dbAll<GradingReviewRow>(
      deps.db(),
      `SELECT * FROM grading_report_reviews
        WHERE report_id IN (${ids.map(() => '?').join(',')})
        ORDER BY created_at, id`,
      ids
    );
    for (const row of rows) {
      const list = grouped.get(row.report_id) ?? [];
      list.push(row);
      grouped.set(row.report_id, list);
    }
    return grouped;
  }

  async function loadReport(where: 'id' | 'operation_id', value: string) {
    const row = await dbGet<GradingReportRow>(
      deps.db(),
      `SELECT * FROM grading_reports WHERE ${where} = ?`,
      [value]
    );
    if (!row) return null;
    const reviews = (await reviewsFor([row.id])).get(row.id) ?? [];
    return { row, dto: reportRowToDto(row, reviews) };
  }

  /** Owner by account, or (for a guest's estimate) by holding its operation id. */
  function mayAccess(
    row: { user_id: string | null; operation_id: string | null },
    req: AuthRequest
  ): boolean {
    if (row.user_id != null) return userIdOf(req) === row.user_id;
    const held = req.get('x-operation-id');
    return Boolean(held && row.operation_id && held.toLowerCase() === row.operation_id);
  }

  /**
   * An operation the ledger still remembers answers only the account that
   * started it (anyone holding the id, for a guest's), as a stored report does.
   */
  function ownedEntry(
    entry: OperationEntry<OperationPayload> | undefined,
    req: AuthRequest
  ): OperationEntry<OperationPayload> | undefined {
    if (!entry) return undefined;
    return entry.owner == null || userIdOf(req) === entry.owner ? entry : undefined;
  }

  // ── Executing an operation ─────────────────────────────────────────────────

  async function executeIdentify(id: string, payload: IdentifyPayload) {
    const outcome = await callVision(deps.visionConfig(), '/api/identify', {
      body: payload.body,
      operationId: id,
      timeoutMs: deps.timeouts.identifyMs,
      fetchImpl: deps.fetchImpl,
    });
    if (outcome.kind !== 'ok') return visionProblem(outcome);
    return {
      definite: true,
      response: {
        status: 200,
        body: {
          success: true,
          data: {
            operationId: id,
            identification: normalizeIdentification(outcome.body, payload.game),
          },
        },
      },
    };
  }

  async function executeGrade(id: string, payload: GradePayload, fingerprint: string) {
    const outcome = await callVision(deps.visionConfig(), '/api/grade-card', {
      body: payload.body,
      operationId: id,
      timeoutMs: deps.timeouts.gradeMs,
      fetchImpl: deps.fetchImpl,
    });
    if (outcome.kind !== 'ok') return visionProblem(outcome);
    const grading = outcome.body.grading;
    if (!isRecord(grading)) {
      return visionProblem({
        kind: 'bad_response',
        status: outcome.status,
        detail: 'no grading object',
      });
    }

    // Photos are stored once, in their own columns, not inside the model output.
    const { imageUrl, backImageUrl, ...engineOutput } = grading;
    const dataUrl = (value: unknown): string | null =>
      typeof value === 'string' && value.startsWith('data:image/') ? value : null;
    const reportId = `grade-${deps.newId()}`;
    const createdAt = new Date(deps.now()).toISOString();
    const db = deps.db();
    await dbRun(
      db,
      INSERT_GRADING_REPORT_SQL,
      gradingReportParams({
        id: reportId,
        operationId: id,
        requestHash: fingerprint,
        userId: payload.userId,
        cardId: payload.cardId,
        cardName: payload.cardName,
        game: payload.game,
        engineOutput,
        frontImage: dataUrl(imageUrl) ?? toDataUrl(payload.front),
        backImage: dataUrl(backImageUrl) ?? (payload.back ? toDataUrl(payload.back) : null),
        thumb: payload.thumb,
        engineVersion: engineVersionOf(outcome.body, grading),
        createdAt,
      })
    );
    if (payload.cardConfirmed && payload.cardId && payload.cardName) {
      await dbRun(
        db,
        `INSERT INTO grading_report_reviews (id, report_id, user_id, kind, card_id, card_name, created_at)
         VALUES (?, ?, ?, 'identity', ?, ?, ?)`,
        [
          `rev-${deps.newId()}`,
          reportId,
          payload.userId,
          payload.cardId,
          payload.cardName,
          createdAt,
        ]
      );
    }
    // The stored row is the answer; the ledger only needs to know it settled.
    return { definite: true, response: { status: 200, body: { stored: reportId } }, reportId };
  }

  async function gradeResponse(reportId: string, replayed: boolean): Promise<OperationResponse> {
    const report = await loadReport('id', reportId);
    if (!report) return problem(500, 'internal_error', 'The estimate was not saved. Try again.');
    return {
      status: 200,
      body: {
        success: true,
        data: { operationId: report.row.operation_id, replayed, grading: report.dto },
      },
    };
  }

  async function resolveStored(
    response: OperationResponse,
    replayed: boolean
  ): Promise<OperationResponse> {
    if (typeof response.body.stored === 'string')
      return gradeResponse(response.body.stored, replayed);
    if (!replayed || !isRecord(response.body.data)) return response;
    return {
      ...response,
      body: { ...response.body, data: { ...response.body.data, replayed: true } },
    };
  }

  /** The stored estimate for this operation id, if a previous run (or process) saved one. */
  async function storedGrade(id: string, fingerprint: string): Promise<OperationResponse | null> {
    const stored = await dbGet<{ id: string; request_hash: string | null }>(
      deps.db(),
      'SELECT id, request_hash FROM grading_reports WHERE operation_id = ?',
      [id]
    );
    if (!stored) return null;
    if (stored.request_hash && stored.request_hash !== fingerprint) {
      return problem(409, 'operation_id_conflict', OPERATION_CONFLICT, { operationId: id });
    }
    return { status: 200, body: { stored: stored.id, replayed: true } };
  }

  async function run(
    id: string,
    kind: OperationKind,
    fingerprint: string,
    payload: OperationPayload,
    owner: string | null
  ): Promise<OperationResponse> {
    const existing = deps.ledger.get(id);
    if (existing) {
      if (existing.kind !== kind || existing.fingerprint !== fingerprint) {
        return problem(409, 'operation_id_conflict', OPERATION_CONFLICT, { operationId: id });
      }
      if (existing.state === 'running') return resolveStored(await existing.promise, true);
      if (existing.state === 'settled') return resolveStored(existing.response, true);
      // interrupted: fall through and run it again with the same id.
    }

    // Registered before the first await, so a simultaneous repeat joins this run
    // instead of starting its own.
    const promise = (async (): Promise<OperationResponse> => {
      try {
        if (payload.kind === 'grade' && !existing) {
          const stored = await storedGrade(id, fingerprint);
          if (stored) {
            deps.ledger.settle(id, stored);
            return stored;
          }
        }
        const result =
          payload.kind === 'grade'
            ? await executeGrade(id, payload, fingerprint)
            : await executeIdentify(id, payload);
        if (result.definite) {
          // A refusal is final for these photos: a retake is a new operation.
          const response =
            result.response.status >= 400
              ? {
                  ...result.response,
                  body: { ...result.response.body, operationId: id, resumable: false },
                }
              : result.response;
          deps.ledger.settle(id, response);
          return response;
        }
        // The server keeps the request so it can be run again without a new upload.
        const response = {
          ...result.response,
          body: { ...result.response.body, operationId: id, resumable: true },
        };
        deps.ledger.interrupt(id, response, payload);
        return response;
      } catch (error) {
        deps.ledger.forget(id);
        throw error;
      }
    })();
    deps.ledger.begin(id, kind, fingerprint, promise, owner);
    const response = await promise;
    return resolveStored(response, response.body.replayed === true);
  }

  // ── Readiness ──────────────────────────────────────────────────────────────

  router.get(
    '/readiness',
    wrap(async (_req, res) => {
      const vision = await visionReadiness();
      const store = deps.captureStore();
      const storage = captureStorageStatus(store);
      const config = deps.visionConfig();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        data: {
          checkedAt: new Date(deps.now()).toISOString(),
          api: { ready: true, version: deps.apiVersion },
          vision: {
            ready: vision.ready,
            code: vision.code,
            reason: vision.reason,
            version: vision.version,
            latencyMs: vision.latencyMs,
          },
          referenceIndex: vision.referenceIndex,
          inference: vision.providers ? { providers: vision.providers } : null,
          photoReader: vision.photoReader,
          phoneCapture: {
            ready: storage.ready,
            reason: storage.reason,
            ttlSeconds: Math.round(store.options.ttlMs / 1000),
            limits: store.options.limits,
          },
          limits: vision.limits
            ? {
                maxBytes: Math.min(vision.limits.maxBytes, GRADING_IMAGE_LIMITS.maxBytes),
                maxPixels: Math.min(vision.limits.maxPixels, GRADING_IMAGE_LIMITS.maxPixels),
              }
            : GRADING_IMAGE_LIMITS,
          capabilities: {
            identify: {
              pokemon: identifyCapability(vision, 'pokemon'),
              onepiece: identifyCapability(vision, 'onepiece'),
            },
            grade: gradeCapability(vision),
          },
          diagnostics: {
            visionAddress: config.address,
            contractVersion: vision.contractVersion,
            isolated: isIsolatedEnv(),
          },
        },
      });
    })
  );

  // Kept for monitors that only ask "can grading run": 200 when it can.
  router.get(
    '/health',
    wrap(async (_req, res) => {
      const capability = gradeCapability(await visionReadiness());
      res.status(capability.ready ? 200 : 503).json({
        success: capability.ready,
        ...(capability.ready
          ? { data: { status: 'ok' } }
          : { code: capability.code, error: capability.reason ?? 'Grading is not available.' }),
      });
    })
  );

  // ── Identify ───────────────────────────────────────────────────────────────

  router.post(
    '/identify',
    optionalAuth,
    wrap(async (req, res) => {
      const id = operationIdOf(req);
      if (typeof id !== 'string') return send(res, id);
      const parsed = identifySchema.safeParse(req.body ?? {});
      if (!parsed.success) return send(res, invalidRequest(parsed.error), { operationId: id });
      const { image, game, hints, limit } = parsed.data;
      if (!image && !hints) {
        return send(
          res,
          problem(400, 'image_missing', 'Send a photo of the card, or type its name or number.'),
          { operationId: id }
        );
      }
      let photo: SanitizedImage | null = null;
      if (image) {
        try {
          photo = sanitizeImage(
            decodeImagePayload(image, GRADING_IMAGE_LIMITS.maxBytes),
            GRADING_IMAGE_LIMITS
          );
        } catch (error) {
          if (error instanceof ImageRejection) {
            return send(res, imageProblem(error, 'front'), { operationId: id });
          }
          throw error;
        }
      }
      const body: Record<string, unknown> = { game };
      if (photo) body.image = toDataUrl(photo);
      if (hints) body.hints = hints;
      if (limit) body.limit = limit;
      const fingerprint = fingerprintOf({
        kind: 'identify',
        game,
        image: photo?.sha256 ?? null,
        hints,
        limit,
      });
      send(
        res,
        await run(id, 'identify', fingerprint, { kind: 'identify', game, body }, userIdOf(req))
      );
    })
  );

  // ── Grade ──────────────────────────────────────────────────────────────────

  router.post(
    '/analyze',
    optionalAuth,
    wrap(async (req, res) => {
      const id = operationIdOf(req);
      if (typeof id !== 'string') return send(res, id);
      const parsed = analyzeSchema.safeParse(req.body ?? {});
      if (!parsed.success) return send(res, invalidRequest(parsed.error), { operationId: id });
      const input = parsed.data;

      const clean = (value: string, side: string): SanitizedImage | OperationResponse => {
        try {
          return sanitizeImage(
            decodeImagePayload(value, GRADING_IMAGE_LIMITS.maxBytes),
            GRADING_IMAGE_LIMITS
          );
        } catch (error) {
          if (error instanceof ImageRejection) return imageProblem(error, side);
          throw error;
        }
      };
      const front = clean(input.image, 'front');
      if ('status' in front) return send(res, front, { operationId: id });
      const back = input.backImage ? clean(input.backImage, 'back') : null;
      if (back && 'status' in back) return send(res, back, { operationId: id });
      if (back && back.sha256 === front.sha256) {
        return send(
          res,
          problem(
            422,
            'duplicate_image',
            'The front and back are the same photo. Flip the card over and photograph the back.',
            { side: 'back' }
          ),
          { operationId: id }
        );
      }
      const extraFrames: Array<{ role: string; image: string; sha256: string }> = [];
      for (const frame of input.extraFrames ?? []) {
        const cleaned = clean(frame.image, frame.role);
        if ('status' in cleaned) return send(res, cleaned, { operationId: id });
        extraFrames.push({ role: frame.role, image: toDataUrl(cleaned), sha256: cleaned.sha256 });
      }

      const body: Record<string, unknown> = {
        image: toDataUrl(front),
        game: input.game,
        scanMode: input.scanMode ?? 'quick',
      };
      if (back) body.backImage = toDataUrl(back);
      if (input.cardId) body.cardId = input.cardId;
      if (input.cardName) body.cardName = input.cardName;
      if (extraFrames.length)
        body.extraFrames = extraFrames.map(({ role, image }) => ({ role, image }));

      const fingerprint = fingerprintOf({
        kind: 'grade',
        game: input.game,
        front: front.sha256,
        back: back?.sha256 ?? null,
        extra: extraFrames.map((frame) => [frame.role, frame.sha256]),
        scanMode: body.scanMode,
      });
      const thumb = input.thumb && input.thumb.startsWith('data:image/') ? input.thumb : null;
      const response = await run(
        id,
        'grade',
        fingerprint,
        {
          kind: 'grade',
          game: input.game,
          body,
          front,
          back,
          thumb,
          userId: userIdOf(req),
          cardId: input.cardId ?? null,
          cardName: input.cardName ?? null,
          cardConfirmed: input.cardConfirmed === true && Boolean(input.cardId && input.cardName),
        },
        userIdOf(req)
      );
      send(res, response);
    })
  );

  // ── Operations: check and resume without uploading again ───────────────────

  router.get(
    '/operations/:operationId',
    optionalAuth,
    wrap(async (req, res) => {
      const id = String(req.params.operationId).toLowerCase();
      if (!UUID.test(id))
        return send(res, problem(400, 'operation_id_invalid', 'The operation id must be a UUID.'));
      res.setHeader('Cache-Control', 'no-store');
      // Someone else's operation gets the same answer as an id never seen.
      const entry = ownedEntry(deps.ledger.get(id), req);
      if (entry?.state === 'running') {
        return res.json({
          success: true,
          data: { operationId: id, state: 'running', kind: entry.kind },
        });
      }
      if (entry?.state === 'interrupted') {
        return res.json({
          success: true,
          data: {
            operationId: id,
            state: 'interrupted',
            kind: entry.kind,
            canResume: true,
            problem: entry.response.body,
          },
        });
      }
      if (entry?.state === 'settled' && typeof entry.response.body.stored !== 'string') {
        const response = await resolveStored(entry.response, true);
        return res.json({
          success: true,
          data: {
            operationId: id,
            state: response.status < 400 ? 'done' : 'failed',
            kind: entry.kind,
            response: response.body,
          },
        });
      }
      const report = await loadReport('operation_id', id);
      if (report && (report.row.user_id == null || userIdOf(req) === report.row.user_id)) {
        return res.json({
          success: true,
          data: {
            operationId: id,
            state: 'done',
            kind: 'grade',
            response: {
              success: true,
              data: { operationId: id, replayed: true, grading: report.dto },
            },
          },
        });
      }
      // Either it never arrived, or it was too long ago to remember.
      return res.json({ success: true, data: { operationId: id, state: 'unknown' } });
    })
  );

  router.post(
    '/operations/:operationId/resume',
    optionalAuth,
    wrap(async (req, res) => {
      const id = String(req.params.operationId).toLowerCase();
      if (!UUID.test(id))
        return send(res, problem(400, 'operation_id_invalid', 'The operation id must be a UUID.'));
      const entry = ownedEntry(deps.ledger.get(id), req);
      if (!entry) {
        const report = await loadReport('operation_id', id);
        if (report && (report.row.user_id == null || userIdOf(req) === report.row.user_id)) {
          return send(res, await gradeResponse(report.row.id, true));
        }
        return send(
          res,
          problem(
            404,
            'operation_unknown',
            'The server no longer has these photos. Send them again.',
            {
              operationId: id,
              resumable: false,
            }
          )
        );
      }
      if (entry.state === 'running')
        return send(res, await resolveStored(await entry.promise, true));
      if (entry.state === 'settled') return send(res, await resolveStored(entry.response, true));
      send(res, await run(id, entry.kind, entry.fingerprint, entry.payload, entry.owner));
    })
  );

  // ── History and reports ────────────────────────────────────────────────────

  const history = wrap(async (req, res) => {
    const userId = userIdOf(req);
    // A guest's estimates stay on their device; the server never lists other people's.
    if (!userId)
      return res.json({ success: true, data: { history: [], count: 0, scope: 'device' } });
    const cardId =
      (req.params.cardId as string | undefined) ?? (req.query.cardId as string | undefined);
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '50'), 10) || 50, 1), 200);
    const db = deps.db();

    const filter = cardId ? ' AND card_id = ?' : '';
    const params = cardId ? [userId, cardId, limit] : [userId, limit];
    const reports = await dbAll<GradingReportRow & { has_back: number }>(
      db,
      `SELECT id, operation_id, request_hash, user_id, card_id, card_name, game, grade, grade_status,
              grade_reason, grade_low, grade_high, grade_label, centering_score, corners_score,
              edges_score, surface_score, axes, thumb, engine_version, created_at,
              back_image IS NOT NULL AS has_back
         FROM grading_reports
        WHERE user_id = ?${filter}
        ORDER BY created_at DESC LIMIT ?`,
      params
    );
    const reviews = await reviewsFor(reports.map((row) => row.id));
    const legacy = await dbAll<GradingResultRow>(
      db,
      `SELECT * FROM grading_results WHERE user_id = ?${filter} ORDER BY created_at DESC LIMIT ?`,
      params
    );
    const entries: GradingHistoryEntry[] = [
      ...reports.map((row) => reportRowToHistoryEntry(row, reviews.get(row.id) ?? [])),
      ...legacy.map(legacyRowToHistoryEntry),
    ]
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, limit);
    res.json({
      success: true,
      data: { history: entries, count: entries.length, scope: 'account' },
    });
  });
  router.get('/history', optionalAuth, history);
  router.get('/history/:cardId', optionalAuth, history);

  router.get(
    '/reports/:id',
    optionalAuth,
    wrap(async (req, res) => {
      const notFound = problem(404, 'report_not_found', 'That estimate was not found.');
      const report = await loadReport('id', req.params.id);
      if (report) {
        if (!mayAccess(report.row, req)) return send(res, notFound);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, data: { grading: report.dto } });
      }
      const legacy = await dbGet<GradingResultRow>(
        deps.db(),
        'SELECT * FROM grading_results WHERE id = ?',
        [req.params.id]
      );
      if (!legacy || legacy.user_id == null || legacy.user_id !== userIdOf(req)) {
        return send(res, notFound);
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, data: { grading: rowToGradingResult(legacy) } });
    })
  );

  router.post(
    '/reports/:id/reviews',
    optionalAuth,
    wrap(async (req, res) => {
      const report = await loadReport('id', req.params.id);
      if (!report || !mayAccess(report.row, req)) {
        return send(res, problem(404, 'report_not_found', 'That estimate was not found.'));
      }
      const parsed = reviewSchema.safeParse(req.body ?? {});
      if (!parsed.success) return send(res, invalidRequest(parsed.error));
      const review = parsed.data;
      const row: GradingReviewRow = {
        id: `rev-${deps.newId()}`,
        report_id: report.row.id,
        user_id: userIdOf(req),
        kind: review.kind,
        axis: 'axis' in review ? (review.axis ?? null) : null,
        value: review.kind === 'override' ? review.value : null,
        claim_id: 'claimId' in review ? (review.claimId ?? null) : null,
        label: 'label' in review ? review.label : null,
        reason: 'reason' in review ? (review.reason ?? null) : null,
        note: 'note' in review ? review.note || null : null,
        card_id: review.kind === 'identity' ? review.cardId : null,
        card_name: review.kind === 'identity' ? review.cardName : null,
        created_at: new Date(deps.now()).toISOString(),
      };
      await dbRun(
        deps.db(),
        `INSERT INTO grading_report_reviews
           (id, report_id, user_id, kind, axis, value, claim_id, label, reason, note, card_id, card_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.report_id,
          row.user_id,
          row.kind,
          row.axis,
          row.value,
          row.claim_id,
          row.label,
          row.reason,
          row.note,
          row.card_id,
          row.card_name,
          row.created_at,
        ]
      );
      const rows = (await reviewsFor([report.row.id])).get(report.row.id) ?? [];
      // The model's numbers are returned beside the review, unchanged.
      res.status(201).json({
        success: true,
        data: {
          reviewId: row.id,
          review: summarizeReviews(rows),
          model: { grade: report.dto.grade, axes: report.dto.axes },
        },
      });
    })
  );

  router.get(
    '/stats',
    authenticate,
    wrap(async (req, res) => {
      const userId = userIdOf(req) as string;
      const db = deps.db();
      // Withheld estimates are counted but never averaged in as a number.
      const rows = await dbAll<{ grade: number | null; grade_label: string | null }>(
        db,
        `SELECT grade, grade_label FROM grading_reports WHERE user_id = ?
         UNION ALL
         SELECT grade, grade_label FROM grading_results WHERE user_id = ?`,
        [userId, userId]
      );
      const graded = rows.filter(
        (row): row is { grade: number; grade_label: string | null } => row.grade != null
      );
      const distribution = new Map<string, number>();
      for (const row of graded) {
        const label = row.grade_label ?? String(row.grade);
        distribution.set(label, (distribution.get(label) ?? 0) + 1);
      }
      const grades = graded.map((row) => row.grade);
      res.json({
        success: true,
        data: {
          stats: {
            total: rows.length,
            estimated: graded.length,
            withheld: rows.length - graded.length,
            avgGrade: grades.length
              ? Math.round((grades.reduce((sum, g) => sum + g, 0) / grades.length) * 10) / 10
              : null,
            bestGrade: grades.length ? Math.max(...grades) : null,
            worstGrade: grades.length ? Math.min(...grades) : null,
            // The same figures on the older grade x 100 scale, for existing readers.
            avgTotalScore: grades.length
              ? Math.round((grades.reduce((sum, g) => sum + g, 0) / grades.length) * 100)
              : null,
            bestScore: grades.length ? Math.round(Math.max(...grades) * 100) : null,
            worstScore: grades.length ? Math.round(Math.min(...grades) * 100) : null,
            distribution: [...distribution.entries()]
              .map(([gradeLabel, count]) => ({ gradeLabel, count }))
              .sort((a, b) => b.count - a.count || a.gradeLabel.localeCompare(b.gradeLabel)),
          },
        },
      });
    })
  );

  // ── Per-finding feedback ───────────────────────────────────────────────────

  router.post(
    '/feedback',
    optionalAuth,
    wrap(async (req, res) => {
      const parsed = feedbackSchema.safeParse(req.body ?? {});
      if (!parsed.success) return send(res, invalidRequest(parsed.error));
      const body = parsed.data;
      const db = deps.db();
      const id = `fb-${deps.newId()}`;
      const userId = userIdOf(req);
      await dbRun(
        db,
        `INSERT INTO grading_feedback (
           id, user_id, grading_id, card_id, card_name, finish_type,
           predicted_defect, predicted_category, model_confidence,
           user_verdict, user_reason, location
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          body.gradingId || null,
          body.cardId || null,
          body.cardName || null,
          body.finishType || null,
          body.predictedDefect,
          body.predictedCategory || null,
          body.modelConfidence ?? null,
          body.verdict,
          body.reason || null,
          body.location ? JSON.stringify(body.location) : null,
        ]
      );

      // When the finding belongs to a stored estimate the caller owns, keep the
      // verdict beside it too, so the report shows what the collector disputed.
      let attached = false;
      if (body.gradingId) {
        const report = await loadReport('id', body.gradingId);
        if (report && mayAccess(report.row, req)) {
          const axis = AXIS_NAMES.find((name) => name === body.predictedCategory) ?? null;
          await dbRun(
            db,
            `INSERT INTO grading_report_reviews
               (id, report_id, user_id, kind, axis, label, reason, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              `rev-${deps.newId()}`,
              report.row.id,
              userId,
              body.verdict === 'not-damage' ? 'dispute' : 'confirm',
              axis,
              body.predictedDefect,
              body.reason || null,
              new Date(deps.now()).toISOString(),
            ]
          );
          attached = true;
        }
      }
      // This is the collector's evidence. The model estimate is not changed by it.
      res.json({
        success: true,
        data: { id, stored: true, attached, officialGradeUnchanged: true },
      });
    })
  );

  return router;
}

export default createGradingRouter();
