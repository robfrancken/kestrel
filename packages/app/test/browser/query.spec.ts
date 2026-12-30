/// <reference types="node" />
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

import { leaveHome, lineCount, type MockApp, test } from './_harness';

// WP 2.3a in Chromium against the mock core: streaming a 1,000,000-row result with a live count and cancel, and no
// long main-thread task while it streams (acceptance criterion 2, a preview of PERF-7). No connections UI exists
// yet, so the page's entry script is swapped for one that mounts the same app and hands the test its shell;
// connections open the way the connections feature will.

const IDS = {
  prodEu: '0191f0a0-0000-7000-8000-000000000001',
  localSqlite: '0191f0a0-0000-7000-8000-000000000004',
};
const resultsDir = fileURLToPath(new URL('../../../../test-results/query/', import.meta.url));

// The first page load waits for Vite to optimise dependencies.
test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

type TestWindow = Window & {
  __queryTest: {
    shell: {
      core: {
        client: {
          connections: { open(params: { id: string }): Promise<unknown> };
        };
      };
      connections: { opened(info: unknown): void };
      workspace: { setActiveConnection(id: string | null): void };
      settings: { set(key: string, value: unknown): Promise<void>; get(key: string): unknown };
      commands: { execute(id: string, args?: unknown): Promise<unknown> };
    };
  };
  __longTasks?: number[];
  __liveCounts?: string[];
  __opening?: Promise<void>;
};

async function openTestApp(page: Page, errors: string[], scenario = 'default'): Promise<void> {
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
          import '/src/styles.css';
          import { mountApp } from '/src/index.ts';
          window.__queryTest = await mountApp('#app');
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  await page.goto(`${app.url}?scenario=${scenario}`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  await page.waitForFunction(() => '__queryTest' in window);
}

/** Opens a fixture connection, answering its SSH host-key and password prompts in the connections dialogs. */
async function openConnection(page: Page, id: string): Promise<void> {
  await page.evaluate((connectionId) => {
    const w = window as unknown as TestWindow;
    const { shell } = w.__queryTest;
    w.__opening = shell.core.client.connections.open({ id: connectionId }).then((info) => {
      shell.connections.opened(info);
      shell.workspace.setActiveConnection(connectionId);
    });
  }, id);
  const opened = page.getByTestId('shell.tabContent');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let answered = 0; answered < 5; answered++) {
    await expect(hostKey.or(secret).or(opened).first()).toBeVisible();
    if (await hostKey.isVisible()) await hostKey.click();
    else if (await secret.isVisible()) {
      await secret.fill('password');
      await page.getByTestId('connections.prompt.secret.submit').click();
    } else break;
  }
  await page.evaluate(() => (window as unknown as TestWindow).__opening);
  await expect(hostKey.or(secret)).toHaveCount(0);
}

/** Opens a query tab with `sql` and waits for its editor. */
async function newQuery(page: Page, sql: string): Promise<void> {
  await page.evaluate(
    (text) =>
      (window as unknown as TestWindow).__queryTest.shell.commands.execute('query.newTab', { sql: text }),
    sql,
  );
  await expect(page.locator('[data-testid="query.editor"] .cm-content')).toBeVisible();
}

async function focusEditorAt(page: Page, position: 'start' | 'end'): Promise<void> {
  await page.locator('[data-testid="query.editor"] .cm-content').click();
  await page.keyboard.press(position === 'end' ? 'ControlOrMeta+End' : 'ControlOrMeta+Home');
}

function machineBusy(): boolean {
  return (loadavg()[0] ?? 0) > cpus().length && process.env['QUERY_PERF_STRICT'] !== '1';
}

