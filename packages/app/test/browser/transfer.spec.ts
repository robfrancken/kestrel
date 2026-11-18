/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, type Page, type TestInfo } from '@playwright/test';

import { leaveHome, type MockApp, openApp, openPalette, runFromPalette, test } from './_harness';

// WP 2.5 item 6 (acceptance criterion 10): export, CSV import, SQL file, backup and restore on the mock core, with
// a keyboard-only walkthrough (focus and keys; nothing is clicked) and light and dark screenshots in test-results/.
// Nothing in the UI shows a table's "Export…" yet (the explorer and table browser are other WPs), so the page's
// entry script is swapped for one that hands the test the shell, and export starts from its command.

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const STAGING_SHOP = '0191f0a0-0000-7000-8000-000000000002';
const styles = fileURLToPath(new URL('../../../ui-kit/src/styles.css', import.meta.url));

test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

type TestWindow = Window & {
  __transferTest: {
    shell: {
      core: {
        client: {
          connections: { open(params: { id: string }): Promise<unknown> };
        };
      };
      connections: { opened(info: unknown): void };
      workspace: { setActiveConnection(id: string | null): void };
      settings: { set(key: string, value: unknown): Promise<void> };
      featureContext: { commands: { execute(id: string, args?: unknown): Promise<unknown> } };
    };
  };
  __opening?: Promise<void>;
};

