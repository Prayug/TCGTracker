/**
 * Real-browser acceptance run of Card Show Mode against a private API.
 *
 *   node src/features/show/__tests__/show.browser.mjs <web-url> <api-url> <mail-dir> [--shots dir]
 *
 * Local URLs only. Registers a disposable collector, then plays the brief's
 * story on a 390 px phone: $300 budget; $60, $40 and an unknown; a $90
 * bundle; $10 on the unknown gives $48 and $32 and leaves $210. The two
 * reference values are pinned by rewriting the amount of two real quote
 * responses (the seed's invented prices are not $60 and $40); the unknown is
 * a seeded print with no price at all. Then: the seller payload holds only the
 * agreed cards and offer; the purchase is queued offline, its first answer is
 * lost after the server recorded it, two reloads later exactly one transaction
 * exists; undo reverses lots and budget.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [web, api, mailDir] = process.argv.slice(2);
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
for (const url of [web, api]) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(url ?? ''))
    throw new Error(`Local URLs only: ${url}`);
}
if (shots) fs.mkdirSync(shots, { recursive: true });

const PINNED = { 'swsh7-94': 6_000, 'swsh7-110': 4_000 };
const SELLER_KEYS = new Set([
  'contractVersion',
  'cards',
  'tradeCards',
  'offer',
  'createdAt',
  'expiresAt',
  'name',
  'game',
  'setName',
  'number',
  'variant',
  'condition',
  'quantity',
  'imageUrl',
  'cashCents',
  'tradeCreditCents',
  'totalCents',
]);

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

async function registerCollector() {
  const stamp = Date.now();
  const email = `show-${stamp}@example.test`;
  const password = `Show-pass-${stamp}`;
  const res = await fetch(`${api}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: `show${stamp}`, email, password }),
  });
  if (!res.ok) throw new Error(`register ${res.status}`);
  for (let i = 0; i < 20; i += 1) {
    const files = fs.readdirSync(mailDir).sort().reverse();
    for (const file of files) {
      const mail = JSON.parse(fs.readFileSync(path.join(mailDir, file), 'utf8'));
      if (String(mail.to).includes(email)) {
        const token = /token=([A-Za-z0-9_-]+)/.exec(mail.text)?.[1];
        const verified = await fetch(`${api}/api/auth/verify-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        if (!verified.ok) throw new Error(`verify ${verified.status}`);
        return { email, password };
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('no verification mail');
}

const browser = await chromium.launch(
  process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}
);
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
});
// Other engineers edit this tree while the run is going; keep their hot reloads out of this page.
await context.routeWebSocket(
  (url) => url.port === new URL(web).port,
  () => {}
);
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
let shotNo = 0;
const shot = async (name) => {
  if (!shots) return;
  shotNo += 1;
  await page.screenshot({
    path: path.join(shots, `${String(shotNo).padStart(2, '0')}-${name}.png`),
    fullPage: true,
  });
};

try {
  const user = await registerCollector();
  const login = await context.request.post(`${web}/api/auth/login`, { data: user });
  check('disposable collector signs in', login.ok());

  await page.route('**/api/quotes/card/**', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    if (PINNED[id] && json?.data?.quote?.amount) {
      json.data.quote.status = 'resolved';
      json.data.quote.amount = { ...json.data.quote.amount, minor: PINNED[id] };
    }
    await route.fulfill({ response, json });
  });

  await page.goto(`${web}/show`);
  await page.getByLabel('Budget for the day').fill('300');
  await shot('start-phone');
  await page.getByRole('button', { name: 'Start at the table' }).click();
  await page.getByLabel('Add a card from the table').waitFor();

  const add = async (term, cardId) => {
    await page.getByLabel('Add a card from the table').fill(term);
    await page.locator(`button[data-card-id="${cardId}"]`).click({ timeout: 20_000 });
    await page.locator('[data-testid="stack"] li').filter({ hasText: '' }).last().waitFor();
  };
  await add('Umbreon V', 'swsh7-94');
  await page.getByText('$60.00').first().waitFor();
  await add('Rayquaza V', 'swsh7-110');
  await page.getByText('$40.00').first().waitFor();
  await add('Gordie', 'swsh7-152');
  await page.getByText('No market price.').waitFor();
  const withheld = await page.locator('[data-testid="max-offer"]').innerText();
  check('an unknown withholds the maximum offer', /Withheld/.test(withheld));
  await shot('stack-unknown');

  await page.getByRole('button', { name: 'Leave it out' }).click();
  await page.waitForFunction(() =>
    /\$90\.00/.test(document.querySelector('[data-testid="max-offer"]')?.textContent ?? '')
  );
  check('leaving the unknown out gives 90% of $100', true);

  await add('Umbreon VMAX', 'swsh7-215');
  await page.waitForFunction(() =>
    /budget/.test(document.querySelector('[data-testid="max-offer"]')?.textContent ?? '')
  );
  const capped = await page.locator('[data-testid="max-offer"]').innerText();
  check(
    'a big card raises the maximum to the budget cap',
    /\$300\.00/.test(capped),
    capped.replace(/\s+/g, ' ')
  );
  await page.getByRole('button', { name: 'Remove Umbreon VMAX from the table' }).click();
  await page.waitForFunction(() =>
    /\$90\.00/.test(document.querySelector('[data-testid="max-offer"]')?.textContent ?? '')
  );
  check('removing it revises the maximum offer back to $90.00', true);

  await page.getByLabel("Seller's bundle price").fill('90');
  await page.locator('.fixed').getByRole('button', { name: 'Make this offer' }).click();
  await page.locator('[data-testid="offer-review"]').waitFor();
  await page.getByLabel('What Gordie cost within the bundle').fill('10');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="lot-line"]').length === 3
  );
  const lots = await page.locator('[data-testid="lot-line"]').allInnerTexts();
  const joined = lots.join(' | ');
  check(
    '$10 on the unknown splits $48 and $32',
    /Umbreon V\s*\$48\.00/.test(joined) &&
      /Rayquaza V\s*\$32\.00/.test(joined) &&
      /Gordie\s*\$10\.00/.test(joined),
    joined.replace(/\s+/g, ' ')
  );
  const after = await page.locator('[data-testid="budget-after"]').innerText();
  check('the preview leaves $210', /\$300\.00 → \$210\.00/.test(after), after);
  await shot('offer-review');

  await page.getByRole('button', { name: 'Show the seller' }).click();
  const link = await page.locator('a[href*="/show/offer/"]').getAttribute('href');
  const token = link.split('/show/offer/')[1];
  const payload = await (await context.request.get(`${web}/api/show/offer/${token}`)).json();
  const keys = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object')
      for (const [k, inner] of Object.entries(v)) {
        keys.add(k);
        walk(inner);
      }
  };
  walk(payload.data);
  const extra = [...keys].filter((k) => !SELLER_KEYS.has(k));
  check(
    'seller payload holds only the card list and offer',
    extra.length === 0 &&
      payload.data.cards.length === 3 &&
      payload.data.offer.totalCents === 9_000,
    extra.join(',') || 'keys ok'
  );
  const raw = JSON.stringify(payload);
  check(
    'seller payload carries no budget, cost or reference',
    !/budget|reference|unitCents|ask|ceiling|lotId|traceRef/i.test(raw)
  );
  const seller = await context.newPage();
  await seller.setViewportSize({ width: 390, height: 844 });
  await seller.goto(link);
  await seller.locator('[data-testid="seller-total"]').waitFor();
  if (shots)
    await seller.screenshot({ path: path.join(shots, `seller-phone.png`), fullPage: true });
  await seller.close();

  // Offline at the moment of the decision.
  await context.setOffline(true);
  await page.locator('.fixed').getByRole('button', { name: 'Record purchase' }).click();
  await page.getByText('No signal. The purchase is saved on this device').waitFor();
  await shot('offline-queued');
  const queued = await page.evaluate(() => {
    // The outbox is kept per account: tcg.show.outbox.v1:u<id>.
    const key = Object.keys(localStorage).find((k) => k.startsWith('tcg.show.outbox.v1:u'));
    return key ? (JSON.parse(localStorage.getItem(key) ?? '{}').entries?.length ?? 0) : 0;
  });
  check('the purchase waits in the outbox while offline', queued >= 1, `${queued} queued`);

  // First reconnect: the server records it but the answer never arrives.
  let accepts = 0;
  const bodies = [];
  await page.route('**/api/show/**/accept', async (route) => {
    accepts += 1;
    bodies.push(route.request().postData());
    if (accepts === 1) {
      await route.fetch();
      await route.abort('connectionreset');
      return;
    }
    await route.continue();
  });
  await context.setOffline(false);
  await page.reload();
  await page.waitForTimeout(2_500);
  // Second reconnect.
  await page.reload();
  await page.locator('[data-testid="transaction"]').first().waitFor({ timeout: 20_000 });
  const txCount = await page.locator('[data-testid="transaction"]').count();
  check(
    'two reconnects record exactly one transaction',
    txCount === 1 && accepts >= 2,
    `${accepts} accept requests, ${txCount} transaction`
  );
  check('every retry resent the identical body', new Set(bodies).size === 1);
  await page.waitForFunction(() =>
    /\$210/.test(document.querySelector('[data-testid="budget-left"]')?.textContent ?? '')
  );
  check('budget left reads $210.00', true);

  const lotsRes = await (
    await context.request.get(`${web}/api/portfolio/vault/lots?game=pokemon`)
  ).json();
  const lotList = (lotsRes.data?.lots ?? lotsRes.lots ?? lotsRes.data ?? []).filter(
    (lot) => String(lot.lotId).startsWith('show-') && !lot.deletedAt
  );
  const costs = lotList
    .map((lot) => lot.cost?.unitCents)
    .sort((a, b) => a - b)
    .join(',');
  check('the vault holds three lots at $10, $32 and $48', costs === '1000,3200,4800', costs);

  await page.getByRole('button', { name: 'Add it up' }).click();
  await page.locator('[data-testid="day-summary"]').waitFor();
  const summary = await page.locator('[data-testid="day-summary"]').innerText();
  check(
    'the day summary reconciles',
    /Cards bought\s*3/.test(summary) &&
      /Cash spent\s*\$90\.00/.test(summary) &&
      /Budget left\s*\$210\.00/.test(summary) &&
      /\+\$20\.00/.test(summary),
    summary.replace(/\s+/g, ' ').slice(0, 200)
  );
  await shot('bought-summary');

  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForFunction(
    () => /\$300/.test(document.querySelector('[data-testid="budget-left"]')?.textContent ?? ''),
    null,
    { timeout: 20_000 }
  );
  const lotsAfter = await (
    await context.request.get(`${web}/api/portfolio/vault/lots?game=pokemon`)
  ).json();
  const live = (lotsAfter.data?.lots ?? lotsAfter.lots ?? lotsAfter.data ?? []).filter(
    (lot) => String(lot.lotId).startsWith('show-') && !lot.deletedAt
  );
  check(
    'undo returns the budget to $300.00 and removes the lots',
    live.length === 0,
    `${live.length} live show lots`
  );
  await shot('undone');

  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => localStorage.setItem('tcg.theme', t), theme);
    await page.emulateMedia({ colorScheme: theme });
    for (const [w, h, label] of [
      [390, 844, 'phone'],
      [1440, 900, 'desktop'],
    ]) {
      await page.setViewportSize({ width: w, height: h });
      await page.reload();
      await page.locator('[data-testid="max-offer"]').waitFor();
      await page.waitForTimeout(600);
      if (shots)
        await page.screenshot({
          path: path.join(shots, `final-${label}-${theme}.png`),
          fullPage: false,
        });
      // The seller's screen in the same theme and size.
      const sellerPage = await context.newPage();
      await sellerPage.emulateMedia({ colorScheme: theme });
      await sellerPage.setViewportSize({ width: w, height: h });
      await sellerPage.goto(link);
      await sellerPage.locator('[data-testid="seller-total"]').waitFor();
      if (shots)
        await sellerPage.screenshot({ path: path.join(shots, `seller-${label}-${theme}.png`) });
      await sellerPage.close();
    }
  }
  check('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (error) {
  check('run completed', false, error instanceof Error ? error.message : String(error));
  await shot('failure');
} finally {
  await browser.close();
}
const failed = checks.filter((c) => !c.ok);
console.log(`${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
