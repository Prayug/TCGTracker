import { describe, expect, it } from 'vitest';
import { parseIdentification } from '../cardScannerApi';
import {
  buildCaptureUrl,
  captureDeviceId,
  CaptureSessionError,
  secondsLeft,
} from '../captureSessionApi';

const PATH = '/capture/0123456789abcdef0123456789abcdef#uploadtoken';

describe('buildCaptureUrl', () => {
  it('uses the site itself on a hosted page', () => {
    const hosted = {
      protocol: 'https:',
      hostname: 'tcgtracker.example',
      port: '',
      origin: 'https://tcgtracker.example',
    };
    expect(buildCaptureUrl(PATH, hosted, ['192.168.1.20'])).toEqual({
      url: `https://tcgtracker.example${PATH}`,
      reachable: true,
    });
  });

  it('swaps localhost for the computer’s network address, keeping the port', () => {
    const local = {
      protocol: 'http:',
      hostname: 'localhost',
      port: '5173',
      origin: 'http://localhost:5173',
    };
    expect(buildCaptureUrl(PATH, local, ['192.168.1.20'])).toEqual({
      url: `http://192.168.1.20:5173${PATH}`,
      reachable: true,
    });
  });

  it('says so when a phone could not reach the address', () => {
    const local = {
      protocol: 'http:',
      hostname: '127.0.0.1',
      port: '5173',
      origin: 'http://127.0.0.1:5173',
    };
    expect(buildCaptureUrl(PATH, local, []).reachable).toBe(false);
  });

  it('keeps the upload token in the fragment, out of anything sent to a server', () => {
    const { url } = buildCaptureUrl(
      PATH,
      { protocol: 'https:', hostname: 'a.example', port: '', origin: 'https://a.example' },
      []
    );
    const parsed = new URL(url);
    expect(parsed.hash).toBe('#uploadtoken');
    expect(parsed.search).toBe('');
    expect(parsed.pathname).not.toContain('uploadtoken');
  });
});

describe('capture session helpers', () => {
  it('keeps one device id per tab and makes it unguessable', () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const first = captureDeviceId(storage);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(captureDeviceId(storage)).toBe(first);
    expect(captureDeviceId(null)).not.toBe(first);
  });

  it('sorts failures into ended, retryable and photo refused', () => {
    expect(new CaptureSessionError('capture_session_expired', '', 410).ended).toBe(true);
    expect(new CaptureSessionError('capture_link_revoked', '', 403).ended).toBe(true);
    expect(new CaptureSessionError('network', '').retryable).toBe(true);
    expect(new CaptureSessionError('network', '').ended).toBe(false);
    expect(new CaptureSessionError('image_too_small', '', 422).photoRefused).toBe(true);
    expect(new CaptureSessionError('capture_duplicate_image', '', 409).photoRefused).toBe(true);
    expect(new CaptureSessionError('capture_session_in_use', '', 409).ended).toBe(false);
  });

  it('counts down from the server clock, not the phone’s', () => {
    expect(secondsLeft({ expiresAt: 1_600_000, serverTime: 1_000_000 })).toBe(600);
    expect(secondsLeft({ expiresAt: 1_000_000, serverTime: 1_600_000 })).toBe(0);
  });
});

describe('parseIdentification', () => {
  it('always requires confirmation and never invents a match', () => {
    const matched = parseIdentification(
      {
        status: 'matched',
        candidates: [
          { cardId: 'base1-4', name: 'Charizard', setName: 'Base', number: '4', score: 0.97 },
        ],
      },
      'pokemon'
    );
    expect(matched).toMatchObject({ status: 'matched', requiresConfirmation: true });
    expect(matched.candidates[0]).toMatchObject({
      cardId: 'base1-4',
      game: 'pokemon',
      score: 0.97,
    });

    // A "matched" answer with nothing usable in it is unknown.
    expect(
      parseIdentification({ status: 'matched', candidates: [{ name: 'No id' }] }, 'pokemon')
    ).toMatchObject({
      status: 'unknown',
      candidates: [],
    });
    expect(parseIdentification(null, 'onepiece')).toMatchObject({
      status: 'unknown',
      game: 'onepiece',
    });
  });

  it('keeps a missing match strength as missing', () => {
    const result = parseIdentification(
      { status: 'ambiguous', candidates: [{ cardId: 'a', name: 'A' }] },
      'pokemon'
    );
    expect(result.candidates[0].score).toBeNull();
  });
});
