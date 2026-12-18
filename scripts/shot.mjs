#!/usr/bin/env node
/**
 * Screenshot a local page with headless Chromium (or WebKit).
 *
 *   node scripts/shot.mjs <url> <out.png> [--w 1440] [--h 900] [--full]
 *        [--theme dark|light] [--game pokemon|onepiece] [--ls key=value ...] [--wait 1500]
 *        [--wait-for "css selector"] [--browser webkit] [--reduced-motion]
 *        [--click "css selector" ...] [--console]
 *
 * Only loopback URLs are accepted: this is a local review tool.
 */
import { chromium, webkit } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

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

const opt = { w: 1440, h: 900, full: false, wait: 1200, ls: [], click: [], browser: 'chromium' };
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
}

const engine = opt.browser === 'webkit' ? webkit : chromium;
const browser = await engine.launch();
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

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
if (opt.waitFor) await page.waitForSelector(opt.waitFor, { timeout: 20000 }).catch(() => {});
await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
for (const selector of opt.click) {
  await page.click(selector, { timeout: 5000 }).catch((e) => messages.push(`click failed: ${e.message}`));
}
await page.waitForTimeout(opt.wait);
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
await page.screenshot({ path: out, fullPage: opt.full });
if (opt.console && messages.length) console.log(messages.slice(0, 40).join('\n'));
console.log(`saved ${out} (${opt.w}x${opt.h}${opt.full ? ', full page' : ''})`);
await browser.close();