// @perf: it measures main-thread long tasks while a million rows stream, so it runs alone (README.md).
test(
  'streams 1,000,000 rows with a live count, stays responsive, and cancel stops a stream',
  { tag: '@perf' },
  async ({ page }) => {
    // The first test of the file also waits for Vite to optimise dependencies; on a busy machine streaming a million
    // mock rows alone can take minutes (the perf assertions below are relaxed there too).
    test.setTimeout(machineBusy() ? 600_000 : 240_000);
    const errors: string[] = [];
    await openTestApp(page, errors, 'huge');
    await openConnection(page, IDS.localSqlite);
    await newQuery(page, '-- mock:rows=1000000\nSELECT * FROM generated;');

    // The live counts are recorded in the page, not polled from the test: the stream lasts about a second, and a poll
    // that found the count and then read it could wait for it until the test timeout once the stream had finished
    // (issue #97: the gap between the two calls grows on a busy machine).
    await page.evaluate(() => {
      const w = window as unknown as TestWindow;
      w.__longTasks = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.__longTasks?.push(entry.duration);
      }).observe({ type: 'longtask', buffered: false });
      w.__liveCounts = [];
      new MutationObserver(() => {
        const text = document.querySelector('[data-testid="query.results.progress"]')?.textContent?.trim();
        if (text && w.__liveCounts?.at(-1) !== text) w.__liveCounts?.push(text);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });

    // Run from the keyboard (Run all, so the mock sees its -- mock:rows comment); the count goes up while it streams.
    await focusEditorAt(page, 'end');
    const started = Date.now();
    await page.keyboard.press('ControlOrMeta+Shift+Enter');
    await expect(page.getByTestId('query.results.summary')).toContainText(' rows in ', { timeout: 60_000 });
    const streamMs = Date.now() - started;
    const counts = new Set(await page.evaluate(() => (window as unknown as TestWindow).__liveCounts ?? []));
    // One finished result counts its rows once, in the results' header (calm-UI pass, #1027).
    await expect(page.getByTestId('query.results.summary')).toContainText('1,000,000 rows');
    expect(counts.size).toBeGreaterThan(2);
    // The grid shows rows while and after streaming.
    await expect(page.getByTestId('grid.cell').first()).toBeVisible();
    const longTasks = await page.evaluate(() => (window as unknown as TestWindow).__longTasks ?? []);

    // Cancel mid-stream with the shortcut.
    await focusEditorAt(page, 'end');
    await page.keyboard.press('ControlOrMeta+Shift+Enter');
    await expect(page.getByTestId('query.results.progress')).toContainText('rows');
    await page.keyboard.press('ControlOrMeta+.');
    await expect(page.getByTestId('query.results.summary')).toContainText('Cancelled');
    const cancelledCount = await page.locator('[data-testid$=".count"]').first().innerText();
    expect(cancelledCount).not.toContain('1,000,000');

    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(
      `${resultsDir}streaming.json`,
      JSON.stringify(
        { rows: 1_000_000, streamMs, liveCounts: counts.size, longTasksMs: longTasks, loadavg: loadavg()[0] },
        null,
        2,
      ),
    );
    if (!machineBusy()) expect(Math.max(0, ...longTasks)).toBeLessThanOrEqual(50);
    expect(errors).toEqual([]);
  },
);

const setTheme = (page: Page, theme: 'light' | 'dark'): Promise<void> =>
  page.evaluate(
    (value) => (window as unknown as TestWindow).__queryTest.shell.settings.set('appearance.theme', value),
    theme,
  );

const resultTabs = (page: Page) =>
  page.locator(
    '[data-testid^="query.results.tab."]:not([data-testid$=".messages"]):not([data-testid$=".plan"])',
  );

test('runs a statement, a selection and everything, with result and message tabs', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.prodEu);
  await newQuery(page, 'SELECT * FROM customers;\nSELECT * FROM orders;');
  await setTheme(page, 'light');

  // The statement at the cursor.
  await focusEditorAt(page, 'start');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(resultTabs(page)).toHaveCount(1);
  await expect(resultTabs(page).first()).toContainText('SELECT … customers');

  // A selection: the second line.
  await focusEditorAt(page, 'end');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(resultTabs(page)).toHaveCount(1);
  await expect(resultTabs(page).first()).toContainText('SELECT … orders');

  // Everything: two result tabs and two messages.
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(resultTabs(page)).toHaveCount(2);
  await expect(page.getByTestId('grid.cell').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('query-results-light.png') });
  await page.getByTestId('query.results.tab.messages').click();
  await expect(page.locator('[data-testid^="query.messages.row."]')).toHaveCount(2);
  expect(errors).toEqual([]);
});

