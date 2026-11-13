import type { Settings } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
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
import type { SiteTab } from '../stores/ui';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the whole app (every applet and feature, from discovery) on the mock core's `sites` scenario: shop (running,
// linked to shop · Local) with its branch site feature-x, blog (stopped, no Project) and api (crash-looping), and a PHP
// list with Lerd's wrapper.

export { byTestId, PROJECT_IDS, settle, type TestApp };

/** The scenario's sites (the mock's SITE_IDS). */
export const SITE_IDS = {
  shop: '0191f0a0-0000-7000-8000-00000000e001',
  blog: '0191f0a0-0000-7000-8000-00000000e002',
  api: '0191f0a0-0000-7000-8000-00000000e003',
  featureX: '0191f0a0-0000-7000-8000-00000000e004',
};

export async function mountSites(
  options: {
    settings?: Partial<Settings>;
    project?: string | null;
    scenario?: 'sites' | 'sites-nodocker' | 'sites-nophp' | 'projects';
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    applets: discoverApplets(),
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario: options.scenario ?? 'sites',
    ...(options.settings ? { settings: options.settings } : {}),
  });
  const project = options.project === undefined ? PROJECT_IDS.shop : options.project;
  if (project !== null) app.shell.workspace.setActiveProject({ projectId: project, environmentKey: 'local' });
  await settle(200);
  return app;
}

/** Shows the sites applet and waits for its sidebar. */
export async function showSites(app: TestApp): Promise<void> {
  await app.shell.commands.execute('app.switchApplet', { appletId: 'sites' });
  await waitFor('sites.sidebar');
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

/** Whether a button with a disabled reason (CommonButton's disabledReason) is off: aria-disabled, still focusable. */
export const inert = (testId: string): boolean => byTestId(testId)?.getAttribute('aria-disabled') === 'true';

/** The reason such a button gives (its aria-describedby text), or null while it is on. */
export const reasonOf = (testId: string): string | null => {
  const id = inert(testId) ? byTestId(testId)?.getAttribute('aria-describedby') : null;
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
};

/** The text of an element, trimmed; '' when it isn't there. */
export const textOf = (testId: string): string => byTestId(testId)?.textContent?.trim() ?? '';

/** The site ids a sidebar section lists, in order. */
export function sidebarIds(section: 'project' | 'other'): string[] {
  const root = byTestId(`sites.sidebar.section.${section}`);
  return [...(root?.querySelectorAll<HTMLElement>('[data-testid^="sites.sidebar.site."]') ?? [])].map(
    (el) => el.dataset['testid']?.slice('sites.sidebar.site.'.length) ?? '',
  );
}

/**
 * Shows a tab (UI-6): the Overview is the site page, back from the details by "← name"; the other tabs sit under the
 * footer's "Logs, requests and details". Reka's tab triggers activate on mousedown, not click.
 */
export async function showTab(tab: SiteTab): Promise<void> {
  if (tab === 'overview') {
    if (byTestId('sites.overview') === null) await click('sites.tabs.overview');
    await waitFor('sites.overview');
    return;
  }
  if (byTestId(`sites.tabs.${tab}`) === null) await click('sites.overview.details');
  const trigger = await waitFor(`sites.tabs.${tab}`);
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await flushPromises();
}

/** Opens a ··· menu (the header's is `sites.header.more`): Reka's menu triggers open on pointerdown. */
export async function openMenu(testId = 'sites.header.more'): Promise<void> {
  const trigger = await waitFor(testId);
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  trigger.click();
  await flushPromises();
}

/** Picks one of the sidebar's ··· menu items: Runtimes, Native services or System integration (UI-12 item 5). */
export async function sidebarMenuItem(testId: string): Promise<void> {
  await openMenu('sites.sidebar.more');
  await click(testId);
}

/** Picks one of the shown site's ··· menu items (Restart, Share…, Run a branch…, …). */
export async function menuItem(testId: string): Promise<void> {
  await openMenu();
  await click(testId);
}

/** Opens the Run branch plan's "What it will do" fold: the steps, .env changes and SQL. */
export async function showPlan(): Promise<void> {
  const toggle = await waitFor('sites.branch.plan.more.toggle');
  if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
  await flushPromises();
}

/** Types into an input as the user does. */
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

/** A second window's client on the same mock core, for changes made elsewhere. */
export const otherWindow = (app: TestApp) => app.mock.createClient();
