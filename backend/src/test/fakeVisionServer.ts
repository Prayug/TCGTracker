/**
 * A stand-in for the vision service (card-scanner-backend) that speaks its
 * contract (CONTRACT.md) without any model. Tests and local screenshots point
 * the API at it to reach each readiness state and each kind of answer on
 * demand. Everything it returns is invented.
 *
 * Run standalone:  ts-node --transpile-only src/test/fakeVisionServer.ts 4331
 * then switch scenario with  POST /__control  { "readiness": "no-index", ... }
 */
import { createHash } from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';
import { RECORDED_GRADE_ANSWER } from './fixtures/visionGradeRecorded';

export type ReadinessScenario =
  | 'ready'
  | 'no-index'
  | 'partial-index'
  | 'no-onnx'
  | 'no-provider'
  | 'no-photo-reader'
  | 'not-ready'
  | 'legacy';

export type AnswerScenario =
  | 'ok'
  | 'ambiguous'
  | 'unknown'
  | 'surface-withheld'
  | 'overall-withheld'
  | 'quality-rejected'
  | 'not-ready'
  | 'internal-error'
  | 'garbage'
  | 'hang'
  /** Grade only: an answer recorded from the real service (see fixtures/visionGradeRecorded). */
  | 'recorded';

export interface FakeVisionState {
  readiness: ReadinessScenario;
  identify: AnswerScenario;
  grade: AnswerScenario;
}

export interface RecordedCall {
  path: string;
  operationId: string | null;
  bodySha: string;
  hasImage: boolean;
  hasBackImage: boolean;
}

const PROVIDERS = {
  classical: {
    id: 'classical-cv',
    kind: 'classical',
    ready: true,
    version: 'cv-2.0.0',
    reason: null,
    experimental: false,
    mode: 'active',
  },
  onnxShadow: {
    id: 'onnx-corners',
    kind: 'onnx',
    ready: false,
    version: 'sha256:1a2b3c4d5e6f',
    reason:
      'Experimental: no held-out evaluation on real graded cards. Runs in shadow mode and does not change scores.',
    experimental: true,
    mode: 'shadow',
  },
  onnxMissing: {
    id: 'onnx-corners',
    kind: 'onnx',
    ready: false,
    version: null,
    reason: 'Model file not found. ONNX Runtime is not installed.',
    experimental: true,
    mode: 'off',
  },
};

const POKEMON_INDEX = {
  ready: true,
  cards: 18234,
  version: 'idx-1-3f9a2c41d0aa',
  builtAt: '2026-12-18T10:02:11Z',
  complete: true,
  sets: 164,
  languages: { en: 15012, ja: 3222 },
  withImageSignature: 18234,
};

export function readinessBody(scenario: ReadinessScenario): Record<string, unknown> {
  if (scenario === 'legacy') {
    return { status: 'ok', message: 'Card Scanner API is running' };
  }
  const base = {
    api: true,
    version: '2.0.0',
    contractVersion: 1,
    vision: { ready: true, reason: null as string | null },
    referenceIndex: { pokemon: POKEMON_INDEX as Record<string, unknown> | null, onepiece: null },
    inference: { providers: [PROVIDERS.classical, PROVIDERS.onnxShadow] as unknown[] },
    identification: { ocr: { ready: true, engine: 'fake-ocr', reason: null as string | null } },
    limits: { maxBytes: 12582912, maxPixels: 40000000, maxRequestBytes: 67108864 },
    storage: { persistsPhotos: false, operationTtlSeconds: 900 },
  };
  switch (scenario) {
    case 'no-index':
      base.referenceIndex.pokemon = null;
      break;
    case 'partial-index':
      base.referenceIndex.pokemon = {
        ...POKEMON_INDEX,
        ready: false,
        complete: false,
        cards: 2140,
      };
      break;
    case 'no-onnx':
      base.inference.providers = [PROVIDERS.classical, PROVIDERS.onnxMissing];
      break;
    case 'no-provider':
      base.inference.providers = [
        { ...PROVIDERS.classical, ready: false, reason: 'OpenCV failed to load.' },
        PROVIDERS.onnxMissing,
      ];
      break;
    case 'no-photo-reader':
      base.referenceIndex.pokemon = { ...POKEMON_INDEX, withImageSignature: 0 };
      base.identification.ocr = {
        ready: false,
        engine: null,
        reason: 'No OCR engine installed. Identification uses typed or client-read hints.',
      } as never;
      break;
    case 'not-ready':
      base.vision = { ready: false, reason: 'OpenCV is not installed in the vision service.' };
      base.inference.providers = [
        { ...PROVIDERS.classical, ready: false, reason: 'OpenCV is not installed.' },
      ];
      break;
    default:
      break;
  }
  return base;
}

