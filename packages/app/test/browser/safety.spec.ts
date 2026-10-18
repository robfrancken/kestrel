/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import type { ConfirmationRequired, SafetyOrigin } from '@suite/contracts';
import { expect, test, type Page } from '@playwright/test';

import {
  destructiveOnProduction,
  ORIGINS,
} from '#app/applets/database/features/safety/__tests__/fixtures/origins';
import { leaveHome, type MockApp, startMockApp } from './_harness';

// WP 2.6: the rich confirmation for every origin, typed confirmation on production, the safe-mode status control,
// the read-only title, a keyboard-only walkthrough, and screenshots of the environment cues in both themes
// (acceptance criteria 1–4, 6 and 7). No connections UI exists yet, so the page's entry script is swapped for one
// that mounts the same app and hands the test its shell; connections open the way the connections feature will.

const IDS = {
  prodEu: '0191f0a0-0000-7000-8000-000000000001',
  stagingShop: '0191f0a0-0000-7000-8000-000000000002',
  localSqlite: '0191f0a0-0000-7000-8000-000000000004',
};
const styles = fileURLToPath(new URL('../../../ui-kit/src/styles.css', import.meta.url));

// The first page load waits for Vite to optimise dependencies.
test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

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
          window.__safetyTest = await mountApp('#app');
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
  await page.waitForFunction(() => '__safetyTest' in window);
}

type TestWindow = Window & {
  __safetyTest: {
    shell: {
      core: {
        client: {
          on(event: 'prompt.request', cb: (payload: { promptId: string; kind: string }) => void): () => void;
          connections: { open(params: { id: string }): Promise<unknown> };
          prompts: { respond(params: { promptId: string; response: unknown }): Promise<void> };
        };
      };
      connections: { opened(info: unknown): void };
      workspace: { setActiveConnection(id: string | null): void };
      settings: { set(key: string, value: unknown): Promise<void> };
      services: { get(id: 'executionConfirm'): { confirm(request: unknown): Promise<boolean> } };
    };
  };
  __answer?: Promise<boolean>;
  __opening?: Promise<void>;
};

/**
 * Opens a fixture connection. The connections feature (WP 1.11) shows the core's host-key and password prompts, so
 * the test answers them through those dialogs, the way a user would.
 */
async function openConnection(page: Page, id: string): Promise<void> {
  await page.evaluate((connectionId) => {
    const w = window as unknown as TestWindow;
    const { shell } = w.__safetyTest;
    w.__opening = shell.core.client.connections.open({ id: connectionId }).then((info) => {
      shell.connections.opened(info);
      shell.workspace.setActiveConnection(connectionId);
    });
  }, id);
  const badge = page.getByTestId('safety.environment.badge');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let answered = 0; answered < 5; answered++) {
    await expect(hostKey.or(secret).or(badge).first()).toBeVisible();
    if (await hostKey.isVisible()) await hostKey.click();
    else if (await secret.isVisible()) {
      await secret.fill('password');
      await page.getByTestId('connections.prompt.secret.submit').click();
    } else break;
  }
  await page.evaluate(() => (window as unknown as TestWindow).__opening);
  await expect(badge).toBeVisible();
}

/** Asks executionConfirm without waiting; `answer()` reads the result once the dialog is closed. */
async function ask(page: Page, request: ConfirmationRequired & { origin: SafetyOrigin }): Promise<void> {
  await page.evaluate((r) => {
    const w = window as unknown as TestWindow;
    w.__answer = w.__safetyTest.shell.services.get('executionConfirm').confirm(r);
  }, request);
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
}

const answer = (page: Page): Promise<boolean | undefined> =>
  page.evaluate(() => (window as unknown as TestWindow).__answer);

const setTheme = (page: Page, theme: 'light' | 'dark'): Promise<void> =>
  page.evaluate(
    (value) => (window as unknown as TestWindow).__safetyTest.shell.settings.set('appearance.theme', value),
    theme,
  );