// Hunt 5, design question 7: at the default 1200 × 800, with History open in the right panel, a result's row count
// keeps one line ("3 rows" broke over two beside Add row and Delete selected rows). One finished result counts its rows
// in the results' header only (calm-UI pass).
test('at 1200 × 800 with History open, a result’s row count keeps one line', async ({ page }) => {
  const errors: string[] = [];
  await page.setViewportSize({ width: 1200, height: 800 });
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  await newQuery(page, 'SELECT * FROM countries;');
  await page.keyboard.press('ControlOrMeta+Shift+H');
  await expect(page.getByTestId('history.panel')).toBeVisible();
  await focusEditorAt(page, 'start');
  await page.keyboard.press('ControlOrMeta+Enter');
  const count = page.getByTestId('query.results.summary');
  await expect(count).toContainText('rows');
  expect(await lineCount(count)).toBe(1);
  await expect(page.locator('[data-testid^="query.result."][data-testid$=".count"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('asks before a write on prod-eu: cancelling runs nothing, confirming runs it', async ({ page }) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.prodEu);
  await newQuery(page, "UPDATE orders SET status = 'paid' WHERE id = 1;");
  await focusEditorAt(page, 'end');

  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
  await page.getByTestId('safety.confirm.cancel').click();
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  await expect(page.getByTestId('query.results.summary')).toHaveCount(0);

  await page.getByTestId('query.toolbar.run').click();
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
  await page.getByTestId('safety.confirm.confirm').click();
  await expect(page.getByTestId('query.results.summary')).toContainText('Finished');
  await expect(page.getByTestId('query.messages.row.0')).toContainText('1 row affected');
  expect(errors).toEqual([]);
});

test('rejects writes on a read-only connection with an explanation', async ({ page }) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await page.evaluate(async () => {
    const { shell } = (window as unknown as TestWindow).__queryTest;
    const levels = shell.settings.get('safety.defaultLevels') as Record<string, string>;
    await shell.settings.set('safety.defaultLevels', { ...levels, local: 'readOnly' });
  });
  await openConnection(page, IDS.localSqlite);
  await newQuery(page, 'DELETE FROM orders WHERE id = 1;');
  await expect(page.getByTestId('query.readOnlyBanner')).toHaveText(
    'Read-only connection: writes will be rejected',
  );
  await focusEditorAt(page, 'end');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('query.runError')).toContainText('This connection is read-only');
  expect(errors).toEqual([]);
});

// UI bug hunt, finding 1: the resizable panels clip each pane's outer card ring, which left only its corner arcs. The
// polish pass (2026-12-24): without the ring a pane had no edge at all, so a border draws it inside the card.
test('the editor and results panes draw their edge as a border, not a ring their panels would clip', async ({
  page,
}) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  await newQuery(page, 'SELECT 1;');
  for (const pane of ['query.editor', 'query.results']) {
    const shadow = await page.getByTestId(pane).evaluate((el) => getComputedStyle(el).boxShadow);
    // Tailwind writes shadow-none as transparent layers.
    expect(shadow.match(/rgba?\([^)]*\)/g)?.filter((colour) => !/,\s*0\)$/.test(colour)) ?? [], pane).toEqual(
      [],
    );
    const edge = await page.getByTestId(pane).evaluate((el) => {
      const style = getComputedStyle(el);
      return { width: style.borderTopWidth, colour: style.borderTopColor };
    });
    expect(edge.width, pane).toBe('1px');
    expect(edge.colour, pane).not.toMatch(/transparent|,\s*0\)$/);
  }
  expect(errors).toEqual([]);
});

