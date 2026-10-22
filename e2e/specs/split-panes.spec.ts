import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { openSqlite } from './helpers';

// WP 5.14 (split panes) against the real core and the SQLite driver, in the built app: a table and a query side by
// side, the query run in its pane while the table keeps its rows, the keys that focus each pane and the handle
// between them, and the split restored after the window reloads. Light and dark screenshots. Written for the daily
// dev run.

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'a table and a query side by side, focused and resized by key, restored after a reload',
    { tag: ['@PANE-1', '@PANE-2', '@PANE-3', '@PANE-4', '@PANE-5'] },
    async ({ page, core, pick }, testInfo) => {
      await openSqlite(page, core, pick);
      const { shell, explorer } = pagesFor(page);
      await explorer.open('suite_customers');
      await expect(shell.pane(1).getByTestId('tableBrowser.tab')).toBeVisible();
      await shell.runCommand('New query', 'query.newTab');
      await page.keyboard.press('ControlOrMeta+\\');
      const editor = shell.pane(2).locator('[data-testid="query.editor"] .cm-content');
      await expect(editor).toBeVisible();

      await editor.click();
      await page.keyboard.type('SELECT count(*) AS n FROM suite_orders');
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(
        shell.pane(2).locator('[data-testid^="query.result."] [data-testid="grid.root"]').first(),
      ).toBeVisible();
      await expect(shell.pane(1).locator('[data-row="0"] [role="gridcell"]').first()).toBeVisible();

      await page.keyboard.press('ControlOrMeta+1');
      await expect(page.getByTestId('shell.split.announcer')).toContainText('Pane 1 of 2');
      const handle = page.getByTestId('shell.split.handle.2');
      await handle.focus();
      const width = async () => (await shell.pane(1).boundingBox())?.width ?? 0;
      const before = await width();
      await page.keyboard.press('ArrowRight');
      await expect.poll(width).toBeGreaterThan(before + 20);

      await page.screenshot({ path: testInfo.outputPath('split-panes-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: testInfo.outputPath('split-panes-dark.png') });
      await page.emulateMedia({ colorScheme: 'light' });

      // The window saves its workspace at most every 500 ms: wait until the core has the split.
      const windowId = await page.evaluate(
        () => (window as unknown as { suite: { windowId: string } }).suite.windowId,
      );
      await expect
        .poll(async () => JSON.stringify(await core.workspace.load({ windowId })).includes('"groups"'))
        .toBe(true);
      await reloadApp(page);
      await expect(shell.pane(2)).toBeVisible();
      await expect(
        shell.pane(1).getByTestId('shell.tabs').getByRole('tab', { selected: true }),
      ).toContainText('suite_customers');
      await expect(
        shell.pane(2).getByTestId('shell.tabs').getByRole('tab', { selected: true }),
      ).toContainText('Query');
    },
  );
});
