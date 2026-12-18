import { describe, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  manifestHash,
  readLastKnownGood,
  sha256Hex,
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  validateManifest,
  type SnapshotManifest,
} from '../index';

const BASE = 'https://static.example/lkg';
const GENERATED = Date.parse('2026-12-18T12:00:00.000Z');
const EXPIRES = Date.parse('2026-12-21T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

/** The same manifest and hash as the generator's golden test (backend publicSnapshot). */
const BACKEND_GOLDEN_HASH = '4aed79f83deb9d3539552d2c9028b2eff2f7da281012ece5da6f71fd691cdbf6';

interface FakeFile {
  status?: number;
  body: string;
  contentType?: string;
}

const fakeFetch = (files: Record<string, FakeFile>) =>
  vi.fn(async (url: string) => {
    const file = files[url];
    if (!file) return response({ status: 404, body: '{"error":"No such snapshot file"}' });
    return response(file);
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

function response(file: FakeFile): Response {
  const bytes = new TextEncoder().encode(file.body);
  const status = file.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => file.contentType ?? 'application/json; charset=utf-8' },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  } as unknown as Response;
}

const setsPayload = {
  game: 'pokemon',
  language: 'en',
  sets: [{ id: 'swsh7', name: 'Evolving Skies', total: 237 }],
};

async function publish(
  overrides: Partial<Omit<SnapshotManifest, 'integrity'>> = {},
  payloadBody = JSON.stringify(setsPayload)
) {
  const sha256 = await sha256Hex(payloadBody);
  const file = `sets-pokemon-en.${sha256.slice(0, 16)}.json`;
  const unsigned: Omit<SnapshotManifest, 'integrity'> = {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    generatedAt: new Date(GENERATED).toISOString(),
    sourceTime: '2026-12-18T09:00:00.000Z',
    expiresAt: new Date(EXPIRES).toISOString(),
    scopes: {
      'sets.pokemon.en': {
        file,
        bytes: new TextEncoder().encode(payloadBody).length,
        sha256,
        sourceTime: '2026-12-18T09:00:00.000Z',
        rows: 1,
        coverage: 'complete',
        redistribution: 'catalog-facts',
        description: 'Set list for pokemon (en).',
      },
    },
    excluded: [{ scope: 'accounts', reason: 'never published' }],
    ...overrides,
  };
  const manifest: SnapshotManifest = {
    ...unsigned,
    integrity: { algorithm: 'sha256', manifest: await manifestHash(unsigned) },
  };
  return { manifest, file, payloadBody };
}

const filesFor = (manifest: unknown, file: string, payloadBody: string) => ({
  [`${BASE}/manifest.json`]: { body: JSON.stringify(manifest) },
  [`${BASE}/${file}`]: { body: payloadBody },
});

describe('last-known-good reader', () => {
  it('hashes a manifest exactly as the generator does', async () => {
    const hash = await manifestHash({
      format: SNAPSHOT_FORMAT,
      version: SNAPSHOT_VERSION,
      generatedAt: '2026-12-18T12:00:00.000Z',
      sourceTime: '2026-12-17T02:00:00.000Z',
      expiresAt: '2026-12-21T12:00:00.000Z',
      scopes: {},
      excluded: [{ scope: 'accounts', reason: 'never published' }],
    });
    expect(hash).toBe(BACKEND_GOLDEN_HASH);
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] })).toBe(
      '{"a":[2,{"c":"x","d":null}],"b":1}'
    );
  });

  it('returns a dated stale copy with its source time, coverage and age', async () => {
    const { manifest, file, payloadBody } = await publish();
    const result = await readLastKnownGood<typeof setsPayload>('sets.pokemon.en', {
      baseUrl: `${BASE}/`,
      fetchImpl: fakeFetch(filesFor(manifest, file, payloadBody)),
      now: () => GENERATED + 5 * HOUR,
    });
    expect(result).toEqual({
      status: 'stale',
      scope: 'sets.pokemon.en',
      data: setsPayload,
      sourceTime: '2026-12-18T09:00:00.000Z',
      generatedAt: '2026-12-18T12:00:00.000Z',
      expiresAt: '2026-12-21T12:00:00.000Z',
      coverage: 'complete',
      rows: 1,
      ageMs: 5 * HOUR,
    });
  });

  it('refuses an expired snapshot instead of showing old data as current', async () => {
    const { manifest, file, payloadBody } = await publish();
    const fetchImpl = fakeFetch(filesFor(manifest, file, payloadBody));
    const atExpiry = await readLastKnownGood('sets.pokemon.en', {
      baseUrl: BASE,
      fetchImpl,
      now: () => EXPIRES,
    });
    expect(atExpiry).toEqual({
      status: 'unavailable',
      scope: 'sets.pokemon.en',
      reason: 'expired',
    });
    // The scope file is never even requested once the manifest has expired.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const justBefore = await readLastKnownGood('sets.pokemon.en', {
      baseUrl: BASE,
      fetchImpl,
      now: () => EXPIRES - 1,
    });
    expect(justBefore.status).toBe('stale');
  });

  it('rejects a scope file whose bytes do not match the manifest hash', async () => {
    const { manifest, file } = await publish();
    const tampered = JSON.stringify({ ...setsPayload, sets: [{ id: 'swsh7', total: 999 }] });
    const result = await readLastKnownGood('sets.pokemon.en', {
      baseUrl: BASE,
      fetchImpl: fakeFetch(filesFor(manifest, file, tampered)),
      now: () => GENERATED,
    });
    expect(result).toEqual({
      status: 'unavailable',
      scope: 'sets.pokemon.en',
      reason: 'corrupt-scope',
    });
  });

  it('treats a missing scope file as corrupt, not as an empty set list', async () => {
    const { manifest } = await publish();
    const result = await readLastKnownGood('sets.pokemon.en', {
      baseUrl: BASE,
      fetchImpl: fakeFetch({ [`${BASE}/manifest.json`]: { body: JSON.stringify(manifest) } }),
      now: () => GENERATED,
    });
    expect(result.status === 'unavailable' && result.reason).toBe('corrupt-scope');
  });

  it('rejects a manifest edited after it was signed', async () => {
    const { manifest, file, payloadBody } = await publish();
    const edited = { ...manifest, expiresAt: '2027-12-21T12:00:00.000Z' };
    expect(await validateManifest(edited)).toBeNull();
    const result = await readLastKnownGood('sets.pokemon.en', {
      baseUrl: BASE,
      fetchImpl: fakeFetch(filesFor(edited, file, payloadBody)),
      now: () => GENERATED,
    });
    expect(result.status === 'unavailable' && result.reason).toBe('invalid-manifest');
  });

  it('rejects other formats, versions and malformed entries', async () => {
    const { manifest } = await publish();
    expect(await validateManifest(manifest)).not.toBeNull();
    expect(await validateManifest(null)).toBeNull();
    expect(await validateManifest('[]')).toBeNull();
    const reSign = async (unsigned: Omit<SnapshotManifest, 'integrity'>) => ({
      ...unsigned,
      integrity: { algorithm: 'sha256' as const, manifest: await manifestHash(unsigned) },
    });
    const { integrity: _integrity, ...unsigned } = manifest;
    expect(await validateManifest(await reSign({ ...unsigned, version: 2 as never }))).toBeNull();
    expect(
      await validateManifest(await reSign({ ...unsigned, format: 'other' as never }))
    ).toBeNull();
    const entry = unsigned.scopes['sets.pokemon.en'];
    const badEntries = [
      { ...entry, file: '../secrets.json' },
      { ...entry, sha256: 'f'.repeat(64) },
      { ...entry, rows: -1 },
      { ...entry, coverage: 'some' },
    ];
    for (const bad of badEntries) {
      const signed = await reSign({ ...unsigned, scopes: { 'sets.pokemon.en': bad as never } });
      expect(await validateManifest(signed)).toBeNull();
    }
  });

  it('says nothing is published when the host answers with its page instead of a manifest', async () => {
    const html = await readLastKnownGood('home', {
      baseUrl: BASE,
      fetchImpl: fakeFetch({
        [`${BASE}/manifest.json`]: {
          body: '<!doctype html><div id="root"></div>',
          contentType: 'text/html',
        },
      }),
      now: () => GENERATED,
    });
    expect(html).toEqual({ status: 'unavailable', scope: 'home', reason: 'not-published' });
    const missing = await readLastKnownGood('home', {
      baseUrl: BASE,
      fetchImpl: fakeFetch({}),
      now: () => GENERATED,
    });
    expect(missing.status === 'unavailable' && missing.reason).toBe('not-published');
  });

  it('separates an unreachable host and an unknown scope from a missing snapshot', async () => {
    const offline = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const unreachable = await readLastKnownGood('home', { baseUrl: BASE, fetchImpl: offline });
    expect(unreachable.status === 'unavailable' && unreachable.reason).toBe('unreachable');

    const { manifest, file, payloadBody } = await publish();
    const unknown = await readLastKnownGood('prices.per-card', {
      baseUrl: BASE,
      fetchImpl: fakeFetch(filesFor(manifest, file, payloadBody)),
      now: () => GENERATED,
    });
    expect(unknown.status === 'unavailable' && unknown.reason).toBe('unknown-scope');
    // Inherited object keys are not scopes.
    const inherited = await readLastKnownGood('toString', {
      baseUrl: BASE,
      fetchImpl: fakeFetch(filesFor(manifest, file, payloadBody)),
      now: () => GENERATED,
    });
    expect(inherited.status === 'unavailable' && inherited.reason).toBe('unknown-scope');
  });

  it('shows nothing it cannot verify on a page without Web Crypto', async () => {
    const { manifest, file, payloadBody } = await publish();
    const fetchImpl = fakeFetch(filesFor(manifest, file, payloadBody));
    const subtle = globalThis.crypto.subtle;
    Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
    try {
      const result = await readLastKnownGood('sets.pokemon.en', {
        baseUrl: BASE,
        fetchImpl,
        now: () => GENERATED,
      });
      expect(result).toEqual({
        status: 'unavailable',
        scope: 'sets.pokemon.en',
        reason: 'unverifiable',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis.crypto, 'subtle', { value: subtle, configurable: true });
    }
  });

  it('lets a screen cancel the read', async () => {
    const controller = new AbortController();
    const aborting = (async () => {
      controller.abort();
      throw new DOMException('The operation was aborted.', 'AbortError');
    }) as unknown as typeof fetch;
    await expect(
      readLastKnownGood('home', { baseUrl: BASE, fetchImpl: aborting, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
