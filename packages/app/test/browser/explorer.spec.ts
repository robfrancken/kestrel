import { expect, type Page } from '@playwright/test';

import { leaveHome, type MockApp, openApp, test } from './_harness';
import { openSqlite } from './a11y/screens';

// WP 2.1 acceptance criteria 1, 2 and 7 in a real browser on the mock core: the `huge` scenario's 10,000-table
// schema loads in < 300 ms, scrolls with no long task over 50 ms and filters within 100 ms; a keyboard-only
// walkthrough; light and dark screenshots in test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/** Opens prod-eu from Open Anything, keyboard only, trusting its first SSH hop's host key when asked. */
async function openProdEu(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type('prod-eu');
  await expect(
    page.getByTestId('openAnything.item.connection.0191f0a0-0000-7000-8000-000000000001'),
  ).toBeVisible();
  await page.keyboard.press('Enter');
  await answerOpenPrompts(page);
  await expect(page.getByTestId('explorer.header.name')).toHaveText('prod-eu');
}

// @perf: it measures load, scroll and filter times, so it runs alone (README.md).
test(
  'a 10,000-table schema loads, scrolls and filters within budget',
  { tag: '@perf' },
  async ({ page }, testInfo) => {
    const errors: string[] = [];
    await openApp(page, app, { scenario: 'huge', errors });
    await openProdEu(page);
    await expect(page.getByTestId('explorer.node.schema.bulk')).toBeVisible();

    // Load: from the click to the 10,000-row group on screen, measured in the page.
    const loadMs = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const started = performance.now();
          const done = (): boolean => {
            const group = document.querySelector('[data-testid="explorer.node.group.bulk.table"]');
            if (!group?.textContent?.includes('10,000')) return false;
            resolve(performance.now() - started);
            return true;
          };
          const observer = new MutationObserver(() => done() && observer.disconnect());
          observer.observe(document.body, { subtree: true, childList: true, characterData: true });
          (document.querySelector('[data-testid="explorer.node.schema.bulk"]') as HTMLElement).click();
        }),
    );

    // Scroll through every row, recording long tasks.
    const longTasks = await page.evaluate(async () => {
      const found: number[] = [];
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) found.push(entry.duration);
      });
      observer.observe({ type: 'longtask', buffered: false });
      const tree = document.querySelector('[data-testid="explorer.tree"]') as HTMLElement;
      for (let i = 0; i < 120; i++) {
        tree.scrollTop += tree.scrollHeight / 120;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      observer.disconnect();
      return found;
    });
    // The last row of the tree (public sorts after bulk), and only a window of rows in the DOM. Since UI-4a, a scope's
    // kinds after its tables fold into one row of their counts while they're closed, so that row ends the tree.
    await expect(page.getByTestId('explorer.node.more.public')).toBeVisible();
    await expect(page.getByTestId('explorer.node.more.public')).toContainText('3 types');
    expect(await page.locator('[role="treeitem"]').count()).toBeLessThan(200);

    // Filter: from the keystroke to the one matching row.
    const filterMs = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const input = document.querySelector('[data-testid="explorer.filter"]') as HTMLInputElement;
          const started = performance.now();
          const done = (): boolean => {
            const rows = document.querySelectorAll('[data-testid^="explorer.node.table.bulk."]');
            if (rows.length !== 1) return false;
            resolve(performance.now() - started);
            return true;
          };
          const observer = new MutationObserver(() => done() && observer.disconnect());
          observer.observe(document.body, { subtree: true, childList: true, characterData: true });
          input.value = 'table_04242';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }),
    );
    await expect(page.getByTestId('explorer.node.table.bulk.table_04242')).toBeVisible();

    testInfo.annotations.push({
      type: 'performance',
      description: `load ${loadMs.toFixed(0)} ms, longest task while scrolling ${Math.max(0, ...longTasks).toFixed(0)} ms, filter ${filterMs.toFixed(0)} ms`,
    });
    console.log(testInfo.annotations.at(-1)?.description);
    expect(loadMs).toBeLessThan(300);
    expect(longTasks.filter((d) => d > 50)).toEqual([]);
    expect(filterMs).toBeLessThan(100);
    expect(errors).toEqual([]);
  },
);

