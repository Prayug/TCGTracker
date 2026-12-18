#!/usr/bin/env node
/**
 * Real-browser check of the catalog filters, run by hand against a local dev
 * server (it is not part of the vitest suite, which has no layout engine):
 *
 *   node src/pages/__tests__/browse.browser.mjs [base-url] [--shots dir] [--query words]
 *
 * Covers what jsdom cannot: real focus order and the drawer's focus trap,
 * 44px touch targets, scroll restoration after Back and reload. Exits 1 if
 * any expectation failed, after printing every result.
 *
 * --query is a search with more than 120 matches in the database behind the
 * server (default "pikachu"; a small fixture catalog needs a set name instead).
 * PW_CHROMIUM_PATH points at a preinstalled Chromium when the pinned build is absent.
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const base = (args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5183').replace(/\/$/, '');
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? (args[at + 1] ?? null) : null;
};
const shots = option('--shots');
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) {
  console.error(`Refusing non-local URL: ${base}`);
  process.exit(2);
}
if (shots) fs.mkdirSync(shots, { recursive: true });

const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

/** A step that throws (a timeout, a missing control) fails its section; later sections still run. */
async function section(name, run) {
  try {
    await run();
  } catch (error) {
    check(`${name}: ran to the end`, false, String(error?.message ?? error).split('\n')[0]);
  }
}

const QUERY = (option('--query') ?? 'pikachu').trim();
/** The results heading for the search, e.g. `1,204 Pokémon cards match “pikachu”`. */
const matchesQuery = (prefix = '') =>
  new RegExp(`${prefix}cards match “${QUERY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}”`);
const browser = await chromium.launch(
  process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}
);

async function open({ width, height, theme = 'light', game = 'pokemon' }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: width <= 480 ? 2 : 1,
    isMobile: width <= 480,
    hasTouch: width <= 480,
    colorScheme: theme,
  });
  await context.addInitScript(
    ([t, g]) => {
      localStorage.setItem('tcg.theme', t);
      localStorage.setItem('tcgtracker_game', g);
    },
    [theme, game]
  );
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  // The dev server reloads the page when someone saves a file; say so, since it resets a flow.
  page.on('console', (m) => {
    if (/\[vite\] (hot updated|page reload)/.test(m.text())) console.log(`NOTE  ${m.text()}`);
  });
  return { context, page };
}

/** Focus moves a frame after a panel opens or closes; allow it a moment before reading. */
const focused = (locator) =>
  locator.evaluate(
    (el) =>
      new Promise((resolve) => {
        const stop = Date.now() + 3000;
        const tick = () =>
          el === document.activeElement || Date.now() > stop
            ? resolve(el === document.activeElement)
            : requestAnimationFrame(tick);
        tick();
      })
  );
/** The address after history has settled (Back and Escape navigate asynchronously). */
const searchWhenSettled = async (page, expected) => {
  await page
    .waitForFunction((want) => location.search === want, expected, { timeout: 3000 })
    .catch(() => {});
  return new URL(page.url()).search;
};
const activeLabel = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el
      ? `${el.tagName.toLowerCase()}#${el.id}|${(el.textContent ?? '').trim().slice(0, 30)}`
      : '';
  });
const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
};
const landingFilters = (page) => page.locator('header').getByRole('button', { name: 'Filters' });
const rail = (page) => page.getByRole('complementary', { name: 'Catalog filters' });
const drawer = (page) => page.getByRole('dialog', { name: 'Catalog filters' });

