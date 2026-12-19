import fs from 'node:fs';
import path from 'node:path';
import { chromium, defineConfig, devices, webkit } from '@playwright/test';

/**
 * End-to-end suite: real browsers against the local production build, with
 * /api served by an isolated API on the sample database.
 *
 *   npm run e2e                         all browsers and sizes
 *   npm run e2e -- --project=chromium-desktop e2e/stories/routes.spec.ts
 *
 * By default Playwright starts both servers through scripts/e2e-env.sh. To
 * point the suite at an environment that is already running, set E2E_BASE_URL
 * (and E2E_MAIL_DIR to that instance's mail sink); only loopback URLs are
 * accepted.
 */
const apiPort = Number(process.env.E2E_API_PORT ?? 4240);
const webPort = Number(process.env.E2E_WEB_PORT ?? 4241);
const externalBaseUrl = process.env.E2E_BASE_URL;
const baseURL = externalBaseUrl ?? `http://127.0.0.1:${webPort}`;

const { hostname, port } = new URL(baseURL);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
  throw new Error(`E2E_BASE_URL must be a loopback address, got ${baseURL}`);
}
if ([port, String(apiPort), String(webPort)].includes('3001')) {
  throw new Error('Port 3001 belongs to the live backend. Pick other ports for the suite.');
}

const runName = process.env.E2E_RUN_NAME ?? 'e2e';
process.env.E2E_MAIL_DIR ??= `.isolated/run/${runName}/storage/mail`;

// WebKit projects run wherever the WebKit build is installed. A machine with
// only Chromium runs the Chromium projects and says so, instead of failing
// every WebKit test at launch. E2E_REQUIRE_WEBKIT=1 turns that into an error.
const webkitInstalled = fs.existsSync(webkit.executablePath());
if (!webkitInstalled) {
  if (process.env.E2E_REQUIRE_WEBKIT === '1') {
    throw new Error('WebKit is not installed for Playwright on this machine.');
  }
  console.warn('e2e: WebKit is not installed here; running the Chromium projects only.');
}

// Some machines ship one preinstalled Chromium that is not the build this
// Playwright version asks for. Use it rather than fail at launch; a download is
// never attempted. E2E_CHROMIUM_PATH names a binary explicitly.
function chromiumExecutable(): string | undefined {
  if (process.env.E2E_CHROMIUM_PATH) return process.env.E2E_CHROMIUM_PATH;
  if (fs.existsSync(chromium.executablePath())) return undefined;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const preinstalled = root ? path.join(root, 'chromium_headless_shell') : '';
  return preinstalled && fs.existsSync(preinstalled) ? preinstalled : undefined;
}
const chromiumPath = chromiumExecutable();
const chromiumLaunch = chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {};

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const desktop = { viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: 'e2e/stories',
  outputDir: '.isolated/e2e-results',
  // The machine also hosts the live site: stay well below its core count.
  workers: Number(process.env.E2E_WORKERS ?? 2),
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: '.isolated/e2e-report/report.json' }]],
  use: {
    baseURL,
    trace: process.env.E2E_TRACE === '1' ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: { ...devices['Desktop Chrome'], ...desktop, ...chromiumLaunch },
    },
    {
      name: 'chromium-phone',
      use: { ...devices['Pixel 5'], ...phone, deviceScaleFactor: 2, ...chromiumLaunch },
    },
    ...(webkitInstalled
      ? [
          { name: 'webkit-desktop', use: { ...devices['Desktop Safari'], ...desktop } },
          { name: 'webkit-phone', use: { ...devices['iPhone 13'], ...phone } },
        ]
      : []),
  ],
  webServer: externalBaseUrl
    ? undefined
    : [
        {
          command: 'scripts/e2e-env.sh api',
          url: `http://127.0.0.1:${apiPort}/api/health`,
          timeout: 240_000,
          reuseExistingServer: false,
          stdout: 'ignore',
          stderr: 'pipe',
        },
        {
          command: 'scripts/e2e-env.sh web',
          url: baseURL,
          timeout: 300_000,
          reuseExistingServer: false,
          stdout: 'ignore',
          stderr: 'pipe',
        },
      ],
});