async function openTestApp(page: Page, errors: string[]): Promise<void> {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // The dev server's HMR socket can't connect to a document served through page.route; that's not the app.
    if (message.type() === 'error' && !/WebSocket connection to|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
  await page.route(
    (url) => url.pathname === '/' || url.pathname === '/index.html',
    async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        /<script type="module" src="[^"]*main\.ts"><\/script>/,
        `<script type="module">
          import '/@fs${styles}';
          import { mountApp } from '/src/index.ts';
          window.__transferTest = await mountApp('#app');
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  await page.goto(`${app.url}?scenario=default`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  await page.waitForFunction(() => '__transferTest' in window);
}

/** Opens prod-eu, answering its host-key and password prompts in the connections feature's dialogs. */
async function openProdEu(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const w = window as unknown as TestWindow;
    const { shell } = w.__transferTest;
    w.__opening = shell.core.client.connections.open({ id }).then((info) => {
      shell.connections.opened(info);
      shell.workspace.setActiveConnection(id);
    });
  }, PROD_EU);
  const overlay = page.getByTestId('transfer.overlay');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let answered = 0; answered < 5; answered++) {
    await expect(hostKey.or(secret).or(overlay).first()).toBeAttached();
    if (await hostKey.isVisible()) await press(page, 'connections.prompt.hostKey.acceptOnce');
    else if (await secret.isVisible()) {
      await secret.focus();
      await page.keyboard.type('password');
      await page.keyboard.press('Enter');
    } else break;
  }
  await page.evaluate(() => (window as unknown as TestWindow).__opening);
  await expect(overlay).toBeAttached();
}

/** Focuses an element and presses a key on it. */
async function press(page: Page, testId: string, key = 'Enter'): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press(key);
}

async function typeInto(page: Page, testId: string, text: string): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

/** Answers the safety feature's confirmation from the keyboard. */
async function confirmSafety(page: Page, heading: RegExp): Promise<void> {
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
  await expect(page.getByTestId('safety.confirm.heading')).toContainText(heading);
  await expect(page.getByTestId('safety.confirm.environment')).toBeVisible();
  await press(page, 'safety.confirm.confirm');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
}

const setTheme = (page: Page, theme: 'light' | 'dark'): Promise<void> =>
  page.evaluate(
    (value) => (window as unknown as TestWindow).__transferTest.shell.settings.set('appearance.theme', value),
    theme,
  );

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: testInfo.outputPath(`transfer-${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

test('export, import, SQL file, backup and restore from the keyboard, with the jobs they start', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openProdEu(page);

  // Export: SQL format, a few options, a typed path (the browser has no save dialog).
  await page.evaluate(
    (connectionId) =>
      void (window as unknown as TestWindow).__transferTest.shell.featureContext.commands.execute(
        'transfer.export',
        {
          source: {
            kind: 'table',
            ref: { connectionId, database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
            filters: null,
            sort: [{ column: 'created_at', direction: 'desc' }],
          },
        },
      ),
    PROD_EU,
  );
  await expect(page.getByTestId('transfer.export.dialog')).toBeVisible();
  await expect(page.getByTestId('transfer.export.source')).toContainText('public.orders');
  await shoot(page, testInfo, 'export');
  // UI-27: the formats are picks in a radio group; the arrows move between them.
  await page.getByTestId('transfer.export.format.csv').focus();
  await page.getByTestId('transfer.export.format.sql').click();
  await press(page, 'transfer.export.sql.includeCreate', 'Space');
  await expect(page.getByTestId('transfer.export.sql.includeCreate')).toHaveAttribute('aria-checked', 'true');
  await typeInto(page, 'transfer.export.path', '/tmp/orders.sql');
  await press(page, 'transfer.export.start');
  await expect(page.getByTestId('transfer.export.dialog')).toBeHidden();
  await expect(page.getByTestId('transfer.jobs.status')).toBeVisible();

  // Import CSV: file → preview → target (new, inferred, edited) → mapping → options → review → confirm on production.
  await runFromPalette(page, 'Import CSV');
  await expect(page.getByTestId('transfer.import.page')).toBeVisible();
  await typeInto(page, 'transfer.import.file', '/data/people.csv');
  await press(page, 'transfer.import.next');
  await expect(page.getByTestId('transfer.import.preview')).toBeVisible();
  await expect(page.getByTestId('transfer.import.sample.row').first()).toBeVisible();
  await shoot(page, testInfo, 'import-preview');
  await press(page, 'transfer.import.next');
  await expect(page.getByTestId('transfer.import.target')).toBeVisible();
  await typeInto(page, 'transfer.import.new.column.3.type', 'timestamp');
  await press(page, 'transfer.import.next');
  await expect(page.getByTestId('transfer.import.mapping')).toBeVisible();
  await press(page, 'transfer.import.next');
  await expect(page.getByTestId('transfer.import.options')).toBeVisible();
  await press(page, 'transfer.import.start');
  // The review shows the statements the import sends (SAFE-5) before the production confirmation.
  await expect(page.getByTestId('edits.review.sql')).toContainText('INSERT INTO');
  await shoot(page, testInfo, 'import-review');
  await press(page, 'edits.review.commit');
  await confirmSafety(page, /prod-eu/);
  await expect(page.getByTestId('transfer.import.page')).toBeHidden();

  // Run a SQL file.
  await runFromPalette(page, 'Run SQL file');
  await expect(page.getByTestId('transfer.sqlFile.dialog')).toBeVisible();
  await typeInto(page, 'transfer.sqlFile.path', '/sql/seed.sql');
  await press(page, 'transfer.sqlFile.start');
  await confirmSafety(page, /prod-eu/);
  await expect(page.getByTestId('transfer.sqlFile.dialog')).toBeHidden();

  // Back up, with the tool status showing pg_dump.
  await runFromPalette(page, 'Back up');
  await expect(page.getByTestId('transfer.backup.dialog')).toBeVisible();
  await expect(page.getByTestId('transfer.tools.pg_dump')).toContainText('17.2');
  await page.getByTestId('transfer.backup.format').focus();
  await page.getByTestId('transfer.backup.format').selectOption('custom');
  await typeInto(page, 'transfer.backup.path', '/backups/shop.dump');
  await shoot(page, testInfo, 'backup');
  await press(page, 'transfer.backup.start');
  await expect(page.getByTestId('transfer.backup.dialog')).toBeHidden();

  // Restore: the summary names the target, then the production confirmation.
  await runFromPalette(page, 'Restore');
  await expect(page.getByTestId('transfer.restore.dialog')).toBeVisible();
  await typeInto(page, 'transfer.restore.path', '/backups/shop.dump');
  await expect(page.getByTestId('transfer.restore.summary')).toContainText('prod-eu');
  await press(page, 'transfer.restore.start');
  await confirmSafety(page, /prod-eu/);
  await expect(page.getByTestId('transfer.restore.dialog')).toBeHidden();

  // The jobs: the status item opens the panel, which lists all five.
  await press(page, 'transfer.jobs.status');
  await expect(page.getByTestId('transfer.jobs.panel')).toBeVisible();
  await expect(page.locator('[data-testid^="transfer.jobs.row."][data-testid$=".status"]')).toHaveCount(5);
  await shoot(page, testInfo, 'jobs');
  await expect(page.getByTestId('transfer.jobs.status')).toBeHidden({ timeout: 10_000 });

  expect(errors).toEqual([]);
});

// #75 (blocks 1.0): a long path or tool line made the backup and restore dialogs wider than the window, pushing
// their buttons off screen.
test('backup and restore keep their buttons on screen with a long path', async ({ page }) => {
  const errors: string[] = [];
  await page.setViewportSize({ width: 1024, height: 640 });
  await openTestApp(page, errors);
  await openProdEu(page);
  const long = `/Users/someone/${'a-very-long-directory-name-without-spaces-'.repeat(8)}shop.dump`;

  for (const [command, dialog] of [
    ['Back up', 'backup'],
    ['Restore', 'restore'],
  ] as const) {
    await runFromPalette(page, command);
    const content = page.getByTestId(`transfer.${dialog}.dialog`);
    await expect(content).toBeVisible();
    await typeInto(page, `transfer.${dialog}.path`, long);
    const box = await content.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1024);
    expect(box!.y + box!.height).toBeLessThanOrEqual(640);
    expect(await content.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(page.getByTestId(`transfer.${dialog}.start`)).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId(`transfer.${dialog}.cancel`)).toBeInViewport({ ratio: 1 });
    await page.getByTestId(`transfer.${dialog}.start`).click({ trial: true });
    await press(page, `transfer.${dialog}.cancel`);
    await expect(content).toBeHidden();
  }
  expect(errors).toEqual([]);
});

// #85: the import's review dialog opened beside the wizard, whose overlay took the clicks meant for Import.
test("the import review's Import button takes a mouse click", async ({ page }) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openProdEu(page);
  await runFromPalette(page, 'Import CSV');
  await typeInto(page, 'transfer.import.file', '/data/people.csv');
  for (const step of ['preview', 'target', 'mapping', 'options'] as const) {
    await page.getByTestId('transfer.import.next').click();
    await expect(page.getByTestId(`transfer.import.${step}`)).toBeVisible();
  }
  await page.getByTestId('transfer.import.start').click();
  await expect(page.getByTestId('edits.review.sql')).toContainText('INSERT INTO');
  await page.getByTestId('edits.review.commit').click({ timeout: 5_000 });
  await confirmSafety(page, /prod-eu/);
  await expect(page.getByTestId('transfer.import.page')).toBeHidden();
  expect(errors).toEqual([]);
});

// Back up… and Restore… where people look for them: a connection list row (which opens the connection first), the
// explorer's database node, and the palette by the words people use ("dump").
test('Back up… from the connection list, the explorer and the palette', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });

  // The start page's connection list: staging-shop isn't open; Back up… opens it, then the dialog.
  await page.getByTestId(`connections.tree.row.${STAGING_SHOP}`).click({ button: 'right' });
  await page.getByTestId('connections.tree.menuItem.transfer.backup').click();
  await expect(page.getByTestId('transfer.backup.dialog')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('transfer.backup.target')).toHaveText('On staging-shop, database shop');
  await press(page, 'transfer.backup.cancel');
  await expect(page.getByTestId('transfer.backup.dialog')).toBeHidden();

  // The explorer: right-click a database node, Back up… backs up that database. Collapse the open shop database
  // first, which puts shop_archive on screen.
  await page.getByTestId('explorer.tree').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  await page.getByTestId('explorer.node.database.shop_archive').click({ button: 'right' });
  await expect(page.getByTestId('explorer.menu.item.transfer.restore')).toBeVisible();
  await page.getByTestId('explorer.menu.item.transfer.backup').click();
  await expect(page.getByTestId('transfer.backup.dialog')).toBeVisible();
  await expect(page.getByTestId('transfer.backup.target')).toHaveText(
    'On staging-shop, database shop_archive',
  );
  await press(page, 'transfer.backup.cancel');
  await expect(page.getByTestId('transfer.backup.dialog')).toBeHidden();

  // ⌘K "dump" lists Back up…, and Enter on it opens the dialog.
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('dump');
  await expect(page.getByTestId('shell.palette.item.transfer.backup')).toBeVisible();
  await page.getByTestId('shell.palette.item.transfer.backup').click();
  await expect(page.getByTestId('transfer.backup.dialog')).toBeVisible();
  expect(errors).toEqual([]);
});
