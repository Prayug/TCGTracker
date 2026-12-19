import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { parseReadiness, ReadinessResult } from '../../../services/cardScannerApi';
import { ReadinessNotice } from '../components/ReadinessNotice';
import { capabilityLines, describeReadiness } from '../readiness';

const capability = (ready: boolean, code: string, reason: string | null = null) => ({
  ready,
  code,
  reason,
});

function report(overrides: Record<string, unknown>): ReadinessResult {
  return {
    api: 'ok',
    report: parseReadiness({
      checkedAt: '2026-12-18T18:00:00.000Z',
      api: { ready: true, version: '1.0.0' },
      vision: { ready: true, code: 'ok', reason: null, version: '2.0.0', latencyMs: 12 },
      referenceIndex: {
        pokemon: { ready: true, cards: 120, version: 'idx', builtAt: null, complete: true },
        onepiece: null,
      },
      inference: {
        providers: [
          {
            id: 'classical-cv',
            kind: 'classical',
            ready: true,
            version: '2',
            reason: null,
            mode: 'active',
          },
          {
            id: 'onnx-corners',
            kind: 'onnx',
            ready: false,
            version: null,
            reason: 'No ONNX.',
            mode: 'off',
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
          onepiece: capability(false, 'no_reference_index'),
        },
        grade: capability(true, 'ok'),
      },
      diagnostics: { visionAddress: 'default-local', contractVersion: 1, isolated: false },
      ...overrides,
    }),
  };
}

function show(result: ReadinessResult, task: 'identify' | 'grade') {
  return render(
    <MemoryRouter>
      <ReadinessNotice
        view={describeReadiness(result, task, 'pokemon')}
        checking={false}
        onRefresh={() => undefined}
        capabilities={capabilityLines(result, 'pokemon')}
      />
    </MemoryRouter>
  );
}

describe('readiness notice', () => {
  it('keeps the page quiet when it works, with the lines one tap away and limits named', () => {
    const { container } = show(report({}), 'grade');
    expect(screen.getByText('Photo service ready · model files limited')).toBeTruthy();
    expect(container.querySelector('details[data-readiness="ok"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-capability]')).toHaveLength(5);
  });

  it('shows every capability separately when grading is offline, with no localhost advice', () => {
    const offline = report({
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
    });
    const { container } = show(offline, 'grade');
    const states = Array.from(container.querySelectorAll('[data-capability]')).map(
      (el) => `${el.getAttribute('data-capability')}:${el.getAttribute('data-state')}`
    );
    expect(states).toEqual([
      'detect:off',
      'identify:off',
      'grade:off',
      'models:unknown',
      'phone:ready',
    ]);
    // Developer instructions stay inside the collapsed service details.
    const visible = Array.from(container.querySelectorAll('section > p, dl'))
      .map((el) => el.textContent ?? '')
      .join(' ');
    expect(visible).not.toMatch(/localhost|127\.0\.0\.1|python|app\.py/i);
  });
});
