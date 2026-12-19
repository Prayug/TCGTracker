/**
 * Route smoke: every public route in src/App.tsx renders its primary content
 * with no uncaught error, no unhandled rejection and no failed same-origin API
 * call (the `health` fixture asserts those at the end of each test). It runs
 * in every project, so each route is covered at phone and desktop size.
 */
import { test, expect, type Page } from '../support/test';

interface RouteCase {
  path: string;
  /** A failed call this route is known to make for a guest, with the reason. */
  knownGuestFailure?: { path: string; status: number[]; reason: string };
  /** Routes whose content depends on the selected game are run for both. */
  games?: Array<'pokemon' | 'onepiece'>;
  /** How long its content and its requests may take to settle, where longer than the default. */
  settleTimeout?: number;
}

// A set page shows its cards once the API has quoted the set, and quoting holds the API's
// only thread. At the seed's as-of date its content took 5-7 s in a full run, up to 16 s
// beside another set page and up to 27 s with three workers; its last request settled up to
// 25 s after that.
const SET_QUOTE_WAIT = 45_000;

const BOTH: Array<'pokemon' | 'onepiece'> = ['pokemon', 'onepiece'];

const ROUTES: RouteCase[] = [
  { path: '/', games: BOTH },
  { path: '/browse', games: BOTH },
  { path: '/card/swsh7-215' },
  { path: '/prices' },
  { path: '/market-insights' },
  { path: '/investments' },
  { path: '/deals' },
  { path: '/money-flow', games: BOTH },
  { path: '/vault' },
  { path: '/wishlist' },
  { path: '/trade' },
  { path: '/binders' },
  { path: '/sets', games: BOTH },
  { path: '/sets/swsh7', settleTimeout: SET_QUOTE_WAIT },
  { path: '/packs' },
  { path: '/open' },
  { path: '/scanner' },
  { path: '/grading' },
  { path: '/settings' },
  { path: '/verify-email' },
  { path: '/show' },
  { path: '/journal' },
  { path: '/replay/swsh7-215' },
  {
    path: '/trade/not-a-share-link',
    knownGuestFailure: {
      path: '/api/trades/public/not-a-share-link',
      status: [404],
      reason: 'an unknown share link answers 404 and the page says the link was not found',
    },
  },
  {
    path: '/show/offer/not-a-token',
    knownGuestFailure: {
      path: '/api/show/offer/not-a-token',
      status: [404],
      reason: 'an unknown seller offer link answers 404 and the page says it is not available',
    },
  },
  {
    path: '/capture/not-a-session',
    knownGuestFailure: {
      path: '/api/capture-sessions/not-a-session',
      status: [400, 404],
      reason: 'an invalid phone hand-off id is refused and the page says the link has ended',
    },
  },
];

async function openRoute(
  page: Page,
  path: string,
  game: 'pokemon' | 'onepiece',
  settleTimeout?: number
): Promise<void> {
  await page.addInitScript((selected) => {
    window.localStorage.setItem('tcgtracker_game', selected);
  }, game);
  await page.goto(path);
  // Primary content: the page's main landmark with something a person can read.
  const main = page.getByRole('main').first();
  await expect(main).toBeVisible();
  await expect
    .poll(async () => ((await main.innerText()) ?? '').trim().length, {
      message: `${path} renders readable content`,
      timeout: settleTimeout,
    })
    .toBeGreaterThan(20);
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  // Let lazy sections and their requests settle so failures are recorded.
  await page.waitForLoadState('networkidle', { timeout: settleTimeout });
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
}

for (const route of ROUTES) {
  for (const game of route.games ?? ['pokemon']) {
    test(`${route.path} renders (${game})`, async ({ page, health }) => {
      const known = route.knownGuestFailure;
      if (known) health.allow(known.path, known.status, known.reason);
      await openRoute(page, route.path, game, route.settleTimeout);
    });
  }
}

test('an unknown address says so and offers the nearest page', async ({ page }) => {
  await page.goto('/no-such-page');
  await expect(page).toHaveURL(/\/no-such-page$/);
  await expect(page.getByRole('heading', { name: 'No page at this address' })).toBeVisible();
  await expect(page.getByRole('search')).toBeVisible();

  // A mistyped page goes to the page it was meant to be.
  await page.goto('/vualt');
  await expect(page.getByRole('link', { name: /Go to .*\/vault/ })).toBeVisible();
});

test('a seeded card shows its name and a price', async ({ page }) => {
  await page.goto('/card/swsh7-215');
  await expect(page.getByRole('heading', { name: /Umbreon VMAX/ }).first()).toBeVisible();
  await expect(
    page
      .getByRole('main')
      .getByText(/\$\s?\d/)
      // The headline price renders twice (phone and desktop layouts); one copy is always hidden.
      .filter({ visible: true })
      .first()
  ).toBeVisible();
});

test('the Evolving Skies checklist lists its cards', async ({ page }) => {
  await page.goto('/sets/swsh7');
  await expect(page.getByText(/Evolving Skies/).first()).toBeVisible({ timeout: SET_QUOTE_WAIT });
  await expect(page.getByText(/Umbreon VMAX/).first()).toBeVisible();
});
