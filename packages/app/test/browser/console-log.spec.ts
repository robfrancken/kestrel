/// <reference types="node" />
import { cpus, loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

import { leaveHome, type MockApp, openApp, runFromPalette, test } from './_harness';

// WP 2.3 acceptance criteria 9 and 11 in mock mode: the console panel's shortcut, filters and empty state from the
// keyboard, with light and dark screenshots. Nothing in the browser build sends statements yet (the query feature is
// WP 2.3a), so the entries, filtering and the 5,000 cap are covered by the component tests.

const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/** Restores a window with local.sqlite active, since no connections UI is merged yet. */
async function withActiveConnection(page: Page): Promise<void> {
  await page.evaluate((connectionId) => {
    const layout = {
      sidebarWidth: 260,
      rightPanel: { open: false, width: 320, view: null },
      bottomPanel: { open: false, height: 200, view: null },
    };
    const workspace = {
      windowId: 'browser',
      activeApplet: 'database',
      database: {
        activeConnectionId: connectionId,
        connections: [{ connectionId, tabs: [], activeTabId: null, database: null, schema: null }],
        layout,
      },
      applets: {},
    };
    localStorage.setItem('suite.mock.v1.default.workspaces', JSON.stringify([workspace]));
  }, LOCAL_SQLITE);
  await page.reload();
  await leaveHome(page);
  await expect(page.getByTestId('shell.workspace')).toBeVisible();
}

test('toggles the console log and its filters from the keyboard', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await withActiveConnection(page);
  await page.emulateMedia({ colorScheme: 'light' });

  await page.keyboard.press('ControlOrMeta+Shift+L');
  await expect(page.getByTestId('console-log.panel')).toBeVisible();
  await expect(page.getByTestId('console-log.empty')).toBeVisible();

  await page.getByTestId('console-log.filter.origin').focus();
  await page.getByTestId('console-log.filter.origin').selectOption('editor');
  await page.getByTestId('console-log.filter.status').selectOption('error');
  await expect(page.getByTestId('console-log.filter.status')).toHaveValue('error');
  await page.screenshot({ path: testInfo.outputPath('console-log-light.png') });

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('console-log-dark.png') });

  await page.locator('body').click();
  await page.keyboard.press('ControlOrMeta+Shift+L');
  await expect(page.getByTestId('console-log.panel')).toBeHidden();
  expect(errors).toEqual([]);
});

const fsUrl = (relative: string): string => `/@fs${fileURLToPath(new URL(relative, import.meta.url))}`;

type PortWindow = Window & {
  __consolePort?: {
    mock: { state: { console(entry: Record<string, unknown>): void } };
    /** The core's end of the window port, and the window's. */
    core: MessagePort;
    window: MessagePort;
  };
};

/**
 * Opens the app over a real MessagePort to a mock core in the page, as the desktop window's port is: each message the
 * core sends arrives as a task of its own. Mock mode's in-memory pair delivers in microtasks, which hides the cost.
 */
async function openOverPort(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/' || url.pathname === '/index.html',
    async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        /<script type="module" src="[^"]*main\.ts"><\/script>/,
        `<script type="module">
          import '${fsUrl('../../../ui-kit/src/styles.css')}';
          import { createMockCore } from '${fsUrl('../../../mock-core/src/index.ts')}';
          import { messagePortTransport } from '${fsUrl('../../../rpc/src/index.ts')}';
          import { mountApp } from '/src/index.ts';
          const mock = createMockCore({ storage: localStorage });
          const { port1, port2 } = new MessageChannel();
          mock.connect(messagePortTransport(port2));
          await mountApp('#app', { transport: messagePortTransport(port1), preload: null });
          window.__consolePort = { mock, core: port2, window: port1 };
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  await page.goto(`${app.url}?scenario=default`);
  await page.evaluate(() => localStorage.clear());
  await withActiveConnection(page);
  await page.waitForFunction(() => '__consolePort' in window);
}

const ENTRIES = 5000;

/** A machine busier than its cores can't hold a main-thread budget: the bound relaxes, as query.spec.ts does. */
const machineBusy = (): boolean => (loadavg()[0] ?? 0) > cpus().length;

/** The statement numbers of the rows on screen, top to bottom. */
const shownNumbers = (page: Page): Promise<number[]> =>
  page
    .getByTestId('console-log.entry')
    .evaluateAll((rows) => rows.map((row) => Number(/SELECT (\d+)/.exec(row.textContent ?? '')?.[1] ?? -1)));

// @perf: it measures the main thread's time (ROB-137), so it runs alone (README.md). A SQL file's statements reached
// the window one console.entry per port message, and the store applied each on its own, so the open panel redrew once
// per statement: 5,000 entries took 51–58 s of main-thread time. Applied once per frame, they take about 0.2 s in this
// dev build on a busy machine.
test(
  `applies ${ENTRIES.toLocaleString('en')} console entries, one port message each, within budget and in order`,
  { tag: '@perf' },
  async ({ page }) => {
    // The first test of a worker also waits for Vite to optimise dependencies, which takes minutes on a busy machine.
    test.setTimeout(machineBusy() ? 300_000 : 120_000);
    await openOverPort(page);
    await page.keyboard.press('ControlOrMeta+Shift+L');
    await expect(page.getByTestId('console-log.empty')).toBeVisible();

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const taskMs = async (): Promise<number> => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      return (metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0) * 1000;
    };
    const before = await taskMs();
    // The core's side runs in this page too: the time it takes to send is measured and left out.
    const sendMs = await page.evaluate(
      ({ count, connectionId }) =>
        new Promise<number>((resolve) => {
          const { mock, core, window: windowPort } = (window as PortWindow).__consolePort!;
          const started = performance.now();
          for (let n = 0; n < count; n++)
            mock.state.console({
              connectionId,
              sessionKey: 'job:1',
              origin: 'sqlFile',
              sql: `SELECT ${n}`,
              startedAt: new Date().toISOString(),
              durationMs: 3,
              status: 'ok',
              rowCount: 1,
              rowsAffected: null,
              error: null,
            });
          const sent = performance.now() - started;
          // Sent after the last entry, which the window has handled once this arrives; the client ignores it. The
          // frame after it applies whatever is left, and the timeout lets that frame's work finish.
          windowPort.addEventListener('message', (event: MessageEvent) => {
            if ((event.data as { t?: unknown }).t === 'perf.marker')
              requestAnimationFrame(() => setTimeout(() => resolve(sent)));
          });
          core.postMessage({ t: 'perf.marker' });
        }),
      { count: ENTRIES, connectionId: LOCAL_SQLITE },
    );
    const windowMs = (await taskMs()) - before - sendMs;
    test.info().annotations.push({ type: 'main-thread', description: `${Math.round(windowMs)} ms` });
    expect(windowMs, `main-thread ms for ${ENTRIES} entries`).toBeLessThan(machineBusy() ? 2000 : 500);

    await expect(page.getByTestId('console-log.count')).toContainText('5,000');
    const list = page.getByTestId('console-log.list');
    for (const [scrollTop, first, last] of [
      [0, 0, null],
      [Number.MAX_SAFE_INTEGER, null, ENTRIES - 1],
    ] as const) {
      await list.evaluate((el, top) => el.scrollTo({ top }), scrollTop);
      await expect
        .poll(async () => {
          const numbers = await shownNumbers(page);
          const consecutive = numbers.every((n, i) => i === 0 || n === numbers[i - 1]! + 1);
          return (
            consecutive &&
            (first === null || numbers[0] === first) &&
            (last === null || numbers.at(-1) === last)
          );
        })
        .toBe(true);
    }
  },
);