const CANDIDATE = {
  cardId: 'base1-4',
  game: 'pokemon',
  name: 'Charizard',
  setCode: 'base1',
  setName: 'Base',
  number: '4',
  denominator: '102',
  language: 'en',
  rarity: 'Rare Holo',
  score: 0.97,
  evidence: [
    { kind: 'collector_number', matched: true, detail: 'Collector number 4 matches.' },
    { kind: 'name', matched: true, detail: 'Name matches Charizard (similarity 1.00).' },
  ],
};

function identification(scenario: AnswerScenario): Record<string, unknown> {
  const index = { version: 'idx-1-3f9a2c41d0aa', cards: 18234, complete: true };
  if (scenario === 'ambiguous') {
    return {
      status: 'ambiguous',
      reason: 'Two printings share this number.',
      requiresConfirmation: true,
      game: 'pokemon',
      read: {
        source: 'image',
        number: '4',
        name: 'Charizard',
        language: 'en',
        imageSignature: true,
      },
      candidates: [
        { ...CANDIDATE, score: 0.71 },
        {
          ...CANDIDATE,
          cardId: 'base4-4',
          setCode: 'base4',
          setName: 'Base Set 2',
          denominator: '130',
          score: 0.68,
        },
      ],
      index,
    };
  }
  if (scenario === 'unknown') {
    return {
      status: 'unknown',
      reason: 'Nothing in the index is supported by what could be read.',
      requiresConfirmation: true,
      game: 'pokemon',
      read: { source: 'image', number: null, name: null, language: null, imageSignature: true },
      candidates: [],
      index,
    };
  }
  return {
    status: 'matched',
    reason: null,
    requiresConfirmation: true,
    game: 'pokemon',
    read: {
      source: 'image',
      number: '4',
      denominator: '102',
      name: 'Charizard',
      language: 'en',
      imageSignature: true,
    },
    candidates: [CANDIDATE],
    index,
  };
}

const measured = (score: number, basis = 'heuristic-band') => ({
  score,
  status: 'measured',
  reason: null,
  uncertainty: { low: score - 1, high: Math.min(10, score + 1), basis },
});
const withheld = (reason: string) => ({
  score: null,
  status: 'withheld',
  reason,
  uncertainty: null,
});
const GLARE = 'Glare covers the lower right corner.';

