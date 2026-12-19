import { describe, expect, it } from 'vitest';
import { parseReadiness, ReadinessResult } from '../../../services/cardScannerApi';
import { describeReadiness } from '../readiness';

const capability = (ready: boolean, code: string, reason: string | null = null) => ({
  ready,
  code,
  reason,
});

/** A readiness payload as the API sends it, with everything working. */
function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    checkedAt: '2026-12-18T18:00:00.000Z',
    api: { ready: true, version: '1.0.0' },
    vision: { ready: true, code: 'ok', reason: null, version: '2.0.0', latencyMs: 12 },
    referenceIndex: {
      pokemon: {
        ready: true,
        cards: 18234,
        version: 'idx-1',
        builtAt: '2026-12-18T10:02:11Z',
        complete: true,
      },
      onepiece: null,
    },
    inference: {
      providers: [
        {
          id: 'classical-cv',
          kind: 'classical',
          ready: true,
          version: '2.0.0',
          reason: null,
          mode: 'active',
        },
        {
          id: 'onnx-corners',
          kind: 'onnx',
          ready: false,
          version: null,
          reason: 'ONNX Runtime is not installed.',
          mode: 'off',
        },
      ],
    },
    photoReader: { ready: true, reason: null },
    phoneCapture: {
      ready: true,
      reason: null,
      ttlSeconds: 600,
      limits: { maxBytes: 8388608, maxPixels: 24000000 },
    },
    limits: { maxBytes: 8388608, maxPixels: 24000000 },
    capabilities: {
      identify: {
        pokemon: capability(true, 'ok'),
        onepiece: capability(
          false,
          'no_reference_index',
          'No One Piece reference index has been built.'
        ),
      },
      grade: capability(true, 'ok'),
    },
    diagnostics: { visionAddress: 'configured', contractVersion: 1, isolated: false },
    ...overrides,
  };
}

const ok = (overrides: Record<string, unknown> = {}): ReadinessResult => {
  const report = parseReadiness(payload(overrides));
  if (!report) throw new Error('fixture did not parse');
  return { api: 'ok', report };
};

const offline = ok({
  vision: {
    ready: false,
    code: 'unreachable',
    reason: 'The vision service did not answer.',
    version: null,
    latencyMs: null,
  },
  referenceIndex: null,
  inference: null,
  photoReader: null,
  capabilities: {
    identify: {
      pokemon: capability(false, 'vision_offline'),
      onepiece: capability(false, 'vision_offline'),
    },
    grade: capability(false, 'vision_offline'),
  },
  diagnostics: { visionAddress: 'default-local', contractVersion: null, isolated: false },
});

const OPERATOR_WORDS = /python|pip |localhost|127\.0\.0\.1|CARD_SCANNER_URL|\.py\b|backend|npm /i;