test('keyboard-only walkthrough, the database switch survives a reload, light and dark screenshots', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openProdEu(page);
  await expect(page.getByTestId('explorer.node.table.public.orders')).toBeVisible();

  // Tree: focus it, move and open with the keyboard.
  await page.getByTestId('explorer.tree').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('ord');
  await expect(page.getByTestId('explorer.node.table.public.order_items')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('explorer.node.table.public.orders')).toHaveAttribute(
    'aria-selected',
    'true',
  );

  // Enter opens the table's data (the table browser, WP 2.2).
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible({ timeout: 20_000 });

  // Context menu from the keyboard, then Show DDL.
  await page.getByTestId('explorer.tree').focus();
  await page.keyboard.press('Shift+F10');
  const showDdl = page.getByTestId('explorer.menu.item.explorer.showDdl');
  await expect(showDdl).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('explorer-menu-light.png') });
  await showDdl.focus();
  await page.keyboard.press('Enter');
  // The editor loads lazily; under heavy load that can take longer than the default 5 s.
  await expect(page.getByTestId('explorer.ddl.editor')).toContainText('CREATE TABLE', { timeout: 20_000 });
  await page.screenshot({ path: testInfo.outputPath('explorer-ddl-light.png') });

  // Database switcher (Mod+Shift+O).
  await page.getByTestId('explorer.tree').focus();
  await page.keyboard.press('ControlOrMeta+Shift+O');
  await expect(page.getByTestId('explorer.switcher')).toBeVisible();
  await page.keyboard.type('postgres');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('explorer.header.database')).toContainText('postgres');
  await expect(page.getByTestId('explorer.node.schema.analytics')).toHaveCount(0);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: testInfo.outputPath('explorer-dark.png') });

  // The choice survives a reload (the workspace keeps ConnectionTabs.database). The restored prod-eu tab connects
  // again, and the mock asks its host key again (it keeps no known hosts across a reload). App shortcuts wait while a
  // modal is open (UI hunt 3, #5), so its prompts are answered before ⌥⌘1 leaves Home.
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  const schemas = page.locator('[data-testid^="explorer.node.schema."]');
  await answerOpenPrompts(page, async () => (await schemas.count()) > 0);
  await leaveHome(page);
  await openProdEu(page);
  await expect(page.getByTestId('explorer.header.database')).toContainText('postgres');
  expect(errors).toEqual([]);
});

test("the Objects heading sits as far below the panel's top as Scratchpads does in the code applet", async ({
  page,
}) => {
  /** How far a panel's heading text starts below the panel's top edge. */
  const offset = async (panel: string, heading: string): Promise<number> => {
    const text = await page
      .getByTestId(heading)
      .locator('h2')
      .evaluate((el) => el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop));
    return text - ((await page.getByTestId(panel).boundingBox())?.y ?? 0);
  };
  await openApp(page, app, { scenario: 'code' });
  await page.getByTestId('shell.switcher.code').click();
  await expect(page.getByTestId('code.sidebar').locator('h2')).toBeVisible();
  const code = await offset('code.sidebar', 'code.sidebar');
  await page.getByTestId('shell.switcher.database').click();
  await openSqlite(page);
  const objects = await offset('shell.sidebar', 'shell.sidebar.explorer.tree');
  expect(code).toBeGreaterThan(15);
  expect(Math.abs(objects - code)).toBeLessThanOrEqual(1);
});

/**
 * Answers the connection prompts that opening prod-eu raises (host key, password) from the keyboard, until `done`: by
 * default its header shows. Under Home the explorer is hidden, so a caller there passes its own check.
 */
async function answerOpenPrompts(
  page: Page,
  done: () => Promise<boolean> = () => page.getByTestId('explorer.header.name').isVisible(),
): Promise<void> {
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let answered = 0; answered < 5; answered++) {
    await expect
      .poll(async () => (await hostKey.isVisible()) || (await secret.isVisible()) || (await done()), {
        timeout: 30_000,
      })
      .toBe(true);
    if (await hostKey.isVisible()) {
      await hostKey.focus();
      await page.keyboard.press('Enter');
    } else if (await secret.isVisible()) {
      await secret.focus();
      await page.keyboard.type('password');
      await page.keyboard.press('Enter');
    } else break;
  }
}

// The hunt of 2026-11-18, finding 3: the Open list stops at about a third of the panel and scrolls itself, keeping the
// front tab in view, so the object tree keeps its room however many tables are open.
test('the Open list scrolls past a third of the panel, so the object tree keeps its room', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, app);
  await openSqlite(page);
  const tree = page.getByTestId('explorer.tree');
  for (const name of [
    'addresses',
    'audit_log',
    'carts',
    'categories',
    'countries',
    'coupons',
    'currency_rates',
  ].concat(['customers', 'employees', 'event_log', 'gift_cards', 'inventory', 'orders', 'payments'])) {
    await tree.getByText(name, { exact: true }).first().dblclick();
    await expect(page.getByRole('tab', { name: new RegExp(`^${name}`) })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  }
  const panel = (await page.getByTestId('explorer.panel').boundingBox())?.height ?? 0;
  const open = (await page.getByTestId('explorer.open').boundingBox())?.height ?? 0;
  expect(open).toBeLessThanOrEqual(panel * 0.36);
  const list = page.getByTestId('explorer.open.list');
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  expect((await tree.boundingBox())?.height ?? 0).toBeGreaterThan(panel * 0.3);
  // The front tab is in view in the list.
  const front = list.locator('[aria-current="page"]');
  await expect(front).toContainText('payments');
  await expect(front).toBeInViewport();
});
