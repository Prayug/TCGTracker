/**
 * The finish chosen on the research page must be the finish that is recorded
 * and valued in the vault.
 *
 * Today it is not: with Unlimited Holofoil selected, the add dialog quotes the
 * 1st Edition price as its market reference and the holding is stored without
 * the chosen finish, so the vault values it at the wrong print. The test is
 * marked as an expected failure so the suite stays readable while the defect
 * is open; it starts failing the moment the behaviour is fixed, and the
 * `test.fail()` line is then deleted. It lives in its own file because the
 * vault is being reworked.
 */
import { test, expect } from '../support/test';

test('the selected finish is the one recorded and valued', async ({ page }) => {
  test.fail(true, 'open defect: the add-to-vault flow drops the selected finish');

  await page.goto('/card/base1-4');
  const market = page.getByRole('region', { name: 'Market and actions' });
  await market.getByRole('radio', { name: 'Unlimited Holofoil' }).check();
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