test('every origin uses the rich dialog, with typed confirmation on production', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.prodEu);
  for (const origin of ORIGINS) {
    await ask(page, destructiveOnProduction(origin));
    await expect(page.getByTestId('shell.dialog')).toHaveCount(0);
    await expect(page.getByTestId('safety.confirm.heading')).toContainText('prod-eu (production)');
    await expect(page.getByTestId('safety.confirm.statement')).toHaveCount(3);
    if (origin === 'editor')
      await page.screenshot({ path: testInfo.outputPath('safety-confirm-production.png') });
    const confirm = page.getByTestId('safety.confirm.confirm');
    await expect(confirm).toBeDisabled();
    await page.getByTestId('safety.confirm.typedName').fill('prod-eu ');
    await expect(confirm).toBeDisabled();
    await page.getByTestId('safety.confirm.typedName').press('Enter');
    await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
    await page.getByTestId('safety.confirm.typedName').fill('PROD-EU');
    await expect(confirm).toBeDisabled();
    await confirm.dblclick({ force: true });
    await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
    await page.getByTestId('safety.confirm.typedName').fill('prod-eu');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
    expect(await answer(page)).toBe(true);
  }
  expect(errors).toEqual([]);
});

test('keyboard only: Cancel has focus, Escape cancels, the typed name and Enter confirm', async ({
  page,
}) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.prodEu);

  await ask(page, destructiveOnProduction('editor'));
  await expect(page.getByTestId('safety.confirm.cancel')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  expect(await answer(page)).toBe(false);

  await ask(page, destructiveOnProduction('editor'));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  expect(await answer(page)).toBe(false);

  await ask(page, destructiveOnProduction('editor'));
  await expect(page.getByTestId('safety.confirm.cancel')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('safety.confirm.typedName')).toBeFocused();
  await page.keyboard.type('prod-e');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
  await page.keyboard.type('u');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  expect(await answer(page)).toBe(true);
  expect(errors).toEqual([]);
});

test('the status bar changes the level; read-only shows in the status and the title', async ({ page }) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.stagingShop);
  await expect(page).toHaveTitle(/^staging-shop — \S.+$/);
  await expect(page.getByTestId('safety.status.label')).toHaveText('Confirm writes');

  await page.getByTestId('safety.status.trigger').click();
  await page.getByTestId('safety.status.level.readOnly').click();
  await expect(page.getByTestId('safety.status.label')).toHaveText('Read-only');
  await expect(page).toHaveTitle(/^staging-shop — \S.+ \(read-only\)$/);

  // From the keyboard: open the menu, pick "Environment default".
  await page.getByTestId('safety.status.trigger').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('safety.status.menu')).toBeVisible();
  await page.getByTestId('safety.status.level.default').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('safety.status.label')).toHaveText('Confirm writes');

  await page.getByTestId('safety.status.help').click();
  await expect(page.getByTestId('safety.help')).toBeVisible();
  await expect(page.getByTestId('safety.help.level')).toHaveCount(5);
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('lowering safe mode on production asks, and off needs the typed name', async ({ page }) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await openConnection(page, IDS.prodEu);
  await expect(page).toHaveTitle(/^prod-eu — \S.+ — production$/);

  await page.getByTestId('safety.status.trigger').click();
  await page.getByTestId('safety.status.level.off').click();
  await expect(page.getByTestId('safety.lower.dialog')).toBeVisible();
  await expect(page.getByTestId('safety.lower.cancel')).toBeFocused();
  await expect(page.getByTestId('safety.lower.confirm')).toBeDisabled();
  await page.getByTestId('safety.lower.typedName').fill('prod-eu');
  await page.getByTestId('safety.lower.confirm').click();
  await expect(page.getByTestId('safety.status.label')).toHaveText('Off');
  expect(errors).toEqual([]);
});

test('environment cues for production, staging and local in both themes', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  for (const [name, id, label] of [
    ['production', IDS.prodEu, 'PRODUCTION'],
    ['staging', IDS.stagingShop, 'Staging'],
    ['local', IDS.localSqlite, 'Local'],
  ] as const) {
    await openConnection(page, id);
    await expect(page.getByTestId('safety.environment.badge')).toHaveText(label);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark).*$/);
      await page.screenshot({ path: testInfo.outputPath(`safety-${name}-${theme}.png`) });
    }
  }
  expect(errors).toEqual([]);
});
