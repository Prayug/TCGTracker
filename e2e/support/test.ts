/**
 * The suite's `test`: Playwright's, plus two things every story gets.
 *
 * 1. No outside network. Requests that leave the machine are stopped in the
 *    browser (card art is answered with a blank image so layout still settles).
 *    The API under test is isolated as well; this keeps the frontend honest.
 * 2. A health record per test: uncaught errors, unhandled promise rejections
 *    and failed same-origin API calls. A test fails at the end if anything was
 *    recorded that is not a documented unavailable-provider state.
 */
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { expectedFailureFor } from './expectedFailures';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// 1x1 transparent PNG.
const BLANK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

export interface ApiFailure {
  method: string;
  path: string;
  status: number | 'failed';
  detail?: string;
}

export class Health {
  readonly pageErrors: string[] = [];
  readonly rejections: string[] = [];
  readonly apiFailures: ApiFailure[] = [];
  readonly blockedHosts = new Set<string>();
  private readonly allowed: Array<{ path: string; status: number[]; reason: string }> = [];

  /** Declare a failure this test causes on purpose (for example a refused sign-in). */
  allow(path: string, status: number[], reason: string): void {
    this.allowed.push({ path, status, reason });
  }

  unexpectedApiFailures(): ApiFailure[] {
    return this.apiFailures.filter((failure) => {
      if (failure.status === 'failed') return true;
      const status = failure.status;
      if (expectedFailureFor(failure.path, status)) return false;
      return !this.allowed.some(
        (entry) => failure.path.startsWith(entry.path) && entry.status.includes(status)
      );
    });
  }

  assertClean(): void {
    expect(this.pageErrors, 'uncaught errors in the page').toEqual([]);
    expect(this.rejections, 'unhandled promise rejections').toEqual([]);
    expect(this.unexpectedApiFailures(), 'failed same-origin API calls').toEqual([]);
  }
}

function watch(page: Page, health: Health, origin: string): void {
  page.on('pageerror', (error) => {
    health.pageErrors.push(`${page.url()} :: ${error.message}`);
  });
  page.on('console', (message) => {
    // Browsers report an unhandled rejection as a console error with this text
    // when no handler claims it; `pageerror` does not cover every engine.
    if (message.type() === 'error' && /unhandled promise rejection/i.test(message.text())) {
      health.rejections.push(`${page.url()} :: ${message.text()}`);
    }
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) return;
    if (response.status() < 400) return;
    health.apiFailures.push({
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
    });
  });
  page.on('requestfailed', (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) return;
    const detail = request.failure()?.errorText ?? '';
    // A request the page itself cancelled (navigation, AbortController) is not a failure.
    if (/abort|cancel/i.test(detail)) return;
    health.apiFailures.push({
      method: request.method(),
      path: url.pathname,
      status: 'failed',
      detail,
    });
  });
}

async function isolate(context: BrowserContext, health: Health): Promise<void> {
  await context.route(
    (url) => !LOOPBACK.has(url.hostname),
    async (route) => {
      const request = route.request();
      health.blockedHosts.add(new URL(request.url()).hostname);
      if (request.resourceType() === 'image') {
        await route.fulfill({ status: 200, contentType: 'image/png', body: BLANK_PNG });
      } else {
        await route.abort('blockedbyclient');
      }
    }
  );
  await context.addInitScript(() => {
    window.addEventListener('unhandledrejection', (event) => {
      const reason = event.reason as { message?: string } | string | undefined;
      const text = typeof reason === 'string' ? reason : (reason?.message ?? String(reason));
      console.error(`Unhandled promise rejection: ${text}`);
    });
  });
}

/** Apply the suite's isolation and health recording to a browser context. */
export async function attach(
  context: BrowserContext,
  health: Health,
  origin: string
): Promise<void> {
  await isolate(context, health);
  for (const page of context.pages()) watch(page, health, origin);
  context.on('page', (page) => watch(page, health, origin));
}

interface Fixtures {
  health: Health;
  /** A second, separate browser session (another person or another device). */
  secondSession: () => Promise<{ context: BrowserContext; page: Page }>;
}

export const test = base.extend<Fixtures>({
  health: [
    async ({ context, baseURL }, use) => {
      const health = new Health();
      await attach(context, health, new URL(baseURL ?? 'http://127.0.0.1').origin);
      await use(health);
      health.assertClean();
    },
    { auto: true },
  ],

  secondSession: async ({ browser, health, baseURL, contextOptions }, use) => {
    const opened: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({ ...contextOptions, baseURL });
      opened.push(context);
      await attach(context, health, new URL(baseURL ?? 'http://127.0.0.1').origin);
      return { context, page: await context.newPage() };
    });
    for (const context of opened) await context.close();
  },
});

export { expect };
export type { Page, BrowserContext };
