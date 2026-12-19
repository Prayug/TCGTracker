#!/usr/bin/env node
/**
 * Route gallery: screenshot a list of local routes at several sizes, themes and
 * games with one browser, and write a contact sheet plus a JSON index with
 * console errors, failed requests and where each route ended up.
 *
 *   node scripts/gallery.mjs --base http://127.0.0.1:5183 --out .isolated/shots/after \
 *        [--plan scripts/gallery.routes.json] [--only home,card] [--sizes phone,desktop] \
 *        [--themes light,dark] [--browser webkit] [--full] [--wait 1500] [--ls key=value ...]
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

const SIZES = {
  phone: { width: 390, height: 844, scale: 2, mobile: true },
  small: { width: 360, height: 740, scale: 2, mobile: true },
  landscape: { width: 844, height: 390, scale: 2, mobile: true },
  tablet: { width: 768, height: 1024, scale: 1, mobile: false },
  laptop: { width: 1280, height: 800, scale: 1, mobile: false },
  desktop: { width: 1440, height: 900, scale: 1, mobile: false },
  wide: { width: 1920, height: 1080, scale: 1, mobile: false },
};

const argv = process.argv.slice(2);
const opt = {
  base: 'http://127.0.0.1:5183',
  out: '.isolated/shots/gallery',
  plan: 'scripts/gallery.routes.json',
  sizes: ['phone', 'desktop'],
  themes: ['light'],
  browser: 'chromium',
  full: false,
  wait: 1500,
  only: null,
  ls: [],
};
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--base') opt.base = argv[++i];
  else if (a === '--out') opt.out = argv[++i];
  else if (a === '--plan') opt.plan = argv[++i];
  else if (a === '--sizes') opt.sizes = argv[++i].split(',');
  else if (a === '--themes') opt.themes = argv[++i].split(',');
  else if (a === '--browser') opt.browser = argv[++i];
  else if (a === '--full') opt.full = true;
  else if (a === '--wait') opt.wait = Number(argv[++i]);
  else if (a === '--only') opt.only = argv[++i].split(',');
  else if (a === '--ls') opt.ls.push(argv[++i]);
  else {
    console.error(`unknown option ${a}`);
    process.exit(2);
  }
}

const { hostname } = new URL(opt.base);
if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
  console.error(`Refusing non-local base URL: ${opt.base}`);
  process.exit(2);
}
for (const size of opt.sizes) {
  if (!SIZES[size]) {
    console.error(`unknown size ${size}; use one of ${Object.keys(SIZES).join(', ')}`);
    process.exit(2);
  }
}

/** Plan: [{ name, path, games?: ['pokemon','onepiece'], waitFor?: selector }] */
const plan = JSON.parse(fs.readFileSync(opt.plan, 'utf8')).filter(
  (r) => !opt.only || opt.only.includes(r.name)
);
fs.mkdirSync(opt.out, { recursive: true });

const extraStorage = Object.fromEntries(
  opt.ls.map((pair) => {
    const idx = pair.indexOf('=');
    return [pair.slice(0, idx), pair.slice(idx + 1)];
  })
);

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
const index = [];

