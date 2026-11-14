import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  openMenu,
  settle,
  waitFor as waitForElement,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverApplets, discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the whole app (every applet and feature, from discovery) on one of the mock core's monitor scenarios and
// shows the monitor applet. `monitor`: web-1 (a reboot and 4 security updates waiting), staging-1 (shop-queue down)
// and db-1 (healthy) watched; `monitor-empty`: the same saved, none watched; `monitor-sign-in`: web-1 needs signing
// in. No Project is open, so every watched server shows.

export { byTestId, openMenu, settle, type TestApp };

/** The monitor scenarios' saved Servers (mock-core's applets/monitor/fixtures.ts). */
export const SERVERS = {
  web1: '0191f0a0-0000-7000-8000-00000000c301',
  db1: '0191f0a0-0000-7000-8000-00000000c302',
  staging1: '0191f0a0-0000-7000-8000-00000000c303',
  web1Root: '0191f0a0-0000-7000-8000-00000000c304',
} as const;

export async function mountMonitor(
  scenario: 'monitor' | 'monitor-empty' | 'monitor-sign-in' = 'monitor',
): Promise<TestApp> {
  const app = await mountTestApp({
    applets: discoverApplets(),
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario,
  });
  // Every feature's overlays load lazily: let them finish before a test can end.
  await settle(200);
  await app.shell.commands.execute('app.switchApplet', { appletId: 'monitor' });
  await settle();
  return app;
}

/** Opens a watched server's page at a tab and waits for it. */
export async function openServer(app: TestApp, serverId: string, tab = 'health'): Promise<void> {
  await app.shell.commands.execute('monitor.openServer', { payload: { serverId, tab } });
  await waitFor('monitor.server.header');
  await waitFor(`monitor.${tab}`);
}

// Lazy components and the core's calls behind them can take a while in a busy full run.
const WAIT_MS = 10_000;
export const waitFor = (id: string, timeoutMs = WAIT_MS): Promise<HTMLElement> =>
  waitForElement(id, timeoutMs);

export async function until(check: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

export async function click(testId: string): Promise<void> {
  (await waitFor(testId)).click();
  await flushPromises();
}

export const textOf = (testId: string): string =>
  byTestId(testId)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
