#!/usr/bin/env node
/**
 * Screenshot a local page with headless Chromium (or WebKit).
 *
 *   node scripts/shot.mjs <url> <out.png> [--w 1440] [--h 900] [--full]
 *        [--theme dark|light] [--game pokemon|onepiece] [--ls key=value ...] [--wait 1500]
 *        [--wait-for "css selector"] [--browser webkit] [--reduced-motion]
 *        [--click "css selector" ...] [--console] [--retries 4]
 *
 * A page that throws while loading or renders nothing is retried every 15 s
 * (a module may be mid-edit); what is left after the retries is printed as a WARNING.
 *
 * Only loopback URLs are accepted: this is a local review tool.
 */
import { chromium, webkit } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// On a shared machine, an optional local limiter (git-ignored) allows one browser
// at a time: when it is present, run under it. Without it this is a no-op.
{
  const limiter = fileURLToPath(new URL('../.isolated/bin/heavy', import.meta.url));
  if (!process.env.HEAVY_HELD && !process.env.HEAVY_OFF && fs.existsSync(limiter)) {
    const queued = spawnSync(
      limiter,
      ['run', '--pool', 'browser', '--', process.execPath, ...process.argv.slice(1)],
      { stdio: 'inherit' }
    );
    process.exit(queued.status ?? 1);
  }
}

const args = process.argv.slice(2);
const [url, out] = args;
if (!url || !out) {
  console.error('usage: shot.mjs <url> <out.png> [options]');
  process.exit(2);
}
const { hostname } = new URL(url);
if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
  console.error(`Refusing non-local URL: ${url}`);
  process.exit(2);
}

const opt = {
  w: 1440,
  h: 900,
  full: false,
  wait: 1200,
  ls: [],
  click: [],
  browser: 'chromium',
  retries: 4,
};
for (let i = 2; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--w') opt.w = Number(args[++i]);
  else if (a === '--h') opt.h = Number(args[++i]);
  else if (a === '--full') opt.full = true;
  else if (a === '--theme') opt.theme = args[++i];
  else if (a === '--game') opt.ls.push(`tcgtracker_game=${args[++i]}`);
  else if (a === '--ls') opt.ls.push(args[++i]);
  else if (a === '--wait') opt.wait = Number(args[++i]);
  else if (a === '--wait-for') opt.waitFor = args[++i];
  else if (a === '--browser') opt.browser = args[++i];
  else if (a === '--reduced-motion') opt.reducedMotion = true;
  else if (a === '--click') opt.click.push(args[++i]);
  else if (a === '--console') opt.console = true;
  else if (a === '--retries') opt.retries = Number(args[++i]);
}

const engine = opt.browser === 'webkit' ? webkit : chromium;
// When the Chromium build this Playwright version pins is not installed, use a
// preinstalled one: PW_CHROMIUM_PATH, or the path a managed container provides.
const preinstalled = [process.env.PW_CHROMIUM_PATH, '/opt/pw-browsers/chromium'].find(
  (candidate) => candidate && fs.existsSync(candidate)
);
const browser = await engine.launch(
  engine === chromium && preinstalled && !fs.existsSync(chromium.executablePath())
    ? { executablePath: preinstalled }
    : {}
);
const context = await browser.newContext({
  viewport: { width: opt.w, height: opt.h },
  deviceScaleFactor: opt.w <= 480 ? 2 : 1,
  isMobile: opt.browser !== 'webkit' && opt.w <= 480,
  hasTouch: opt.w <= 480,
  colorScheme: opt.theme === 'dark' ? 'dark' : 'light',
  reducedMotion: opt.reducedMotion ? 'reduce' : 'no-preference',
});
const storage = Object.fromEntries(
  opt.ls.map((pair) => {
    const idx = pair.indexOf('=');
    return [pair.slice(0, idx), pair.slice(idx + 1)];
  })
);
if (opt.theme) storage['tcg.theme'] ??= opt.theme;
await context.addInitScript((entries) => {
  for (const [k, v] of Object.entries(entries)) {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      /* storage unavailable */
    }
  }
}, storage);

const page = await context.newPage();
const messages = [];
page.on('console', (m) => {
  if (['error', 'warning'].includes(m.type())) messages.push(`${m.type()}: ${m.text()}`);
});
page.on('pageerror', (e) => messages.push(`pageerror: ${e.message}`));

const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));

// A page that throws while loading, or renders nothing, is usually a module
// someone is editing at this moment. Give it a few chances before reporting.
for (let attempt = 0; ; attempt += 1) {
  pageErrors.length = 0;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (opt.waitFor) await page.waitForSelector(opt.waitFor, { timeout: 20000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  const blank = await page
    .evaluate(() => (document.body?.innerText ?? '').trim().length === 0)
    .catch(() => false);
  if ((!blank && pageErrors.length === 0) || attempt >= opt.retries) {
    if (blank) console.log('WARNING: the page rendered no text');
    for (const message of pageErrors.slice(0, 3)) {
      console.log(`WARNING: page error after ${attempt + 1} tries: ${message}`);
    }
    break;
  }
  console.log(
    `retry ${attempt + 1}/${opt.retries}: ${blank ? 'blank page' : pageErrors[0]} (a file may be mid-edit); waiting 15s`
  );
  await page.waitForTimeout(15000);
}
for (const selector of opt.click) {
  await page
    .click(selector, { timeout: 5000 })
    .catch((e) => messages.push(`click failed: ${e.message}`));
}
await page.waitForTimeout(opt.wait);
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
await page.screenshot({ path: out, fullPage: opt.full });
if (opt.console && messages.length) console.log(messages.slice(0, 40).join('\n'));
console.log(`saved ${out} (${opt.w}x${opt.h}${opt.full ? ', full page' : ''})`);
await browser.close();