for (const route of plan) {
  for (const game of route.games ?? ['pokemon']) {
    for (const sizeName of opt.sizes) {
      for (const theme of opt.themes) {
        const size = SIZES[sizeName];
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: size.scale,
          isMobile: opt.browser !== 'webkit' && size.mobile,
          hasTouch: size.mobile,
          colorScheme: theme === 'dark' ? 'dark' : 'light',
        });
        await context.addInitScript(
          (entries) => {
            for (const [k, v] of Object.entries(entries)) {
              try {
                window.localStorage.setItem(k, v);
              } catch {
                /* storage unavailable */
              }
            }
          },
          { 'tcg.theme': theme, tcgtracker_game: game, ...extraStorage }
        );
        const page = await context.newPage();
        const consoleErrors = [];
        const failedRequests = [];
        page.on('console', (m) => {
          if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300));
        });
        page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 300)}`));
        page.on('response', (r) => {
          if (r.status() >= 400) failedRequests.push(`${r.status()} ${new URL(r.url()).pathname}`);
        });
        page.on('requestfailed', (r) => {
          const reason = r.failure()?.errorText ?? 'failed';
          if (!reason.includes('ERR_ABORTED')) {
            failedRequests.push(`${reason} ${new URL(r.url()).pathname}`);
          }
        });

        const file = `${route.name}__${game}__${sizeName}__${theme}.png`;
        const started = performance.now();
        let error = null;
        try {
          await page.goto(new URL(route.path, opt.base).href, {
            waitUntil: 'domcontentloaded',
            timeout: 45000,
          });
          if (route.waitFor) {
            await page.waitForSelector(route.waitFor, { timeout: 20000 }).catch(() => {});
          }
          await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
          await page.waitForTimeout(opt.wait);
          await page.screenshot({ path: path.join(opt.out, file), fullPage: opt.full });
        } catch (e) {
          error = String(e.message ?? e).slice(0, 300);
        }
        const entry = {
          name: route.name,
          path: route.path,
          game,
          size: sizeName,
          theme,
          file: error ? null : file,
          endedAt: new URL(page.url()).pathname,
          title: await page.title().catch(() => ''),
          seconds: Math.round((performance.now() - started) / 100) / 10,
          horizontalOverflow: await page
            .evaluate(
              () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
            )
            .catch(() => null),
          consoleErrors: [...new Set(consoleErrors)].slice(0, 10),
          failedRequests: [...new Set(failedRequests)].slice(0, 15),
          error,
        };
        index.push(entry);
        const flags = [
          entry.error ? 'ERROR' : '',
          entry.endedAt !== route.path.split('?')[0].split('#')[0] ? `-> ${entry.endedAt}` : '',
          entry.horizontalOverflow ? 'h-overflow' : '',
          entry.consoleErrors.length ? `${entry.consoleErrors.length} console` : '',
          entry.failedRequests.length ? `${entry.failedRequests.length} failed` : '',
        ]
          .filter(Boolean)
          .join(', ');
        console.log(`${file}  ${entry.seconds}s${flags ? `  [${flags}]` : ''}`);
        await context.close();
      }
    }
  }
}
await browser.close();

fs.writeFileSync(path.join(opt.out, 'index.json'), JSON.stringify(index, null, 2));

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
  );
const groups = new Map();
for (const e of index) {
  const key = `${e.name} (${e.game})`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(e);
}
const html = `<!doctype html>
<meta charset="utf-8">
<title>Route gallery</title>
<style>
  body { font: 14px/1.4 system-ui, sans-serif; margin: 24px; color: #1c1c1c; background: #f4f2ec; }
  h2 { font-size: 15px; margin: 28px 0 8px; }
  .row { display: flex; gap: 16px; align-items: flex-start; overflow-x: auto; padding-bottom: 8px; }
  figure { margin: 0; flex: none; }
  img { display: block; max-height: 520px; border: 1px solid #c9c4b6; background: #fff; }
  figcaption { font-size: 12px; color: #55524a; margin-top: 4px; max-width: 420px; }
  .bad { color: #a12a1a; }
</style>
<h1>Route gallery</h1>
<p>${esc(opt.base)} · ${esc(opt.browser)} · ${index.length} captures</p>
${[...groups.entries()]
  .map(
    ([key, entries]) => `<h2>${esc(key)} <code>${esc(entries[0].path)}</code></h2>
<div class="row">${entries
      .map(
        (
          e
        ) => `<figure>${e.file ? `<img loading="lazy" src="${esc(e.file)}" alt="${esc(key)} at ${esc(e.size)}, ${esc(e.theme)}">` : ''}
<figcaption>${esc(e.size)} · ${esc(e.theme)} · ${e.seconds}s${
          e.error ? ` · <span class="bad">${esc(e.error)}</span>` : ''
        }${e.horizontalOverflow ? ' · <span class="bad">horizontal overflow</span>' : ''}${
          e.consoleErrors.length
            ? ` · <span class="bad">${e.consoleErrors.length} console errors</span>`
            : ''
        }${
          e.failedRequests.length
            ? ` · <span class="bad">${e.failedRequests.length} failed requests</span>`
            : ''
        }</figcaption></figure>`
      )
      .join('')}</div>`
  )
  .join('\n')}
`;
fs.writeFileSync(path.join(opt.out, 'index.html'), html);
console.log(`wrote ${path.join(opt.out, 'index.html')} and index.json`);