describe('describeReadiness', () => {
  it('is quiet when everything works', () => {
    const scan = describeReadiness(ok(), 'identify', 'pokemon');
    const grade = describeReadiness(ok(), 'grade', 'pokemon');
    expect(scan).toMatchObject({ level: 'ready', canSend: true, phoneCapture: true });
    expect(grade).toMatchObject({ level: 'ready', canSend: true });
  });

  it('tells the scanner and the grading page the same thing when the vision service is down', () => {
    const scan = describeReadiness(offline, 'identify', 'pokemon');
    const grade = describeReadiness(offline, 'grade', 'pokemon');
    expect(scan).toMatchObject({ code: 'vision_offline', level: 'unavailable', canSend: false });
    expect(grade).toMatchObject({ code: 'vision_offline', level: 'unavailable', canSend: false });
    expect(scan.diagnostics).toEqual(grade.diagnostics);
    expect(scan.operatorNote).toBe(grade.operatorNote);
    // The API itself is up, so phone capture still works on both.
    expect(scan.phoneCapture).toBe(true);
    expect(grade.phoneCapture).toBe(true);
  });

  it('offers something to do instead, and keeps setup instructions out of the message', () => {
    for (const task of ['identify', 'grade'] as const) {
      const view = describeReadiness(offline, task, 'pokemon');
      expect(view.fallbacks).toContain('local-checks');
      expect(view.fallbacks).toContain('resume-later');
      expect(`${view.title} ${view.body}`).not.toMatch(OPERATOR_WORDS);
    }
    expect(describeReadiness(offline, 'identify', 'pokemon').fallbacks).toContain('manual-lookup');
    expect(describeReadiness(offline, 'identify', 'pokemon').operatorNote).toMatch(
      /CARD_SCANNER_URL/
    );
  });

  it('reports what is unknown as unknown, not as missing', () => {
    const view = describeReadiness(offline, 'grade', 'pokemon');
    const index = view.diagnostics.find((line) => line.label === 'Pokémon reference index');
    expect(index).toMatchObject({ ok: null });
    expect(index?.value).toMatch(/Unknown/);
  });

  it('missing reference data stops recognition for that game only, not grading', () => {
    const result = ok();
    expect(describeReadiness(result, 'identify', 'onepiece')).toMatchObject({
      code: 'no_reference_index',
      level: 'unavailable',
      canSend: false,
    });
    expect(describeReadiness(result, 'identify', 'onepiece').title).toContain('One Piece');
    expect(describeReadiness(result, 'identify', 'pokemon').level).toBe('ready');
    expect(describeReadiness(result, 'grade', 'onepiece').level).toBe('ready');
  });

  it('missing ONNX is a service detail, not an outage', () => {
    const view = describeReadiness(ok(), 'grade', 'pokemon');
    expect(view.level).toBe('ready');
    expect(view.diagnostics.find((line) => line.label === 'Scoring: onnx-corners')).toMatchObject({
      ok: false,
      value: 'ONNX Runtime is not installed.',
    });
  });

  it('with no scoring provider, grading is not offered', () => {
    const view = describeReadiness(
      ok({
        capabilities: {
          identify: {
            pokemon: capability(true, 'ok'),
            onepiece: capability(false, 'no_reference_index'),
          },
          grade: capability(false, 'no_provider'),
        },
      }),
      'grade',
      'pokemon'
    );
    expect(view).toMatchObject({ code: 'no_provider', level: 'unavailable', canSend: false });
  });

  it('with the image pipeline down, the scanner does not offer to send a photo either', () => {
    const result = ok({
      vision: {
        ready: false,
        code: 'not_ready',
        reason: 'OpenCV is not installed in the vision service.',
        version: '2.0.0',
        latencyMs: 9,
      },
      capabilities: {
        identify: {
          pokemon: capability(false, 'vision_not_ready'),
          onepiece: capability(false, 'no_reference_index'),
        },
        grade: capability(false, 'vision_not_ready'),
      },
    });
    const scanner = describeReadiness(result, 'identify', 'pokemon');
    const grading = describeReadiness(result, 'grade', 'pokemon');
    expect(scanner).toMatchObject({
      code: 'vision_not_ready',
      level: 'unavailable',
      title: 'Photo recognition is not ready',
      canSend: false,
      canLookUpTyped: false,
    });
    expect(scanner.fallbacks).toContain('manual-lookup');
    expect(grading).toMatchObject({
      code: 'vision_not_ready',
      level: 'unavailable',
      title: 'Photo grading is not ready',
      canSend: false,
    });
    expect(`${scanner.title} ${scanner.body}`).not.toMatch(OPERATOR_WORDS);
  });

  it('a partial index still takes photos and says what is covered', () => {
    const view = describeReadiness(
      ok({
        capabilities: {
          identify: {
            pokemon: capability(
              true,
              'reference_index_partial',
              'The index covers 2,140 cards so far.'
            ),
            onepiece: capability(false, 'no_reference_index'),
          },
          grade: capability(true, 'ok'),
        },
      }),
      'identify',
      'pokemon'
    );
    expect(view).toMatchObject({ level: 'limited', canSend: true });
    expect(view.body).toContain('2,140');
  });

  it('with no text reader, typed details still find the card', () => {
    const view = describeReadiness(
      ok({
        capabilities: {
          identify: {
            pokemon: capability(false, 'no_photo_reader'),
            onepiece: capability(false, 'no_reference_index'),
          },
          grade: capability(true, 'ok'),
        },
      }),
      'identify',
      'pokemon'
    );
    expect(view).toMatchObject({ level: 'limited', canSend: false, canLookUpTyped: true });
    expect(view.fallbacks).toContain('typed-details');
  });

  it('when the app server itself is down, nothing behind it is claimed', () => {
    const view = describeReadiness({ api: 'unreachable', status: null }, 'grade', 'pokemon');
    expect(view).toMatchObject({
      code: 'api_offline',
      level: 'unavailable',
      canSend: false,
      phoneCapture: false,
    });
    expect(view.diagnostics).toHaveLength(1);
    expect(`${view.title} ${view.body}`).not.toMatch(OPERATOR_WORDS);
  });

  it('before the first answer it neither blocks nor promises', () => {
    expect(describeReadiness(null, 'identify', 'pokemon')).toMatchObject({
      level: 'checking',
      canSend: false,
    });
  });
});

describe('parseReadiness', () => {
  it('rejects a payload that is not a readiness report', () => {
    expect(parseReadiness({ status: 'ok' })).toBeNull();
    expect(parseReadiness(null)).toBeNull();
  });

  it('reads anything missing as not ready', () => {
    const report = parseReadiness({ vision: {}, capabilities: {} });
    expect(report?.vision.ready).toBe(false);
    expect(report?.capabilities.grade.ready).toBe(false);
    expect(report?.capabilities.identify.pokemon.ready).toBe(false);
    expect(report?.referenceIndex).toBeNull();
    expect(report?.phoneCapture.ready).toBe(false);
  });
});
