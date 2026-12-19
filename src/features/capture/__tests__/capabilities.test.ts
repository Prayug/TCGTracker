import { describe, expect, it } from 'vitest';
import { parseReadiness, ReadinessResult } from '../../../services/cardScannerApi';
import { capabilityLines, describeReadiness } from '../readiness';

const capability = (ready: boolean, code: string, reason: string | null = null) => ({
  ready,
  code,
  reason,
});

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    checkedAt: '2026-12-18T18:00:00.000Z',
    api: { ready: true, version: '1.0.0' },
    vision: { ready: true, code: 'ok', reason: null, version: '2.0.0', latencyMs: 12 },
    referenceIndex: {
      pokemon: { ready: true, cards: 18234, version: 'idx-1', builtAt: null, complete: true },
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
        {
          id: 'onnx-surface',
          kind: 'onnx',
          ready: true,
          version: 'x',
          reason: null,
          mode: 'shadow',
        },
      ],
    },
    photoReader: { ready: true, reason: null },
    phoneCapture: {
      ready: true,
      reason: null,
      ttlSeconds: 600,
      limits: { maxBytes: 1, maxPixels: 1 },
    },
    limits: { maxBytes: 1, maxPixels: 1 },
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

const ok = (overrides: Record<string, unknown> = {}): ReadinessResult => ({
  api: 'ok',
  report: parseReadiness(payload(overrides)),
});
const byKey = (lines: ReturnType<typeof capabilityLines>) =>
  Object.fromEntries(lines.map((l) => [l.key, l]));

describe('separate readiness per capability', () => {
  it('names detection, identification, grading, model files and the phone link separately', () => {
    const lines = capabilityLines(ok(), 'pokemon');
    expect(lines.map((l) => l.key)).toEqual(['detect', 'identify', 'grade', 'models', 'phone']);
    const k = byKey(lines);
    expect(k.detect.state).toBe('ready');
    expect(k.identify.state).toBe('ready');
    expect(k.identify.detail).toMatch(/18,234 Pokémon cards/);
    expect(k.grade.state).toBe('ready');
    // Missing ONNX is not hidden behind a working classical path.
    expect(k.models.state).toBe('limited');
    expect(k.models.detail).toMatch(/classical-cv in use/);
    expect(k.models.detail).toMatch(/1 experimental model run in shadow/);
    expect(k.models.detail).toMatch(/1 not loaded/);
    expect(k.phone.detail).toMatch(/10 minutes/);
  });

  it('keeps grading and the phone link ready when only the One Piece index is missing', () => {
    const k = byKey(capabilityLines(ok(), 'onepiece'));
    expect(k.identify.state).toBe('off');
    expect(k.identify.detail).toMatch(/No One Piece reference index/);
    expect(k.grade.state).toBe('ready');
    expect(k.phone.state).toBe('ready');
  });

  it('agrees with the page notice when the image pipeline is not ready', () => {
    const result = ok({
      vision: {
        ready: false,
        code: 'not_ready',
        reason: 'Models still loading',
        version: '2.0.0',
        latencyMs: 4,
      },
      capabilities: {
        identify: {
          pokemon: capability(false, 'vision_not_ready'),
          onepiece: capability(false, 'vision_not_ready'),
        },
        grade: capability(false, 'vision_not_ready'),
      },
    });
    const k = byKey(capabilityLines(result, 'pokemon'));
    expect(k.detect.state).toBe('off');
    expect(k.identify.state).toBe('off');
    expect(k.grade.state).toBe('off');
    expect(k.grade.detail).toMatch(/image pipeline is not ready/);
    // The phone link does not depend on the vision service.
    expect(k.phone.state).toBe('ready');
    expect(describeReadiness(result, 'grade', 'pokemon').canSend).toBe(false);
    expect(describeReadiness(result, 'identify', 'pokemon').canSend).toBe(false);
  });

  it('says unknown, not off, when the app server itself does not answer', () => {
    const lines = capabilityLines({ api: 'unreachable', status: null }, 'pokemon');
    expect(lines).toHaveLength(5);
    expect(lines.every((l) => l.state === 'unknown')).toBe(true);
  });

  it('never tells a visitor to start something on their own machine', () => {
    const offline = ok({
      vision: {
        ready: false,
        code: 'unreachable',
        reason: 'connect ECONNREFUSED',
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
    const lines = capabilityLines(offline, 'pokemon');
    const view = describeReadiness(offline, 'grade', 'pokemon');
    const visible = [view.title, view.body, ...lines.map((l) => `${l.label} ${l.detail}`)].join(
      ' '
    );
    expect(visible).not.toMatch(/localhost|127\.0\.0\.1|python|app\.py|CARD_SCANNER_URL/i);
    expect(byKey(lines).models.state).toBe('unknown');
  });
});
