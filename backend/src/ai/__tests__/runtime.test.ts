/**
 * The runtime around a model call: what may leave the process, whose cache an
 * answer lands in, and what happens when budgets run out or the provider keeps
 * failing. Nothing here opens a socket.
 */
import sqlite3 from 'sqlite3';
import { aiMigrations } from '../../db/migrationModules/ai';
import { CircuitBreaker, RateBudget } from '../budget';
import { MemoryAiCache, SqliteAiCache } from '../cache';
import { OutboundBlockedError } from '../privacy';
import { createGroqProvider } from '../provider';
import { AiTaskSpec, createAiRuntime, NoCheckableCopyError, runAiTask } from '../runner';
import { createFakeProvider, FakeStep } from '../testing/fakeProvider';
import type { AiResult, EvidenceItem } from '../types';

const T0 = Date.parse('2026-06-01T09:00:00Z');

function evidence(priceCents = 4250): EvidenceItem[] {
  return [
    {
      id: 'calc.price',
      source: 'market_data',
      tags: ['basis'],
      title: 'The market price on file',
      facts: [{ kind: 'money', key: 'price', label: 'Market price', cents: priceCents }],
      topics: ['price', 'priced'],
    },
    {
      id: 'own.cost',
      source: 'calculator',
      tags: ['basis'],
      title: 'What you paid for your copy',
      facts: [{ kind: 'money', key: 'paid', label: 'Price you paid', cents: 3000 }],
      topics: ['paid'],
      private: true,
    },
    {
      id: 'own.qty',
      source: 'calculator',
      tags: ['basis'],
      title: 'Copies in your vault',
      facts: [{ kind: 'count', key: 'qty', label: 'Copies owned', value: 2, unit: 'copies' }],
      topics: ['own', 'copies'],
      private: true,
    },
  ];
}

function priceOf(items: EvidenceItem[]): number {
  const fact = items.find((item) => item.id === 'calc.price')?.facts[0];
  if (fact?.kind !== 'money') throw new Error('test evidence needs a price');
  return fact.cents;
}

function spec(items: EvidenceItem[] = evidence()): AiTaskSpec {
  return {
    task: 'test_task',
    schemaVersion: 'test.v1',
    promptVersion: 'test-1',
    subject: {
      id: 'sv3pt5-199',
      entity: { type: 'card', id: 'sv3pt5-199', labels: ['Charizard ex', '151'] },
    },
    evidence: items,
    brief: 'Say what the card is priced at.',
    deterministic: () => [
      {
        text: `Charizard ex is priced at $${(priceOf(items) / 100).toFixed(2)}.`,
        evidence: ['calc.price'],
        role: 'summary',
      },
      ...(items.some((item) => item.id === 'own.cost')
        ? [
            {
              text: 'You paid $30.00 for your copy.',
              evidence: ['own.cost'],
              role: 'context' as const,
            },
          ]
        : []),
    ],
  };
}

const publicOnly = (priceCents = 4250) =>
  spec(evidence(priceCents).filter((item) => !item.private));

function says(text: string, ids: string[]): FakeStep {
  return {
    kind: 'json',
    value: {
      schema: 'test.v1',
      subject: 'sv3pt5-199',
      claims: [{ text, evidence: ids, role: 'summary' }],
    },
  };
}

const PRICED = says('Charizard ex is priced at $42.50.', ['calc.price']);

