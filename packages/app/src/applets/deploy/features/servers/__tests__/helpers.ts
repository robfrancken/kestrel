import { PROJECT_IDS, SAVED_SERVER_IDS } from '@suite/mock-core/testing';
import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  settle,
  waitFor as waitForElement,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverApplets, discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the whole app on the mock core's `deploy` scenario with shop's staging active: shop-staging (passwordless
// sudo, a site, a pool, a worker, the scheduler, ufw with three rules, a hand-edited nginx file, an out-of-date worker
// file and two jobs) and shop-prod (sudo asks for a password), plus the fleet's web-1 and web-2.

export { byTestId, PROJECT_IDS, SAVED_SERVER_IDS, settle, type TestApp };

export async function mountServers(): Promise<TestApp> {
  const app = await mountTestApp({
    applets: discoverApplets(),
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario: 'deploy',
  });
  app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
  await settle(200);
  return app;
}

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

/** Opens a Server's page the way a link or the sidebar does, and waits for it. */
export async function openServer(app: TestApp, serverId: string, jobId?: string): Promise<void> {
  await app.shell.commands.execute('deploy.openServer', {
    payload: jobId === undefined ? { serverId } : { serverId, jobId },
  });
  await waitFor('deploy.server');
}

export async function click(testId: string): Promise<void> {
  (await waitFor(testId)).click();
  await flushPromises();
}

/** Shows a sub-tab: Reka's tab triggers activate on mousedown, not click. */
export async function showTab(tab: string): Promise<void> {
  const trigger = await waitFor(`deploy.server.tabs.${tab}`);
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await flushPromises();
}

/** The text of an element, trimmed; '' when it isn't there. */
export const textOf = (testId: string): string => byTestId(testId)?.textContent?.trim() ?? '';

/** The params of each request the app sent for a core method (the typed client is a proxy, so the transport is watched). */
export function watchParams(app: TestApp, method: string): unknown[] {
  const sent: unknown[] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) sent.push(message.params);
    send(message);
  };
  return sent;
}
