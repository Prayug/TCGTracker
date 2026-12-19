/**
 * A scripted model provider for tests and golden evaluations. It never opens
 * a socket. Each call takes the next scripted step; the requests it received
 * are kept so a test can assert on exactly what would have left the process.
 */
import type { ModelProvider, ProviderRequest } from '../provider';

export type FakeStep =
  | { kind: 'text'; text: string }
  | { kind: 'json'; value: unknown }
  | { kind: 'error'; message?: string }
  /** Never answers; resolves only by being aborted. */
  | { kind: 'hang' }
  | { kind: 'respond'; respond: (request: ProviderRequest) => string };

export interface FakeProvider extends ModelProvider {
  readonly requests: ProviderRequest[];
  /** Number of completed or failed calls. */
  readonly calls: number;
  enqueue(...steps: FakeStep[]): void;
}

export function createFakeProvider(
  steps: FakeStep[] = [],
  options: { name?: string; model?: string; repeatLast?: boolean } = {}
): FakeProvider {
  const queue = [...steps];
  const requests: ProviderRequest[] = [];
  let calls = 0;
  let last: FakeStep | undefined;

  return {
    name: options.name ?? 'fake',
    model: options.model ?? 'fake-model-1',
    requests,
    get calls() {
      return calls;
    },
    enqueue(...more) {
      queue.push(...more);
    },
    complete(request, signal) {
      requests.push(request);
      calls += 1;
      const step = queue.shift() ?? (options.repeatLast ? last : undefined);
      if (!step) return Promise.reject(new Error('fake provider has no scripted step'));
      last = step;
      switch (step.kind) {
        case 'text':
          return Promise.resolve(step.text);
        case 'json':
          return Promise.resolve(JSON.stringify(step.value));
        case 'respond':
          return Promise.resolve(step.respond(request));
        case 'error':
          return Promise.reject(new Error(step.message ?? 'fake provider is down'));
        case 'hang':
          return new Promise<string>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
      }
    },
  };
}
