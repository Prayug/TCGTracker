/**
 * The one boundary a model call crosses. Everything behind it is replaceable:
 * production uses Groq when a key is configured, tests use the fake provider,
 * and with no provider at all the layer writes deterministic copy.
 */
import { env } from '../config/env';

export interface ProviderRequest {
  system: string;
  user: string;
  maxTokens: number;
  temperature: number;
}

export interface ModelProvider {
  readonly name: string;
  readonly model: string;
  /** Resolves with the raw completion text. Must honour `signal`. */
  complete(request: ProviderRequest, signal: AbortSignal): Promise<string>;
}

export class ProviderTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Model provider did not answer within ${timeoutMs} ms`);
    this.name = 'ProviderTimeoutError';
  }
}

/** Runs a completion with a hard deadline and aborts the request when it passes. */
export async function completeWithTimeout(
  provider: ModelProvider,
  request: ProviderRequest,
  timeoutMs: number
): Promise<string> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // Settle first: aborting makes the provider reject too, and the caller
      // should see a timeout, not whatever error the abort produced.
      reject(new ProviderTimeoutError(timeoutMs));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([provider.complete(request, controller.signal), deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const GROQ_MODEL = 'llama-3.3-70b-versatile';
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export function createGroqProvider(
  apiKey: string,
  options: { model?: string; fetchImpl?: FetchLike } = {}
): ModelProvider {
  const model = options.model ?? GROQ_MODEL;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  return {
    name: 'groq',
    model,
    async complete(request, signal) {
      const response = await fetchImpl(GROQ_URL, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          temperature: request.temperature,
          max_tokens: request.maxTokens,
          response_format: { type: 'json_object' },
        }),
      });
      if (!response.ok) {
        // The body can echo the prompt; only the status is kept.
        throw new Error(`Groq API error ${response.status}`);
      }
      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const text = data?.choices?.[0]?.message?.content;
      return typeof text === 'string' ? text : '';
    },
  };
}

/** The configured provider, or `null` when no key is present (isolated mode, CI, local). */
export function resolveConfiguredProvider(): ModelProvider | null {
  const apiKey = env.apis.groq;
  return apiKey ? createGroqProvider(apiKey) : null;
}
