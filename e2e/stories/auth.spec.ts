/**
 * Accounts: register, verify through the link in the local mail sink, sign in,
 * sign out; and one collector can never read another collector's vault, in
 * the UI or through the API with the other session.
 */
import type { TestInfo } from '@playwright/test';
import { test, expect, type Page } from '../support/test';
import { newActor, type Actor } from '../support/actors';
import { firstLink, waitForMailTo } from '../support/mail';

async function openAccountDialog(page: Page, item: 'Sign in' | 'Create account'): Promise<void> {
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('menuitem', { name: item }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

async function register(page: Page, actor: Actor): Promise<void> {
  await page.goto('/');
  await openAccountDialog(page, 'Create account');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Username').fill(actor.username);
  await dialog.getByLabel('Email').fill(actor.email);
  await dialog.getByLabel('Password').fill(actor.password);
  await dialog.getByRole('button', { name: 'Create account' }).click();
  const mail = await waitForMailTo(actor.email);
  const link = firstLink(mail);
  expect(link.pathname).toBe('/verify-email');
  // Follow the link on the suite's own origin, whatever host the mail names.
  // A verified address is signed in and sent on to the vault.
  await page.goto(`${link.pathname}${link.search}`);
  await expect(page).toHaveURL(/\/vault$/);
  await expectSignedIn(page, actor);
}

async function expectSignedIn(page: Page, actor: Actor): Promise<void> {
  await expect(
    page.getByRole('button', { name: new RegExp(`^Account: ${actor.username}`, 'i') })
  ).toBeVisible();
  expect(await sessionUser(page)).toBe(actor.username);
}

/** The username the server sees for this browser's session, or null for a guest. */
async function sessionUser(page: Page): Promise<string | null> {
  const response = await page.request.get('/api/auth/me');
  if (response.status() === 401) return null;
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { user?: { username?: string } | null };
  return body.user?.username ?? null;
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('menuitem', { name: /Sign out/i }).click();
  await expect.poll(() => sessionUser(page)).toBeNull();
  await expect(page.getByRole('button', { name: /^Account: Collector/ })).toBeVisible();
}

async function signIn(page: Page, actor: Actor): Promise<void> {
  await page.goto('/');
  await openAccountDialog(page, 'Sign in');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email').fill(actor.email);
  await dialog.getByLabel('Password').fill(actor.password);
  await dialog.getByRole('button', { name: 'Sign in & sync' }).click();
  await expect(dialog).toBeHidden();
  await expectSignedIn(page, actor);
}

async function addCharizard(page: Page): Promise<void> {
  await page.goto('/card/base1-4');
  await page
    .getByRole('region', { name: 'Market and actions' })
    .getByRole('button', { name: 'Add to collection' })
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Price paid per card').fill('400');
  await dialog.getByRole('button', { name: 'Add to vault' }).click();
  await expect(dialog).toBeHidden();
}

const actors = (testInfo: TestInfo) => ({
  first: newActor(testInfo, 'a'),
  second: newActor(testInfo, 'b'),
});

test('register, verify by mail, sign in and sign out', async ({ page }, testInfo) => {
  const { first } = actors(testInfo);
  await register(page, first);
  await signOut(page);
  await signIn(page, first);
  await signOut(page);
});

test('a second collector cannot see the first collector’s vault', async ({
  page,
  secondSession,
}, testInfo) => {
  const { first, second } = actors(testInfo);
  await register(page, first);
  await addCharizard(page);
  // The holding reaches the server under the first account.
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/portfolio/vault/lots');
      return response.ok() ? JSON.stringify(await response.json()) : '';
    })
    .toContain('base1-4');

  const other = await secondSession();
  await register(other.page, second);

  const lots = await other.page.request.get('/api/portfolio/vault/lots');
  expect(lots.status()).toBe(200);
  expect(JSON.stringify(await lots.json())).not.toContain('base1-4');
  const legacy = await other.page.request.get('/api/portfolio');
  expect(legacy.status()).toBe(200);
  expect(JSON.stringify(await legacy.json())).not.toContain('base1-4');

  await other.page.goto('/vault');
  const vault = other.page.getByRole('main');
  await expect(vault.getByRole('heading', { level: 1, name: 'Vault' })).toBeVisible();
  await expect(vault.getByRole('heading', { name: 'Charizard' })).toHaveCount(0);
});