test('a new query tab takes the focus in its editor, from the sidebar button and from ⌘T', async ({
  page,
}) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  await page.getByTestId('explorer.newQuery').click();
  await expect(editor).toBeFocused();
  // A space no longer presses the button again and opens a second tab.
  await page.keyboard.type(' select 1');
  await expect(editor).toHaveText(' select 1');
  await page.keyboard.press('ControlOrMeta+T');
  await expect(editor).toBeFocused();
  await page.keyboard.type('select 2');
  await expect(editor).toHaveText('select 2');
  await expect(page.getByRole('tab', { name: /^Query \d/ })).toHaveCount(2);
  expect(errors).toEqual([]);
});

/** The alpha of a computed colour: `rgb(r, g, b)`, `rgba(r, g, b, a)` or a space-separated `… / a)` form. */
function alphaOf(colour: string): number {
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(colour);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(colour);
  return rgba ? Number(rgba[1]) : 1;
}

// D4 final review, item 1: the selection paints above the line backgrounds, but a click on selected text still
// reaches CodeMirror (which listens on the content), and an opaque --accent-soft never hides the selected glyphs.
test('a click inside the selection puts the caret there, and the selection lets the text show through', async ({
  page,
}) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  await newQuery(page, 'SELECT id, email FROM customers;');
  const editor = page.locator('[data-testid="query.editor"] .cm-editor');
  const content = editor.locator('.cm-content');
  const selection = editor.locator('.cm-selectionBackground');
  await content.click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(selection).not.toHaveCount(0);

  // Click on the "e" of "email", inside the selection: the selection collapses to a caret before it.
  const box = await content.evaluate((el) => {
    const text = [...el.querySelectorAll('.cm-line')]
      .flatMap((line) => [...line.childNodes])
      .flatMap((node) => (node.nodeType === Node.TEXT_NODE ? [node] : [...node.childNodes]))
      .find((node) => node.textContent?.includes('email'));
    if (!text) throw new Error('No "email" text');
    const range = document.createRange();
    const at = text.textContent!.indexOf('email');
    range.setStart(text, at);
    range.setEnd(text, at + 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(box.x, box.y);
  await expect(selection).toHaveCount(0);
  await expect(content).toBeFocused();
  await page.keyboard.type('X');
  await expect(content).toContainText('SELECT id, Xemail FROM customers;');

  // An imported theme can make --accent-soft opaque: the selection keeps its alpha at 0.35 or less.
  await page.keyboard.press('ControlOrMeta+a');
  await expect(selection).not.toHaveCount(0);
  await editor.evaluate((el) => el.style.setProperty('--accent-soft', '#3366ff'));
  const background = await selection.first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(background, 'the capped colour parses').not.toBe('rgba(0, 0, 0, 0)');
  expect(alphaOf(background), background).toBeLessThanOrEqual(0.35);
  expect(errors).toEqual([]);
});

test('keeps the draft, cursor and selection through a reload', async ({ page }) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  await newQuery(page, '');
  await page.locator('[data-testid="query.editor"] .cm-content').click();
  await page.keyboard.type('SELECT 1 AS one;\nSELECT 2 AS two;');
  // Put the cursor after "SELECT 1".
  await page.keyboard.press('ControlOrMeta+Home');
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1500);

  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  const content = page.locator('[data-testid="query.editor"] .cm-content');
  await expect(content).toContainText('SELECT 2 AS two;');
  await content.focus();
  await page.keyboard.type('0');
  await expect(content).toContainText('SELECT 10 AS one;');
  expect(errors).toEqual([]);
});