/* ───────────── wide screen ───────────── */
await section('wide screen', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.goto(`${base}/browse`);
  await landingFilters(page).waitFor();

  // Era counts: while the set list is loading the buttons must not claim 0 sets.
  const eras = page.getByRole('group', { name: 'Era' });
  if (await eras.count()) {
    const seen = await eras.evaluate(
      (el) =>
        new Promise((resolve) => {
          const samples = [el.textContent ?? ''];
          const stop = Date.now() + 15000;
          const tick = () => {
            samples.push(el.textContent ?? '');
            if (el.getAttribute('aria-busy') === 'false' || Date.now() > stop) resolve(samples);
            else requestAnimationFrame(tick);
          };
          tick();
        })
    );
    const final = seen[seen.length - 1];
    const falseZero = seen.some((text) => /Vintage0|Mid-era0|Modern0/.test(text) && text !== final);
    check('era counts never read 0 before the real totals', !falseZero, final.replace(/\s+/g, ' '));
  }

  await landingFilters(page).click();
  await rail(page).waitFor();
  check('Filters on the empty catalog opens the filter rail', await rail(page).isVisible());
  check(
    'Filters does not focus the search box',
    !(await page.evaluate(() => document.activeElement?.id === 'catalog-q')),
    await activeLabel(page)
  );
  check('the address records the open panel', new URL(page.url()).search === '?panel=filters');
  await rail(page).getByRole('group', { name: 'Set' }).waitFor();
  const firstSet = rail(page).getByRole('group', { name: 'Set' }).getByRole('radio').nth(1);
  check(
    'set options carry whole-catalog counts',
    /\d+ cards?$/.test(
      (await firstSet.getAttribute('aria-label')) ??
        (await firstSet.evaluate((el) => el.closest('label')?.textContent ?? ''))
    )
  );
  await shot(page, 'flow-empty-filters-open');

  await page.keyboard.press('Escape');
  await rail(page).waitFor({ state: 'detached' });
  check('Escape closes the rail', (await rail(page).count()) === 0);
  check('Escape returns focus to the Filters control', await focused(landingFilters(page)));
  const afterEscape = await searchWhenSettled(page, '');
  check('Escape restores the plain address', afterEscape === '', afterEscape);

  await landingFilters(page).click();
  await rail(page).waitFor();
  await page.goBack();
  await rail(page).waitFor({ state: 'detached' });
  check('Back closes the rail and restores focus', await focused(landingFilters(page)));

  // URL round trip: a filter chosen before any search survives a reload.
  await landingFilters(page).click();
  await rail(page).getByRole('group', { name: 'Set' }).waitFor();
  // The address owns the checked state, so the radio settles a frame after the click.
  await rail(page).getByRole('radio', { name: '$150 and up' }).click();
  await page.getByText(/cards? match these filters/).waitFor();
  check(
    'the chosen price band is checked once results appear',
    await rail(page).getByRole('radio', { name: '$150 and up' }).isChecked()
  );
  const filteredLine = await page.getByText(/cards? match these filters/).textContent();
  check(
    'a price filter before any search lists the catalog',
    /^[\d,]+( of [\d,]+)? Pokémon cards match/.test(filteredLine ?? ''),
    filteredLine ?? ''
  );
  check(
    'the chosen radio keeps focus when results appear',
    await focused(rail(page).getByRole('radio', { name: '$150 and up' }))
  );
  await page.reload();
  await page.getByText(/cards? match these filters/).waitFor();
  check(
    'reload keeps the panel and the filter',
    (await rail(page).getByRole('radio', { name: '$150 and up' }).isChecked()) &&
      (await page.getByText(/cards? match these filters/).textContent()) === filteredLine
  );
  await shot(page, 'flow-filtered-no-search');

  // Typing a first search keeps the caret in the search box across the layout change.
  await page.goto(`${base}/browse`);
  await page.getByLabel('Search the catalog').click();
  await page.keyboard.type(QUERY, { delay: 40 });
  await page.getByText(matchesQuery()).waitFor();
  check(
    'the search box keeps focus when results replace the landing page',
    await page.evaluate(() => document.activeElement?.id === 'catalog-q')
  );
  const line = (await page.getByText(matchesQuery()).textContent()) ?? '';
  const total = Number((line.match(/^([\d,]+)/)?.[1] ?? '0').replace(/,/g, ''));
  check('the total covers every match, not one page', total > 60, line);

  // Full-universe filter: the facet count equals the filtered total.
  const rarity = rail(page).getByRole('group', { name: 'Rarity' }).locator('label').nth(1);
  const rarityText = ((await rarity.locator('.sr-only').textContent()) ?? '').trim();
  const facetCount = Number((rarityText.match(/^([\d,]+) cards?$/)?.[1] ?? '').replace(/,/g, ''));
  await rarity.click();
  await page.getByText(/^[\d,]+ of [\d,]+ Pokémon cards match/).waitFor();
  const filtered =
    (await page.getByText(/^[\d,]+ of [\d,]+ Pokémon cards match/).textContent()) ?? '';
  check(
    'a facet count equals the total it filters to',
    facetCount > 0 && filtered.startsWith(`${facetCount.toLocaleString('en-US')} of `),
    `${rarityText} -> ${filtered}`
  );
  await page.keyboard.press('Escape');
  check(
    'Escape in the standing rail steps back to its toggle',
    await focused(page.getByRole('button', { name: /Hide filters/ }))
  );
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByText(line).waitFor();
  check('Clear all restores the unfiltered total', true);
  await shot(page, 'flow-search-results');

  // Visit a card and come back: same rows, same scroll, focus on the tile.
  await page.goto(`${base}/browse?q=${encodeURIComponent(QUERY)}&view=list`);
  await page.getByText(/^Showing 60 of/).waitFor();
  await page.mouse.wheel(0, 20000);
  await page.getByText(/^Showing 120 of/).waitFor();
  const row = page.locator('tr[data-card-id]').nth(95);
  const cardId = await row.getAttribute('data-card-id');
  await row.scrollIntoViewIfNeeded();
  const yBefore = await page.evaluate(() => window.scrollY);
  await row.getByRole('button').first().click();
  await page.waitForURL(/\/card\//);
  await page.goBack();
  await page.getByText(/^Showing 120 of/).waitFor();
  await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 8, yBefore).catch(() => {});
  const yAfter = await page.evaluate(() => window.scrollY);
  check('Back restores the loaded rows', (await page.locator('tr[data-card-id]').count()) >= 120);
  check(
    'Back restores the scroll position',
    Math.abs(yAfter - yBefore) < 8,
    `${yBefore} -> ${yAfter}`
  );
  check(
    'Back restores focus to the opened card',
    await page.evaluate(
      (id) =>
        document.activeElement?.closest('[data-card-id]')?.getAttribute('data-card-id') === id,
      cardId
    )
  );
  await page.reload();
  await page.getByText(/^Showing 120 of/).waitFor();
  await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 8, yBefore).catch(() => {});
  const yReload = await page.evaluate(() => window.scrollY);
  check(
    'reload restores rows and scroll',
    Math.abs(yReload - yBefore) < 8,
    `${yBefore} -> ${yReload}`
  );
  await context.close();
});

