import { expect, type Page } from '@playwright/test';

import { openApp, runFromPalette, test, type MockApp } from './_harness';

// WP 2.4 in a real browser on the mock core: open a structure from the explorer, stage several changes, review and
// apply them (keyboard only); create a table; drop a table on production with the typed connection name; light and
// dark screenshots in test-results/ (acceptance criteria 2, 3, 4 and 7).

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/** Opens a connection from Open Anything, trusting SSH host keys (prod-eu's bastions) once when asked. */
async function openConnection(page: Page, name: string, id: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.getByTestId(`openAnything.item.connection.${id}`)).toBeVisible();
  await page.keyboard.press('Enter');
  const header = page.getByTestId('explorer.header.name');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  for (let i = 0; i < 10; i++) {
    await expect(header.or(hostKey).first()).toBeVisible();
    if (!(await hostKey.isVisible())) break;
    await hostKey.focus();
    await page.keyboard.press('Enter');
    await expect(hostKey).toBeHidden();
  }
  await expect(header).toHaveText(name);
}

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

/** Presses Tab (⇧Tab with `back`) until the element is focused, proving it can be reached from the keyboard. */
async function tabTo(page: Page, testId: string, back = false): Promise<void> {
  const target = page.getByTestId(testId);
  await expect(target).toBeVisible();
  for (let i = 0; i < 120; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Could not reach ${testId} with ${back ? 'Shift+Tab' : 'Tab'}`);
}

/** Opens the explorer's context menu on a row with the keyboard and runs one of its items. */
async function contextMenu(page: Page, row: string, item: string): Promise<void> {
  await page.getByTestId(row).click();
  await page.keyboard.press('Shift+F10');
  const entry = page.getByTestId(`explorer.menu.item.${item}`);
  await expect(entry).toBeVisible();
  for (let i = 0; i < 20; i++) {
    if (await entry.evaluate((el) => el === document.activeElement || el.hasAttribute('data-highlighted')))
      break;
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
}

test('stages several changes, reviews and applies them with the keyboard; light and dark', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'prod-eu', PROD_EU);
  await expect(page.getByTestId('explorer.node.table.public.customers')).toBeVisible();

  await contextMenu(page, 'explorer.node.table.public.customers', 'structure.open');
  await expect(page.getByTestId('structure.loaded')).toHaveAttribute('data-ref', 'customers');
  await expect(page.getByTestId('structure.column.email')).toBeVisible();

  // The structure opens as its overview: "Change the structure…" opens the editor. Then change a comment, add a
  // column, type its name and pick its type, all from the keyboard.
  await tabTo(page, 'structure.edit');
  await page.keyboard.press('Enter');
  await tabTo(page, 'structure.column.phone.comment');
  await page.keyboard.type('Mobile number');
  await tabTo(page, 'structure.columns.add');
  await page.keyboard.press('Enter');
  // The new row sits just above Add column: back to it.
  await tabTo(page, 'structure.column.new1.name', true);
  await page.keyboard.type('nickname');
  await tabTo(page, 'structure.column.new1.type.base');
  await page.keyboard.type('text');
  await expect(page.getByTestId('structure.column.new1.type.base')).toHaveValue('text');
  await expect(page.getByTestId('structure.pending.item')).toHaveCount(2);
  await expect(page.getByTestId('structure.column.new1.marker')).toHaveText('Added');
  await page.screenshot({ path: testInfo.outputPath('structure-edit-light.png') });

  await tabTo(page, 'structure.toolbar.review');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('structure.review')).toBeVisible();
  await expect(page.getByTestId('structure.review.statements')).toContainText('nickname');
  await expect(page.getByTestId('structure.review.transactional')).toContainText('one transaction');
  await page.screenshot({ path: testInfo.outputPath('structure-review-light.png') });
  await tabTo(page, 'structure.review.apply');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('structure.review')).toBeHidden();
  await expect(page.getByTestId('structure.pending')).toBeHidden();
  await expect(page.getByTestId('structure.column.nickname')).toBeVisible();

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  // Applied, the table is back to its overview: open the editor again.
  await tabTo(page, 'structure.edit');
  await page.keyboard.press('Enter');
  await tabTo(page, 'structure.column.email.comment');
  await page.keyboard.type('Login');
  await page.screenshot({ path: testInfo.outputPath('structure-edit-dark.png') });
  await tabTo(page, 'structure.toolbar.review');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('structure.review.statements')).toContainText('"email"');
  await page.screenshot({ path: testInfo.outputPath('structure-review-dark.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('structure.review')).toBeHidden();
  expect(errors).toEqual([]);
});

test('creates a table from the palette', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);

  await runFromPalette(page, 'create table');
  await expect(page.getByTestId('structure.create')).toBeVisible();
  await page.getByTestId('structure.create.name').fill('wishlists');
  await page.getByTestId('structure.column.new1.name').fill('id');
  await page.getByTestId('structure.column.new1.type.base').selectOption('INTEGER');
  await page.getByTestId('structure.column.new1.pk').click();
  await page.getByTestId('structure.columns.add').click();
  await page.getByTestId('structure.column.new2.name').fill('product_id');
  await page.getByTestId('structure.column.new2.type.base').selectOption('INTEGER');
  await page.screenshot({ path: testInfo.outputPath('structure-create-light.png') });

  await page.getByTestId('structure.toolbar.review').click();
  await expect(page.getByTestId('structure.review.statements')).toContainText('CREATE TABLE');
  await page.getByTestId('structure.review.apply').click();
  await expect(page.getByTestId('structure.loaded')).toHaveAttribute('data-ref', 'wishlists');
  await expect(page.locator('[data-testid^="shell.tab."][role="tab"][aria-selected="true"]')).toContainText(
    'wishlists',
  );
  // The tree is virtualized and wishlists sorts last: find it as a user would, with the filter.
  await page.getByTestId('explorer.filter').fill('wishlists');
  await expect(page.getByTestId('explorer.node.table.main.wishlists')).toBeVisible();
  expect(errors).toEqual([]);
});

test('dropping a table on production needs the typed connection name', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openConnection(page, 'prod-eu', PROD_EU);
  // The tree is virtualized, and under the v2 "Tables · N" heading store_hours sits below the rows drawn: filter to it.
  await page.getByTestId('explorer.filter').fill('store_hours');
  await expect(page.getByTestId('explorer.node.table.public.store_hours')).toBeVisible();

  await contextMenu(page, 'explorer.node.table.public.store_hours', 'structure.drop');
  await expect(page.getByTestId('structure.review')).toContainText(
    'Drop table public.store_hours on prod-eu (production)?',
  );
  await expect(page.getByTestId('structure.review.statements')).toContainText('DROP TABLE');
  await page.screenshot({ path: testInfo.outputPath('structure-drop-light.png') });
  await page.getByTestId('structure.review.apply').click();

  const confirm = page.getByTestId('safety.confirm.confirm');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
  await expect(confirm).toBeDisabled();
  await page.getByTestId('safety.confirm.typedName').fill('prod-eu');
  await expect(confirm).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('structure-drop-typed-name.png') });
  await confirm.click();

  await expect(page.getByTestId('structure.review')).toBeHidden();
  await expect(page.getByTestId('explorer.node.table.public.store_hours')).toBeHidden();
  expect(errors).toEqual([]);
});