test('closing a tab mid-transaction asks, and the choice is honoured', async ({ page }) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  await newQuery(page, 'BEGIN;');
  await focusEditorAt(page, 'end');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('query.toolbar.transaction')).toHaveText('Transaction open');

  await page.evaluate(
    () => void (window as unknown as TestWindow).__queryTest.shell.commands.execute('app.closeTab'),
  );
  await expect(page.getByTestId('query.closeTransaction')).toBeVisible();
  // Keep open: the tab stays, still in its transaction.
  await expect(page.getByTestId('query.closeTransaction.cancel')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('query.closeTransaction')).toBeHidden();
  await expect(page.getByTestId('query.tab')).toBeVisible();

  await page.evaluate(
    () => void (window as unknown as TestWindow).__queryTest.shell.commands.execute('app.closeTab'),
  );
  await page.getByTestId('query.closeTransaction.rollback').click();
  await expect(page.getByTestId('query.tab')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('works from the keyboard alone, in light and dark', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.prodEu);
  await setTheme(page, 'dark');

  // New tab, type, format, run, explain — all from the keyboard.
  await page.locator('body').click();
  await page.keyboard.press('ControlOrMeta+t');
  const content = page.locator('[data-testid="query.editor"] .cm-content');
  await expect(content).toBeVisible();
  await content.focus();
  await page.keyboard.type('select id, email from customers where id < 50');
  await page.keyboard.press('Shift+Alt+F');
  await expect(content).toContainText('SELECT');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(resultTabs(page)).toHaveCount(1);
  // ⌥⌘E shows the visual plan (WP 5.9) after the results.
  await page.keyboard.press('ControlOrMeta+Alt+e');
  const plan = page.getByTestId('query.results.tab.plan');
  await expect(plan).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('query.plan.tree')).toBeVisible();

  // Into the results with Tab, across sub-tabs with the arrow keys.
  await plan.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('query.results.tab.messages')).toBeFocused();
  await expect(page.getByTestId('query.messages')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('query-messages-dark.png') });
  await page.keyboard.press('ArrowLeft');
  await expect(plan).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(resultTabs(page).first()).toBeFocused();
  await expect(page.getByTestId('grid.root')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('query-results-dark.png') });
  expect(errors).toEqual([]);
});

// WP 10.3 (SQL-16): Vim mode. On Windows and Linux the app and Vim would share Ctrl, so this test pretends to be
// Linux: CodeMirror and the extension read navigator.platform, the app reads the user agent.

const setSetting = (page: Page, key: string, value: unknown): Promise<void> =>
  page.evaluate(([k, v]) => (window as unknown as TestWindow).__queryTest.shell.settings.set(k, v), [
    key,
    value,
  ] as const);

/** The fixture's saved queries, through the core client. */
const savedQueries = (page: Page): Promise<{ id: string; sql: string }[]> =>
  page.evaluate(async () => {
    const shell = (window as unknown as TestWindow).__queryTest.shell as unknown as {
      core: { client: { savedQueries: { list(): Promise<{ queries: { id: string; sql: string }[] }> } } };
    };
    return (await shell.core.client.savedQueries.list()).queries;
  });