/** A contract-shaped grading. `overall-withheld` measures only one axis. */
export function gradingBody(scenario: AnswerScenario, hasBack: boolean): Record<string, unknown> {
  const overallWithheld = scenario === 'overall-withheld';
  const surfaceWithheld = scenario === 'surface-withheld' || overallWithheld;
  const axis = (score: number, reason: string, hide: boolean, basis?: string) => {
    const side = hide ? withheld(reason) : measured(score, basis);
    return {
      ...side,
      sources: hide ? [] : ['classical'],
      sides: { front: side, back: hasBack ? side : null },
    };
  };
  const axes = {
    centering: axis(9, 'unused', false, 'border-fit'),
    corners: axis(8.5, 'Two corners are outside the frame.', overallWithheld),
    edges: axis(9, 'The card edge is hidden by a sleeve.', overallWithheld),
    surface: axis(9, GLARE, surfaceWithheld),
  };
  const legacy = (name: keyof typeof axes, details: string) => {
    const a = axes[name];
    return a.status === 'withheld'
      ? { score: null, withheld: true, withheldReason: a.reason, details: '', defects: [] }
      : {
          score: a.score,
          withheld: false,
          details,
          defects: [],
          scoreLow: a.uncertainty!.low,
          scoreHigh: a.uncertainty!.high,
        };
  };
  const withheldAxes = (Object.keys(axes) as Array<keyof typeof axes>)
    .filter((name) => axes[name].status === 'withheld')
    .map((name) => ({ axis: name, reason: axes[name].reason }));
  const estimate = overallWithheld ? null : 8.5;
  const sideLegacy = {
    centering: {
      ...legacy('centering', 'Front 52/48 left to right.'),
      deviations: { leftRight: 52.4, topBottom: 55.1 },
    },
    corners: legacy('corners', 'Light whitening on one corner.'),
    edges: legacy('edges', 'Clean edges.'),
    surface: legacy('surface', 'No surface marks found.'),
  };
  return {
    id: 'grade-fake-1',
    axes,
    overall: {
      estimate,
      status: estimate == null ? 'withheld' : 'measured',
      reason:
        estimate == null
          ? 'Only centering could be measured. An overall estimate needs at least two axes.'
          : null,
      low: estimate == null ? null : 7,
      high: estimate == null ? null : 9,
      axesUsed:
        estimate == null
          ? []
          : ['centering', 'corners', 'edges', ...(surfaceWithheld ? [] : ['surface'])],
      axesWithheld: withheldAxes,
      sidesUsed: hasBack ? ['front', 'back'] : ['front'],
      method: 'bottleneck',
      certification: 'This is an estimate from photos. It is not a grade from a grading company.',
    },
    grade: estimate,
    gradeLabel: estimate == null ? null : 'NM-MT+ 8.5',
    totalScore: estimate == null ? null : 850,
    ...sideLegacy,
    front: sideLegacy,
    back: hasBack ? sideLegacy : null,
    psaRange: estimate == null ? null : { low: 7, high: 9 },
    claims: overallWithheld
      ? []
      : [
          {
            id: 'front-corners-1',
            kind: 'whitening',
            category: 'corners',
            side: 'front',
            severity: 'minor',
            confidence: 0.74,
            label: 'Whitening on the top left corner',
            region: { x: 0, y: 0, width: 0.14, height: 0.14 },
            regionSpace: 'rectified',
            crop: null,
            mergedFrom: 2,
            affectsScore: true,
          },
        ],
    reflections: surfaceWithheld
      ? [
          {
            side: 'front',
            region: { x: 0.6, y: 0.66, width: 0.3, height: 0.25 },
            regionSpace: 'rectified',
            coverage: 0.07,
            note: 'Reflection, not a defect. Nothing under it was scored.',
          },
        ]
      : [],
    cannotRuleOut: [
      {
        kind: 'light_scratches',
        reason:
          'Fine scratches only show under raking light. Two straight-on photos can miss them.',
      },
    ],
    models: [{ id: 'classical-cv', kind: 'classical', mode: 'active', version: 'cv-2.0.0' }],
    estimatedGradedValue: null,
  };
}

const CORRECTION = {
  code: 'glare',
  side: 'back',
  message: 'Glare covers the lower right corner. Tilt the light and retake the back.',
  region: { x: 0.61, y: 0.66, width: 0.3, height: 0.25 },
  regionSpace: 'original',
  blocking: true,
};

