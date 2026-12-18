/**
 * A visitor with no account looks a card up from Home, opens its research
 * page, picks a finish, records a holding and finds it again after a reload.
 */
import { test, expect, type Page } from '../support/test';

async function lookUpCharizard(page: Page): Promise<void> {
  await page.goto('/');
  const lookup = page.getByRole('combobox', { name: 'Look up any card' });
  await lookup.fill('Charizard Base');
  const result = page.getByRole('option', { name: /Charizard.*Base.*No\. 4/ }).first();
  await expect(result).toBeVisible();
  await result.click();
  await expect(page).toHaveURL(/\/card\/base1-4/);
  await expect(page.getByRole('heading', { level: 1, name: 'Charizard' })).toBeVisible();
}

test('guest: look up a print, record a holding, find it after a reload', async ({ page }) => {
  await lookUpCharizard(page);
  const market = page.getByRole('region', { name: 'Market and actions' });
  const identity = page.getByRole('region', { name: 'Collectible identity' });
  await expect(identity.getByText('Not in your collection.')).toBeVisible();

  // Changing the finish changes the price on the page and the source row.
  await market.getByRole('radio', { name: 'Unlimited Holofoil' }).check();
  await expect(
    market.getByRole('row', { name: /TCGplayer market · Unlimited Holofoil/ })
  ).toBeVisible();
  const unlimited = await market
    .getByRole('row', { name: /TCGplayer market · Unlimited Holofoil/ })
    .getByRole('cell')
    .last()
    .innerText();
  await market.getByRole('radio', { name: '1st Edition Holofoil' }).check();
  const firstEdition = market.getByRole('row', { name: /TCGplayer market · 1st Edition Holofoil/ });
  await expect(firstEdition).toBeVisible();
  expect(await firstEdition.getByRole('cell').last().innerText()).not.toBe(unlimited);

  await market.getByRole('button', { name: 'Add to collection' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Add to vault' })).toBeVisible();
  await dialog.getByLabel('Price paid per card').fill('400');
  await dialog.getByRole('button', { name: 'Add to vault' }).click();
  await expect(dialog).toBeHidden();
  await expect(identity.getByText(/You own\s*1\s*copy/)).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Collectible identity' }).getByText(/You own\s*1\s*copy/)
  ).toBeVisible();

  await page.goto('/vault');
  const vault = page.getByRole('main');
  await expect(vault.getByRole('heading', { level: 1, name: 'Vault' })).toBeVisible();
  await expect(vault.getByRole('heading', { name: 'Charizard' }).first()).toBeVisible();
  await expect(vault.getByText('$400.00').first()).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole('main').getByRole('heading', { name: 'Charizard' }).first()
  ).toBeVisible();
});
