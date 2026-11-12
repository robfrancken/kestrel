import type { Settings } from '@suite/contracts';
import type { StorageLike } from '@suite/mock-core';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { EditorView } from '@codemirror/view';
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
import { useScratchpadsStore } from '../stores/scratchpads';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the whole app (every applet and feature, from discovery) on the mock core's `code` scenario: shop with its
// local, staging and production environments, the scratchpads users (shop · local), orders (shop · production) and
// scratch (global), and shop's shared top-customers.php.

export { byTestId, PROJECT_IDS, settle, type TestApp };

export async function mountCode(
  options: {
    storage?: StorageLike;
    settings?: Partial<Settings>;
    project?: string | null;
    /** Feature ids to leave out. */
    without?: string[];
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    applets: discoverApplets(),
    features: discoverFeatures().filter((entry) => !options.without?.includes(entry.feature.id)),
    catalogs: discoverFeatureLocales(),
    scenario: 'code',
    ...(options.settings ? { settings: options.settings } : {}),
    ...(options.storage ? { storage: options.storage } : {}),
  });
  const project = options.project === undefined ? PROJECT_IDS.shop : options.project;
  if (project !== null) app.shell.workspace.setActiveProject({ projectId: project, environmentKey: 'local' });
  // Every feature's overlays load lazily: let them finish before a test can end.
  await settle(200);
  return app;
}

/** Shows the code applet. */
export async function showCode(app: TestApp): Promise<void> {
  await app.shell.commands.execute('app.switchApplet', { appletId: 'code' });
  await settle();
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

/** Opens a Reka dropdown menu: they open on pointerdown, not click. */
export async function openMenu(testId: string): Promise<void> {
  const trigger = await waitFor(testId);
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  trigger.click();
  await settle(10);
}

/** The toasts the app showed, by kind and title. */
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

/** When the app sent each request for a core method (the typed client is a proxy, so the transport is watched). */
export function watchMethod(app: TestApp, method: string): number[] {
  const sent: number[] = [];
  watchRequests(app, method, () => sent.push(Date.now()));
  return sent;
}

/** The params of each request the app sent for a core method. */
export function watchParams(app: TestApp, method: string): unknown[] {
  const sent: unknown[] = [];
  watchRequests(app, method, (params) => sent.push(params));
  return sent;
}

function watchRequests(app: TestApp, method: string, seen: (params: unknown) => void): void {
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) seen(message.params);
    send(message);
  };
}

/** Opens a scratchpad from the sidebar by its name and waits for its toolbar. */
export async function openScratchpad(app: TestApp, name: string): Promise<void> {
  await showCode(app);
  await waitFor('code.sidebar');
  const store = useScratchpadsStore();
  await until(() => store.list.personal.some((pad) => pad.name === name));
  const id = store.list.personal.find((pad) => pad.name === name)?.id ?? '';
  await click(`code.sidebar.item.${id}`);
  await waitFor('code.toolbar');
}

/** The CodeMirror view inside the PHP editor, once it has loaded. */
export async function editorView(): Promise<EditorView> {
  let view: EditorView | null = null;
  await until(() => {
    const dom = document.querySelector<HTMLElement>('[data-testid="code.editor"] .cm-editor');
    view = dom ? EditorView.findFromDOM(dom) : null;
    return view !== null;
  });
  return view as unknown as EditorView;
}

/** The level the header's "Changes to data" select shows, or null before it renders. */
export function shownLevel(): string | null {
  const select = byTestId('code.level.group') as HTMLSelectElement | null;
  return select?.value || null;
}

/** Whether the level select offers a level (plain PHP offers only Write). */
export function levelOffered(level: string): boolean {
  const option = byTestId(`code.level.${level}`) as HTMLOptionElement | null;
  return option !== null && !option.disabled;
}

/** Picks a level in the header's "Changes to data" select. */
export async function chooseLevel(level: string): Promise<void> {
  const select = (await waitFor('code.level.group')) as HTMLSelectElement;
  select.value = level;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises();
}

/** Picks where the shown scratchpad runs: Change, one of the dialog's cards, then Choose. */
export async function chooseTarget(card: string): Promise<void> {
  await click('code.target.trigger');
  await click(card);
  await click('code.target.apply');
  await settle(20);
}

/** Opens Configure target… for the shown scratchpad's environment, from the place dialog. */
export async function configureTarget(): Promise<void> {
  await click('code.target.trigger');
  await click('code.target.configure');
  await settle(20);
}

/** The header's sentence saying where the shown scratchpad runs. */
export const targetText = (): string => byTestId('code.target')?.textContent ?? '';

/** A second window's client on the same mock core, for changes made elsewhere. */
export const otherWindow = (app: TestApp) => app.mock.createClient();

/** A Project whose folder isn't a Laravel app (plain PHP when run there), with local and production environments. */
export async function plainPhpProject(app: TestApp): Promise<string> {
  const other = otherWindow(app);
  const blog = await other.projects.create({ rootPath: '/Users/dev/Code/blog' });
  await other.projects.update({
    projectId: blog.id,
    patch: {
      environments: [
        { key: 'local', name: 'Local', tag: 'local' },
        { key: 'production', name: 'Production', tag: 'production' },
      ],
    },
  });
  return blog.id;
}