describe('private inventory data', () => {
  it('without consent it never reaches the provider, and the local copy still uses it', async () => {
    const provider = createFakeProvider([PRICED]);
    const runtime = createAiRuntime({ provider, clock: () => T0 });
    const result = await runAiTask(spec(), runtime, { userId: 7 });
    expect(provider.calls).toBe(0);
    expect(result.mode).toBe('deterministic');
    expect(result.fallbackReason).toBe('privacy_blocked');
    expect(result.text).toBe('Charizard ex is priced at $42.50. You paid $30.00 for your copy.');
  });

  it('with consent only the named items are sent, and never the account', async () => {
    const provider = createFakeProvider([
      {
        kind: 'json',
        value: {
          schema: 'test.v1',
          subject: 'sv3pt5-199',
          claims: [
            {
              text: 'Charizard ex is priced at $42.50.',
              evidence: ['calc.price'],
              role: 'summary',
            },
            { text: 'You own 2 copies.', evidence: ['own.qty'], role: 'context' },
          ],
        },
      },
    ]);
    const runtime = createAiRuntime({ provider, clock: () => T0 });
    const result = await runAiTask(spec(), runtime, {
      userId: 4242,
      consent: { sendPrivateSubset: true, evidenceIds: ['own.cost'] },
    });
    const sent = provider.requests[0].user;
    expect(sent).toContain('What you paid for your copy');
    expect(sent).toContain('$30.00');
    expect(sent).not.toContain('Copies in your vault');
    expect(sent).not.toContain('4242');
    expect(sent).not.toMatch(/user:|private/);
    // The model cannot cite what it was not shown.
    expect(result.mode).toBe('model');
    expect(result.withheld).toEqual([
      { index: 1, codes: ['unknown_evidence_id', 'unsupported_number'] },
    ]);
  });

  it("one account's answer is never served to another, even for the same card", async () => {
    const provider = createFakeProvider([PRICED], { repeatLast: true });
    const runtime = createAiRuntime({ provider, clock: () => T0 });
    const consent = { sendPrivateSubset: true as const, evidenceIds: ['own.cost', 'own.qty'] };
    const first = await runAiTask(spec(), runtime, { userId: 1, consent });
    const again = await runAiTask(spec(), runtime, { userId: 1, consent });
    const other = await runAiTask(spec(), runtime, { userId: 2, consent });
    expect(first.cached).toBe(false);
    expect(again.cached).toBe(true);
    expect(other.cached).toBe(false);
    expect(provider.calls).toBe(2);
  });

  it('private evidence without an account is refused, not guessed at', async () => {
    const runtime = createAiRuntime({ provider: createFakeProvider([PRICED]), clock: () => T0 });
    await expect(runAiTask(spec(), runtime)).rejects.toBeInstanceOf(OutboundBlockedError);
  });

  it('an embedded image or file never leaves in a prompt', async () => {
    const provider = createFakeProvider([PRICED]);
    const runtime = createAiRuntime({ provider, clock: () => T0 });
    const items = publicOnly().evidence.map((item) => ({
      ...item,
      untrustedText: `scan attached data:image/png;base64,${'iVBORw0KGgo'.repeat(5)}`,
    }));
    const result = await runAiTask(spec(items), runtime);
    expect(provider.calls).toBe(0);
    expect(result.fallbackReason).toBe('privacy_blocked');
  });
});

describe('caching by input version', () => {
  it('the same evidence is answered once; changed numbers are a new question', async () => {
    const provider = createFakeProvider([
      PRICED,
      says('Charizard ex is priced at $45.00.', ['calc.price']),
    ]);
    const runtime = createAiRuntime({ provider, clock: () => T0 });
    const first = await runAiTask(publicOnly(), runtime);
    const second = await runAiTask(publicOnly(), runtime);
    const moved = await runAiTask(publicOnly(4500), runtime);
    expect(provider.calls).toBe(2);
    expect(second).toEqual({ ...first, cached: true });
    expect(moved.text).toBe('Charizard ex is priced at $45.00.');
    expect(moved.inputVersion).not.toBe(first.inputVersion);
  });

  it('identical questions in flight share one call', async () => {
    const provider = createFakeProvider([PRICED], { repeatLast: true });
    const runtime = createAiRuntime({ provider, clock: () => T0 });
    const [a, b] = await Promise.all([
      runAiTask(publicOnly(), runtime),
      runAiTask(publicOnly(), runtime),
    ]);
    expect(provider.calls).toBe(1);
    expect(a).toEqual(b);
  });

  it('validated answers survive a restart through ai_output_cache, and expire', async () => {
    const db = new sqlite3.Database(':memory:');
    for (const migration of aiMigrations.filter((m) => m.name === 'ai_output_cache')) {
      await migration.up(db);
    }
    let now = T0;
    const clock = () => now;
    const provider = createFakeProvider([PRICED], { repeatLast: true });
    const first = await runAiTask(
      publicOnly(),
      createAiRuntime({ provider, clock, cache: new SqliteAiCache(() => db, clock) })
    );
    const restarted = createAiRuntime({
      provider,
      clock,
      cache: new SqliteAiCache(() => db, clock),
    });
    const second = await runAiTask(publicOnly(), restarted);
    expect(provider.calls).toBe(1);
    expect(second).toEqual({ ...first, cached: true });

    now += 8 * 24 * 60 * 60 * 1000;
    const stale = await runAiTask(publicOnly(), restarted);
    expect(stale.cached).toBe(false);
    expect(provider.calls).toBe(2);
    await new Promise<void>((resolve) => db.close(() => resolve()));
  });
});