test('Vim mode: the setting switches open tabs live; on Linux Ctrl+D scrolls, Ctrl+W closes the tab, :w saves', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'Linux x86_64' });
    Object.defineProperty(navigator, 'userAgent', {
      get: () =>
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
    });
  });
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  const [saved] = await savedQueries(page);
  if (!saved) throw new Error('The mock has no saved queries');

  // Two tabs: the saved query and a long script; Vim turns on in both at once.
  await page.evaluate(
    (id) =>
      (window as unknown as TestWindow).__queryTest.shell.commands.execute('query.openSaved', {
        savedQueryId: id,
      }),
    saved.id,
  );
  await expect(page.locator('[data-testid="query.editor"] .cm-content')).toBeVisible();
  const script = Array.from({ length: 300 }, (_, i) => `SELECT ${i + 1};`).join('\n');
  await newQuery(page, script);
  const status = page.getByTestId('sql-editor.vimStatus');
  await expect(status).toHaveCount(0);
  await setSetting(page, 'editor.keyBindings', 'vim');
  await expect(status).toContainText('NORMAL');

  // Ctrl+D is Vim's half-page scroll, not the editor's "add next occurrence".
  await focusEditorAt(page, 'start');
  const scroller = page.locator('[data-testid="query.editor"] .cm-scroller');
  await page.keyboard.press('Escape');
  await page.keyboard.type('gg');
  await page.keyboard.press('Control+d');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('[data-testid="query.editor"] .cm-selectionMatch')).toHaveCount(0);

  // Ctrl+W closes the tab in normal mode; the saved query's tab is next, already in Vim mode.
  await page.keyboard.press('Control+w');
  await expect(page.locator('[data-testid="query.editor"] .cm-content')).toContainText(
    saved.sql.split('\n')[0] ?? '',
  );
  await expect(status).toContainText('NORMAL');

  // :w saves it.
  await focusEditorAt(page, 'end');
  await page.keyboard.press('Escape');
  await page.keyboard.type('Go');
  await page.keyboard.type('-- edited in Vim');
  await page.keyboard.press('Escape');
  await page.keyboard.type(':w');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await savedQueries(page)).find((q) => q.id === saved.id)?.sql)
    .toContain('-- edited in Vim');

  // Off again: the status line goes, the text stays.
  await setSetting(page, 'editor.keyBindings', 'default');
  await expect(status).toHaveCount(0);
  await expect(page.locator('[data-testid="query.editor"] .cm-content')).toContainText('-- edited in Vim');
  expect(errors).toEqual([]);
});

test('an editable result: bulk edit 3 rows in row detail, and paste as new rows with ⇧⌘V, Enter', async ({
  page,
}) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.localSqlite);
  await newQuery(page, 'SELECT * FROM countries');
  await focusEditorAt(page, 'start');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(resultTabs(page)).toHaveCount(1);
  const pending = page.locator('[data-testid^="query.result."][data-testid$=".edits.pending"]');
  const nameCell = (row: number) =>
    page.locator(`[data-row="${row}"] [role="gridcell"][data-column="name"]`).first();
  await expect(nameCell(0)).toBeVisible();

  // Bulk edit: select rows 1–3, Edit 3 rows…, set name once.
  await nameCell(0).click();
  await nameCell(2).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Shift+F10');
  await page.locator('[data-testid="grid.menu"] [data-id="row.bulkEdit"]').click();
  await expect(page.getByTestId('rowDetail.bulk.count')).toHaveText('Editing 3 rows');
  const name = page.getByTestId('rowDetail.field.name.value');
  await name.fill('Bulk country');
  await name.press('Tab');
  await expect(pending).toHaveText('3 changes');
  await page
    .locator('[data-testid^="query.result."][data-testid$=".grid"]')
    .first()
    .locator('[data-testid="grid.viewport"]')
    .focus();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(pending).toHaveCount(0);

  // Paste as new rows: ⇧⌘V with the result's grid focused, Enter.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('code\tname\nQ1\tQueueland\nQ2\tQuayland\n'));
  await page.getByTestId('grid.viewport').first().focus();
  await page.keyboard.press('ControlOrMeta+Shift+V');
  await expect(page.getByTestId('edits.pasteRows')).toBeVisible();
  await expect(page.getByTestId('edits.pasteRows.title')).toHaveText('Paste 2 rows into countries');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edits.pasteRows')).toBeHidden();
  await expect(pending).toHaveText('2 changes');
  expect(errors).toEqual([]);
});

