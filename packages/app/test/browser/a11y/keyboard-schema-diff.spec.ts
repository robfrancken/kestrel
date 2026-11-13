import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { activate, expectFocusRing, openByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 5.12 (DIFF-6): pick, compare, check differences and apply a schema diff with the keyboard alone, the focus
// visible at each step.

test('keyboard only: compare two schemas, check differences and apply them', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await palette(page, 'New schema comparison…');
  await expect(page.getByTestId('schemaDiff.tab')).toBeVisible();

  await tabTo(page, 'schemaDiff.source.connection', { max: 120 });
  await expectFocusRing(page);
  await activate(page, 'schemaDiff.compare');
  // UI-27: the result opens on Changes; Details holds the tree.
  await tabTo(page, 'schemaDiff.view.changes');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('schemaDiff.tree')).toBeVisible();

  await tabTo(page, 'schemaDiff.tree');
  await expectFocusRing(page);
  const tree = page.getByTestId('schemaDiff.tree');
  // The active descendant names the focused row's element; row ids are per tree (WP 5.14).
  const activeRow = () =>
    tree.evaluate((el) =>
      document.getElementById(el.getAttribute('aria-activedescendant') ?? '')?.getAttribute('data-testid'),
    );
  await page.keyboard.press('Home');
  await expect.poll(activeRow).toBe('schemaDiff.tree.row.group:table');
  await page.keyboard.press('ArrowDown');
  await expect.poll(activeRow).toBe('schemaDiff.tree.row.i1');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('schemaDiff.tree.row.i1')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Shift+Space');
  await expect(page.getByTestId('schemaDiff.tree.row.group:table')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('schemaDiff.ddl')).toBeFocused();

  await activate(page, 'schemaDiff.script.apply');
  await expect(page.getByTestId('schemaDiff.review')).toBeVisible();
  await activate(page, 'schemaDiff.review.confirm');
  // The checked differences drop a view and foreign keys: the safety gate asks before they run.
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
  await activate(page, 'safety.confirm.confirm');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  await expect(page.getByTestId('schemaDiff.review')).toBeHidden();
  await expect(page.getByTestId('schemaDiff.summary')).toBeVisible();
});