describe('budgets and outages', () => {
  const budget = (limit: number, clock: () => number) =>
    new RateBudget({
      perScope: { limit, windowMs: 60 * 60 * 1000 },
      global: { limit: 100, windowMs: 60 * 60 * 1000 },
      clock,
    });

  it('a spent allowance falls back to deterministic copy instead of failing', async () => {
    const provider = createFakeProvider([PRICED], { repeatLast: true });
    const clock = () => T0;
    const runtime = createAiRuntime({ provider, clock, budget: budget(1, clock) });
    await runAiTask(publicOnly(4250), runtime);
    const result: AiResult = await runAiTask(publicOnly(4300), runtime);
    expect(provider.calls).toBe(1);
    expect(result.mode).toBe('deterministic');
    expect(result.fallbackReason).toBe('budget_exhausted');
    expect(result.text).toBe('Charizard ex is priced at $43.00.');
  });

  it('one account spending its allowance does not spend anyone else’s', async () => {
    const provider = createFakeProvider([
      PRICED,
      says('Charizard ex is priced at $43.00.', ['calc.price']),
    ]);
    const clock = () => T0;
    const runtime = createAiRuntime({ provider, clock, budget: budget(1, clock) });
    await runAiTask(publicOnly(4250), runtime, { userId: 1 });
    const spent = await runAiTask(publicOnly(4300), runtime, { userId: 1 });
    const fresh = await runAiTask(publicOnly(4300), runtime, { userId: 2 });
    expect(spent.fallbackReason).toBe('budget_exhausted');
    expect(fresh.fallbackReason).toBeUndefined();
    expect(fresh.mode).toBe('model');
  });

  it('a provider that keeps failing is left alone for a while, then probed once', async () => {
    let now = T0;
    const clock = () => now;
    const provider = createFakeProvider([
      { kind: 'error' },
      { kind: 'error' },
      { kind: 'error' },
      PRICED,
    ]);
    const runtime = createAiRuntime({
      provider,
      clock,
      breaker: new CircuitBreaker(3, 60_000, clock),
    });
    for (const cents of [4250, 4260, 4270]) {
      expect((await runAiTask(publicOnly(cents), runtime)).fallbackReason).toBe('provider_error');
    }
    const open = await runAiTask(publicOnly(4280), runtime);
    expect(open.fallbackReason).toBe('circuit_open');
    expect(provider.calls).toBe(3);

    now += 60_000;
    const probe = await runAiTask(publicOnly(4250), runtime);
    expect(probe.mode).toBe('model');
    expect(provider.calls).toBe(4);
  });

  it('a timed-out or failed call is not cached, so the next request tries again', async () => {
    const provider = createFakeProvider([{ kind: 'hang' }, PRICED]);
    const runtime = createAiRuntime({
      provider,
      clock: () => T0,
      timeoutMs: 30,
      cache: new MemoryAiCache(() => T0),
    });
    expect((await runAiTask(publicOnly(), runtime)).fallbackReason).toBe('timeout');
    expect((await runAiTask(publicOnly(), runtime)).mode).toBe('model');
  });
});

