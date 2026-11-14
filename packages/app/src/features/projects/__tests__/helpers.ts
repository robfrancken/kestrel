import type { Settings } from '@suite/contracts';
import type { StorageLike } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  byTestId,
  hold,
  mountTestApp,
  settle,
  waitFor as waitForElement,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { PROJECTS_PAGE, shownProjectId } from '../composables/page';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the app with every feature (features never import each other, so they come from discovery) on the mock
// core's `projects` scenario, with labs.projects on unless a test says otherwise.

export { byTestId, hold, settle, type TestApp };
export { CONNECTION_IDS, PROJECT_IDS, SAVED_SERVER_IDS } from '@suite/mock-core/testing';

export async function mountProjects(
  options: { storage?: StorageLike; settings?: Partial<Settings>; scenario?: 'projects' | 'default' } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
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

// The first dialog a file opens compiles on demand, and the core calls behind it queue up: in a busy full run that
// passes the harness's 2 s, so these waits allow 10 s.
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

/** Opens a Reka dropdown menu: they open on pointerdown, not click. */
export async function openMenu(testId: string): Promise<void> {
  const trigger = await waitFor(testId);
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  trigger.click();
  await settle(10);
}

/** The Projects page on screen: the Project it shows, or 'all' on its list; null when it isn't on screen. */
export function projectsPage(app: TestApp | null): string | null {
  const page = app?.shell.workspace.page;
  if (page?.id !== PROJECTS_PAGE) return null;
  return shownProjectId(page.params) ?? 'all';
}