/* ───────────── phone ───────────── */
await section('phone', async () => {
  const { context, page } = await open({ width: 390, height: 844 });
  await page.goto(`${base}/browse`);
  await landingFilters(page).waitFor();
  await landingFilters(page).tap();
  await drawer(page).waitFor();
  check('Filters on the empty catalog opens the drawer on a phone', await drawer(page).isVisible());
  await drawer(page).getByRole('group', { name: 'Set' }).waitFor();
  check(
    'the drawer takes focus',
    await drawer(page).evaluate((el) => el.contains(document.activeElement))
  );

  // Focus trap: Tab many times, forwards and backwards, and focus never leaves the dialog.
  let escaped = false;
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press(i % 9 === 8 ? 'Shift+Tab' : 'Tab');
    if (!(await drawer(page).evaluate((el) => el.contains(document.activeElement)))) escaped = true;
  }
  check('Tab stays inside the drawer', !escaped);

  const small = await drawer(page).evaluate((el) =>
    Array.from(el.querySelectorAll('label, button'))
      .map((node) => ({
        text: (node.textContent ?? node.getAttribute('aria-label') ?? '').trim().slice(0, 24),
        h: node.getBoundingClientRect().height,
        w: node.getBoundingClientRect().width,
      }))
      .filter((r) => r.h > 0 && (r.h < 43.5 || r.w < 43.5))
      // The dialog's close button belongs to the shared Modal.
      .filter((r) => r.text !== '')
  );
  check(
    'every control in the drawer is at least 44px',
    small.length === 0,
    JSON.stringify(small).slice(0, 200)
  );
  await shot(page, 'flow-phone-drawer');

  await page.keyboard.press('Escape');
  await drawer(page).waitFor({ state: 'detached' });
  check(
    'Escape closes the drawer and returns focus to Filters',
    await focused(landingFilters(page))
  );

  await landingFilters(page).tap();
  await drawer(page).getByRole('group', { name: 'Set' }).waitFor();
  const footerCount = drawer(page).locator('[aria-live="polite"]');
  const wholeCatalog = ((await footerCount.textContent()) ?? '').trim();
  await drawer(page).getByText('$150 and up').tap();
  // "Done" becomes "Show results" once the filter is in the address; the count follows it.
  await drawer(page).getByRole('button', { name: 'Show results' }).waitFor();
  await footerCount.getByText(/^[\d,]+ cards?$/).waitFor();
  const footerText = ((await footerCount.textContent()) ?? '').trim();
  check(
    'the drawer footer counts matches live',
    /^[\d,]+ cards?$/.test(footerText) && footerText !== wholeCatalog,
    `${wholeCatalog} -> ${footerText}`
  );
  await drawer(page).getByRole('button', { name: 'Show results' }).tap();
  await drawer(page).waitFor({ state: 'detached' });
  check('closing keeps the chosen filter', new URL(page.url()).search === '?price=150-plus');
  check(
    'focus lands on the toolbar Filters button',
    await focused(page.locator('[data-filters-trigger]'))
  );
  const box = await page.locator('[data-filters-trigger]').boundingBox();
  check(
    'the toolbar Filters button is a 44px target',
    (box?.height ?? 0) >= 43.5,
    `${box?.height}`
  );
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  check('results do not scroll sideways at 390px', overflow <= 1, `${overflow}px`);
  await shot(page, 'flow-phone-filtered');

  await page.locator('[data-filters-trigger]').tap();
  await drawer(page).waitFor();
  await page.goBack();
  await drawer(page).waitFor({ state: 'detached' });
  check('Back closes the drawer', new URL(page.url()).search === '?price=150-plus');
  await context.close();
});