describe('the deterministic writer', () => {
  it('copy that fails its own checks is reported as a failure, never shown blank', async () => {
    const broken: AiTaskSpec = {
      ...publicOnly(),
      deterministic: () => [
        { text: 'Charizard ex is priced at $99.99.', evidence: ['calc.price'], role: 'summary' },
      ],
    };
    await expect(runAiTask(broken, createAiRuntime({ clock: () => T0 }))).rejects.toBeInstanceOf(
      NoCheckableCopyError
    );
  });
});

describe('outside text in a prompt', () => {
  it("third parties' emails, phone numbers, handles and links are redacted before sending", async () => {
    const provider = createFakeProvider([PRICED]);
    const runtime = createAiRuntime({ provider, clock: () => T0 });
    const items: EvidenceItem[] = [
      ...publicOnly().evidence,
      {
        id: 'sig.1',
        source: 'listing',
        tags: ['context'],
        title: 'Listing on file',
        facts: [],
        topics: ['listing'],
        untrustedText:
          'Mint copy, text 415-555-0134 or mail seller@example.com, see @card_guy and https://shop.example/x',
      },
    ];
    await runAiTask(spec(items), runtime);
    const sent = provider.requests[0].user;
    expect(sent).toContain('[phone]');
    expect(sent).toContain('[email]');
    expect(sent).toContain('[handle]');
    expect(sent).toContain('[link]');
    expect(sent).not.toMatch(/415-555-0134|seller@example\.com|@card_guy|shop\.example/);
  });
});

describe('the stored cache', () => {
  it('sweeps expired rows as writes accumulate', async () => {
    const db = new sqlite3.Database(':memory:');
    for (const migration of aiMigrations.filter((m) => m.name === 'ai_output_cache')) {
      await migration.up(db);
    }
    let now = T0;
    const cache = new SqliteAiCache(
      () => db,
      () => now
    );
    const result = await runAiTask(publicOnly(), createAiRuntime({ clock: () => T0 }));
    const meta = {
      task: 't',
      schemaVersion: 's',
      promptVersion: 'p',
      validatorVersion: 'v',
      scope: 'public',
      provider: 'fake',
      inputVersion: 'i',
    };
    await cache.set('short-lived', result, 10, meta);
    now += 1_000;
    for (let i = 1; i < SqliteAiCache.PRUNE_EVERY; i += 1) {
      await cache.set(`key-${i}`, result, 60_000, meta);
    }
    const count = await new Promise<number>((resolve, reject) =>
      db.get('SELECT COUNT(*) AS n FROM ai_output_cache', (err, row: { n: number }) =>
        err ? reject(err) : resolve(row.n)
      )
    );
    expect(count).toBe(SqliteAiCache.PRUNE_EVERY - 1);
    expect(await cache.get('short-lived')).toBeNull();
    await new Promise<void>((resolve) => db.close(() => resolve()));
  });
});

describe('the Groq adapter, with a stubbed fetch', () => {
  it('asks for one JSON object, sends the key only as a header, and keeps no error body', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const ok = createGroqProvider('test-key', {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"a":1}' } }] }), {
          status: 200,
        });
      },
    });
    const controller = new AbortController();
    const text = await ok.complete(
      { system: 'sys', user: 'usr', maxTokens: 10, temperature: 0.2 },
      controller.signal
    );
    expect(text).toBe('{"a":1}');
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ response_format: { type: 'json_object' }, max_tokens: 10 });
    expect(String(calls[0].init.body)).not.toContain('test-key');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
    expect(calls[0].init.signal).toBe(controller.signal);

    const failing = createGroqProvider('test-key', {
      fetchImpl: async () => new Response('echo of the prompt: usr', { status: 500 }),
    });
    await expect(
      failing.complete(
        { system: 's', user: 'usr', maxTokens: 10, temperature: 0 },
        controller.signal
      )
    ).rejects.toThrow(/^Groq API error 500$/);

    const odd = createGroqProvider('k', {
      fetchImpl: async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 7 } }] })),
    });
    expect(
      await odd.complete(
        { system: 's', user: 'u', maxTokens: 1, temperature: 0 },
        controller.signal
      )
    ).toBe('');
  });
});
