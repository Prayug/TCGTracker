/**
 * The finish chosen on the research page must be the finish that is recorded
 * and valued in the vault.
 *
 * It once was not: with Unlimited Holofoil selected, the add dialog quoted the
 * 1st Edition price as its market reference and the holding was stored without
 * the chosen finish, so the vault valued it at the wrong print. The research
 * page now hands the dialog the selected finish and that finish's headline
 * value, and the vault records the finish as the lot's variant.
 */
import { test, expect } from '../support/test';

test('the selected finish is the one recorded and valued', async ({ page }) => {
  await page.goto('/card/base1-4');
  const market = page.getByRole('region', { name: 'Market and actions' });
  // The card page answers after any set quote already holding the API: up to 9 s measured
  // with two workers. The rest is room for more workers, not a measured need.
  await market.getByRole('radio', { name: 'Unlimited Holofoil' }).check({ timeout: 30_000 });
  const row = market.getByRole('row', { name: /TCGplayer market · Unlimited Holofoil/ });
  await expect(row).toBeVisible();
  const price = (await row.getByRole('cell').last().innerText()).trim();

  await market.getByRole('button', { name: 'Add to collection' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Market reference/)).toContainText(price, { timeout: 5_000 });
  await dialog.getByRole('button', { name: 'Add to vault' }).click();
  await expect(dialog).toBeHidden();

  await page.goto('/vault');
  const vault = page.getByRole('main');
  await expect(vault.getByText(/Unlimited Holofoil/).first()).toBeVisible({ timeout: 5_000 });
  await expect(vault.getByText(price).first()).toBeVisible({ timeout: 5_000 });
});