export interface FakeVisionServer {
  url: string;
  port: number;
  state: FakeVisionState;
  calls: RecordedCall[];
  /** Calls to identify/grade only (not readiness polls). */
  work(): RecordedCall[];
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeVisionServer(port = 0): Promise<FakeVisionServer> {
  const state: FakeVisionState = { readiness: 'ready', identify: 'ok', grade: 'ok' };
  const calls: RecordedCall[] = [];
  const stored = new Map<string, { status: number; body: unknown }>();
  const hanging = new Set<http.ServerResponse>();

  const json = (
    res: http.ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {}
  ) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const path = (req.url || '').split('?')[0];
      let body: Record<string, unknown> = {};
      try {
        body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
      } catch {
        return json(res, 400, {
          success: false,
          code: 'invalid_request',
          error: 'Malformed JSON.',
        });
      }

      if (path === '/__control' && req.method === 'POST') {
        Object.assign(state, body);
        return json(res, 200, { success: true, state });
      }
      if (path === '/health')
        return json(res, 200, { status: 'ok', service: 'card-scanner', version: '2.0.0' });
      if (path === '/readiness') {
        if (state.readiness === 'legacy') return json(res, 404, { error: 'Not Found' });
        return json(res, 200, readinessBody(state.readiness));
      }

      const kind =
        path === '/api/identify' || path === '/api/scan-card'
          ? 'identify'
          : path === '/api/grade-card'
            ? 'grade'
            : null;
      if (!kind || req.method !== 'POST')
        return json(res, 404, { success: false, code: 'invalid_request', error: 'Unknown route.' });

      const operationId = (req.headers['x-operation-id'] as string | undefined) ?? null;
      calls.push({
        path,
        operationId,
        bodySha: createHash('sha256').update(raw).digest('hex'),
        hasImage: typeof body.image === 'string',
        hasBackImage: typeof body.backImage === 'string',
      });
      if (operationId && stored.has(operationId)) {
        const hit = stored.get(operationId)!;
        return json(
          res,
          hit.status,
          { ...(hit.body as object), replayed: true },
          { 'X-Operation-Replayed': 'true' }
        );
      }
      const answer = (status: number, payload: Record<string, unknown>) => {
        const full = { ...payload, operationId };
        // Like the real service: 5xx answers are never stored.
        if (operationId && status < 500) stored.set(operationId, { status, body: full });
        return json(
          res,
          status,
          { ...full, ...(status < 400 ? { replayed: false } : {}) },
          { 'X-Operation-Replayed': 'false' }
        );
      };

      const scenario = state[kind];
      if (scenario === 'hang') {
        hanging.add(res);
        return undefined;
      }
      if (scenario === 'garbage') {
        res.writeHead(502, { 'Content-Type': 'text/html' });
        return res.end('<html><body>Bad gateway</body></html>');
      }
      if (scenario === 'internal-error') {
        return answer(500, {
          success: false,
          code: 'internal_error',
          error: 'Unexpected failure; nothing was stored.',
        });
      }
      if (scenario === 'not-ready') {
        return answer(503, {
          success: false,
          code: 'not_ready',
          error:
            kind === 'identify'
              ? 'No reference index has been built for pokemon.'
              : 'The grading pipeline is not loaded.',
          missing: [kind === 'identify' ? 'referenceIndex.pokemon' : 'vision'],
          fallback: kind === 'identify' ? 'manual_lookup' : 'retry_later',
        });
      }
      if (scenario === 'quality-rejected') {
        return answer(422, {
          success: false,
          code: 'quality_rejected',
          error: CORRECTION.message,
          correction: CORRECTION,
          quality: {
            ok: false,
            side: 'back',
            checks: [
              {
                id: 'glare',
                status: 'fail',
                message: GLARE,
                value: 0.07,
                region: CORRECTION.region,
              },
            ],
          },
          retakeRecommended: true,
        });
      }
      if (kind === 'identify') {
        return answer(200, { success: true, identification: identification(scenario) });
      }
      if (scenario === 'recorded') return answer(200, { ...RECORDED_GRADE_ANSWER });
      return answer(200, {
        success: true,
        grading: gradingBody(scenario, typeof body.backImage === 'string'),
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actual = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actual}`,
    port: actual,
    state,
    calls,
    work: () => calls.filter((call) => call.path.startsWith('/api/')),
    reset: () => {
      calls.length = 0;
      stored.clear();
      Object.assign(state, { readiness: 'ready', identify: 'ok', grade: 'ok' });
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const res of hanging) res.destroy();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

if (require.main === module) {
  const port = Number(process.argv[2] || 0);
  startFakeVisionServer(port).then((fake) => {
    process.stdout.write(`fake vision service on ${fake.url}\n`);
  });
}