test('SQL files in a browser: open through the prompt, the dot, save, outside changes, Don’t save and reopen', async ({
  page,
}) => {
  const errors: string[] = [];
  await openTestApp(page, errors, 'files');
  await openConnection(page, IDS.localSqlite);
  const ORDERS = '/mock/project/queries/orders.sql';
  const DISK_KEY = 'suite.mock.v1.files.sqlFiles';
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  const disk = () =>
    page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, { text: string }>,
      DISK_KEY,
    );
  /** Changes or deletes the file "outside" the app: the mock reads its files from this key on every call. */
  const outside = (text: string | null) =>
    page.evaluate(
      ([key, path, value]) => {
        const files = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, { text: string }>;
        if (value === null) delete files[path];
        else files[path] = { ...files[path]!, text: value, modifiedAt: new Date().toISOString() } as never;
        localStorage.setItem(key, JSON.stringify(files));
      },
      [DISK_KEY, ORDERS, text] as const,
    );
  const focusWindow = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));

  // No native dialog in a browser: Open asks for the path in a prompt.
  await page.keyboard.press('ControlOrMeta+O');
  await page.getByTestId('shell.dialog.input').fill(ORDERS);
  await page.getByTestId('shell.dialog.confirm').click();
  const tab = page.getByRole('tab', { name: /^orders\.sql/ });
  await expect(tab).toBeVisible();
  await expect(page.getByTestId('query.file.bar.format')).toHaveText('UTF-8 · CRLF');
  await expect(editor).toContainText('SELECT * FROM orders');

  // An edit shows the dot; ⌘S saves and clears it.
  await focusEditorAt(page, 'end');
  await page.keyboard.type('-- edited');
  const tabId = ((await tab.getAttribute('data-testid')) ?? '').slice('shell.tab.'.length);
  await expect(page.getByTestId(`shell.tab.${tabId}.modified`)).toBeAttached();
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId(`shell.tab.${tabId}.modified`)).toHaveCount(0);
  await expect.poll(async () => (await disk())[ORDERS]?.text).toContain('-- edited');

  // Changed outside while modified: the "changed on disk" banner; Keep my version, then ⌘S replaces it.
  await focusEditorAt(page, 'end');
  await page.keyboard.type(' again');
  await outside('SELECT 1 AS theirs;\n');
  await focusWindow();
  await expect(page.getByTestId('query.file.banner')).toHaveAttribute('data-banner', 'changedOnDisk');
  await page.getByTestId('query.file.banner.keep').click();
  await expect(page.getByTestId('query.file.banner')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+S');
  await expect.poll(async () => (await disk())[ORDERS]?.text).toContain('-- edited again');

  // A save that meets a newer version: the conflict banner; Reload takes the disk's.
  await focusEditorAt(page, 'end');
  await page.keyboard.type(' twice');
  await outside('SELECT 2 AS theirs;\n');
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId('query.file.banner')).toHaveAttribute('data-banner', 'saveConflict');
  await page.getByTestId('query.file.banner.reload').click();
  await expect(editor).toContainText('SELECT 2 AS theirs;');
  await expect(page.getByTestId('query.file.banner')).toHaveCount(0);

  // Deleted outside: "no longer on disk", and the tab is modified.
  await outside(null);
  await focusWindow();
  await expect(page.getByTestId('query.file.banner')).toHaveAttribute('data-banner', 'deleted');
  await expect(page.getByTestId(`shell.tab.${tabId}.modified`)).toBeAttached();

  // Close: Don't save; Reopen closed tab brings the text back, still modified.
  await page.evaluate(
    () => void (window as unknown as TestWindow).__queryTest.shell.commands.execute('app.closeTab'),
  );
  await expect(page.getByTestId('query.file.saveChanges')).toBeVisible();
  await page.getByTestId('query.file.saveChanges.discard').click();
  await expect(tab).toHaveCount(0);
  await page.evaluate(
    () => void (window as unknown as TestWindow).__queryTest.shell.commands.execute('app.reopenClosedTab'),
  );
  await expect(tab).toBeVisible();
  await expect(editor).toContainText('SELECT 2 AS theirs;');
  await expect(page.getByTestId(`shell.tab.${tabId}.modified`)).toBeAttached();
  await expect(page.getByTestId('query.file.banner')).toHaveAttribute('data-banner', 'deleted');
  expect(errors).toEqual([]);
});
