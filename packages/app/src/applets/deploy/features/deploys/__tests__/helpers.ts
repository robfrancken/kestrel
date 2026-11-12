import type { Settings } from '@suite/contracts';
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
import type { FeatureDefinition } from '#app/shell/types';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the whole app (every applet and feature, from discovery) on the mock core's `deploy` scenario: shop with a
// recipe, staging linked to shop-staging (three releases, two runs of this machine's, its recipe allowed), production
// linked to shop-prod (two releases, a teammate's abandoned lock, its recipe not allowed yet, deploys blocked by the
// team floor) and local with no recipe entry. `without` leaves features out by id, and `extra` adds stand-ins for them.

export { byTestId, PROJECT_IDS, SAVED_SERVER_IDS, settle, type TestApp };

export async function mountDeploy(
  options: {
    settings?: Partial<Settings>;
    project?: string | null;
    environment?: string;
    without?: string[];
    extra?: FeatureDefinition[];
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    applets: discoverApplets(),
    features: [
      ...discoverFeatures().filter((entry) => !options.without?.includes(entry.feature.id)),
      ...(options.extra ?? []),
    ],
    catalogs: discoverFeatureLocales(),
    scenario: 'deploy',
    ...(options.settings ? { settings: options.settings } : {}),
  });
  const project = options.project === undefined ? PROJECT_IDS.shop : options.project;
  if (project !== null)
    app.shell.workspace.setActiveProject({
      projectId: project,
      environmentKey: options.environment ?? 'staging',
    });
  await settle(200);
  return app;
}

/** Shows the deploy applet and waits for its view. */
export async function showDeploy(app: TestApp, testId = 'deploy.sidebar'): Promise<void> {
  await app.shell.commands.execute('app.switchApplet', { appletId: 'deploy' });
  await waitFor(testId);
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

export async function click(testId: string): Promise<void> {
  (await waitFor(testId)).click();
  await flushPromises();
}

/** The text of an element, trimmed; '' when it isn't there. */
export const textOf = (testId: string): string => byTestId(testId)?.textContent?.trim() ?? '';

/** Shows a sub-tab: Reka's tab triggers activate on mousedown, not click. */
export async function showTab(
  tab: 'activity' | 'releases' | 'recipe' | 'checks' | 'environment' | 'smoke' | 'logs' | 'ci',
): Promise<void> {
  // UI design pass (board OrbEnv): Activity is the environment's own page; the rest are on its details page, opened by
  // "Releases, recipe, logs and checks", and the environment's row in the list comes back.
  if (tab === 'activity') {
    const shown = document.querySelector<HTMLElement>(
      '[data-testid^="deploy.sidebar.target."][aria-current="true"]',
    );
    if (!byTestId('deploy.activity') && shown) {
      shown.click();
      await flushPromises();
    }
    return;
  }
  if (!byTestId(`deploy.tabs.${tab}`) && byTestId('deploy.target.details'))
    await click('deploy.target.details');
  const trigger = await waitFor(`deploy.tabs.${tab}`);
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await flushPromises();
}

/** Types into an input or textarea as the user does. */
export async function type(testId: string, value: string): Promise<void> {
  const input = (await waitFor(testId)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises();
}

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

/** Holds the app's requests for a core method until `release`, so a test sees the window while it waits. */
export function hold(app: TestApp, method: string): { release: () => void } {
  const transport = app.transport();
  const send = transport.send.bind(transport);
  const held: Parameters<typeof send>[0][] = [];
  let holding = true;
  transport.send = (message) => {
    if (holding && message.t === 'req' && message.method === method) held.push(message);
    else send(message);
  };
  return {
    release: () => {
      holding = false;
      for (const message of held.splice(0)) send(message);
    },
  };
}

/** The results the core sent back to the app for a core method, in order (failures are left out). */
export function watchResults(app: TestApp, method: string): unknown[] {
  const asked = new Set<number>();
  const results: unknown[] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) asked.add(message.id);
    send(message);
  };
  transport.onMessage((message) => {
    const reply = message as { t?: unknown; id?: unknown; ok?: unknown; result?: unknown };
    if (reply.t === 'res' && reply.ok === true && asked.has(reply.id as number)) results.push(reply.result);
  });
  return results;
}

/** The toasts the app showed, by kind, title and description. */
export function watchToasts(app: TestApp): { kind: string; title: string; description?: string }[] {
  const shown: { kind: string; title: string; description?: string }[] = [];
  const show = app.shell.toasts.show.bind(app.shell.toasts);
  vi.spyOn(app.shell.toasts, 'show').mockImplementation((options) => {
    shown.push({
      kind: options.kind,
      title: options.title,
      ...(options.description === undefined ? {} : { description: options.description }),
    });
    show(options);
  });
  return shown;
}

/** A second window's client on the same mock core. */
export const otherWindow = (app: TestApp) => app.mock.createClient();