/* ───────────── review screenshots: both games, both themes ───────────── */
if (shots) {
  for (const game of ['pokemon', 'onepiece']) {
    for (const theme of ['light', 'dark']) {
      await section(`screenshots ${game} ${theme}`, async () => {
        const wide = await open({ width: 1440, height: 900, theme, game });
        await wide.page.goto(`${base}/browse?panel=filters`);
        const sets = rail(wide.page).getByRole('group', { name: 'Set' });
        await sets.waitFor();
        await wide.page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await shot(wide.page, `${game}-${theme}-empty-filters-open`);

        // Pokémon filters the whole catalog; One Piece filters the cards of a chosen set.
        if (game === 'onepiece') await sets.locator('label').nth(1).click();
        await rail(wide.page)
          .getByRole('radio', { name: game === 'onepiece' ? 'Under $10' : '$150 and up' })
          .click();
        await wide.page.getByText(/^Showing [\d,]+ of [\d,]+$/).waitFor();
        await wide.page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        // Card art fades in after it loads.
        await wide.page.waitForTimeout(900);
        await shot(wide.page, `${game}-${theme}-filtered`);
        await wide.context.close();

        const phone = await open({ width: 390, height: 844, theme, game });
        await phone.page.goto(`${base}/browse?panel=filters`);
        await drawer(phone.page).getByRole('group', { name: 'Set' }).waitFor();
        await phone.page.waitForTimeout(400);
        await shot(phone.page, `${game}-${theme}-phone-drawer`);
        await phone.context.close();
      });
    }
  }
}

await browser.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
