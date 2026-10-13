import type { Settings } from '@suite/contracts';
import type { StorageLike } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import connections from '../../../applets/database/features/connections/feature';
import connectionsCatalog from '../../../applets/database/features/connections/locales/en.json';
import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '../../../shell/__tests__/harness';
import settingsFeature from '../../settings/feature';
import settingsCatalog from '../../settings/locales/en.json';
import feature from '../feature';
import catalog from '../locales/en.json';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the app with the projects feature (and the connections and settings features) on the mock core's `projects`
// scenario, with labs.projects on unless a test says otherwise.

export { byTestId, settle, waitFor, type TestApp };
export { CONNECTION_IDS, PROJECT_IDS, SAVED_SERVER_IDS } from '@suite/mock-core/testing';

export async function mountProjects(
  options: { storage?: StorageLike; settings?: Partial<Settings>; scenario?: 'projects' | 'default' } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    features: [feature, settingsFeature, { applet: 'database', feature: connections }],
    catalogs: [catalog, settingsCatalog, connectionsCatalog],
    scenario: options.scenario ?? 'projects',
    settings: { 'labs.projects': true, ...options.settings },
    ...(options.storage ? { storage: options.storage } : {}),
  });
  await settle();
  return app;
}

/** Records the core methods the app calls (the typed client is a proxy, so calls are observed on the transport). */
export function watchMethods(app: TestApp): string[] {
  const methods: string[] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req') methods.push(message.method);
    send(message);
  };
  return methods;
}

export async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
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

/** Opens a Reka dropdown menu: they open on pointerdown, not click. */
export async function openMenu(testId: string): Promise<void> {
  const trigger = await waitFor(testId);
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
  await settle(10);
}
