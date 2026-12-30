import { afterEach, describe, expect, it, vi } from 'vitest';

import { memoryStorage } from '#app/shell/__tests__/harness';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  click,
  mountCode,
  openMenu,
  otherWindow,
  settle,
  showCode,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Run-code C4 task 3 (run-code design §6 "Sidebar"): This project, Shared and Global scratchpads with Open, Rename…,
// Delete… and Save to the Project folder as a file, the workbench's own tabs, and the view when nothing is open.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const idOf = (name: string): string =>
  useScratchpadsStore().list.personal.find((pad) => pad.name === name)?.id ?? '';
const itemNames = (section: string): string[] =>
  [...(byTestId(`code.sidebar.section.${section}`)?.querySelectorAll('[data-testid$=".name"]') ?? [])].map(
    (el) => el.textContent?.trim() ?? '',
  );

async function ready(options: Parameters<typeof mountCode>[0] = {}): Promise<TestApp> {
  const mounted = await mountCode(options);
  await showCode(mounted);
  await waitFor('code.sidebar');
  await until(() => useScratchpadsStore().list.personal.length > 0);
  await settle();
  return mounted;
}

describe('the scratchpads sidebar', () => {
  it("lists only the Project's own scratchpads and its shared ones, never those in no Project (UI-19)", async () => {
    app = await ready();
    expect(itemNames('project')).toEqual(['users', 'orders']);
    expect(itemNames('shared')).toEqual(['top-customers.php']);
    expect(byTestId('code.sidebar.section.global')).toBeNull();
    // UI clarity audit item 59: a shared scratchpad is editable, so its badge says shared, not read-only.
    const badge = byTestId('code.sidebar.shared.top-customers.php.readOnly');
    expect(badge?.textContent?.trim()).toBe('shared');
    expect(badge?.getAttribute('title')).toContain('until you choose Save shared file');
  });

  it('shows only Global without a Project', async () => {
    app = await ready({ project: null });
    expect(byTestId('code.sidebar.section.project')).toBeNull();
    expect(byTestId('code.sidebar.section.shared')).toBeNull();
    expect(itemNames('global')).toEqual(['scratch']);
  });

  it('shows only Global with labs.projects off', async () => {
    app = await ready({ settings: { 'labs.projects': false } });
    expect(byTestId('code.sidebar.section.project')).toBeNull();
    expect(itemNames('global')).toEqual(['scratch']);
  });

  it('renames through a prompt and refreshes', async () => {
    app = await ready();
    const id = idOf('users');
    vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValueOnce('people');
    await openMenu(`code.sidebar.item.${id}.menu`);
    await click(`code.sidebar.item.${id}.rename`);
    await until(() => itemNames('project').includes('people'));
    expect((await otherWindow(app).code.scratchpads.get({ id })).name).toBe('people');
  });

  it('deletes after a destructive confirmation, and keeps it when declined', async () => {
    app = await ready();
    const id = idOf('orders');
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    await openMenu(`code.sidebar.item.${id}.menu`);
    await click(`code.sidebar.item.${id}.delete`);
    await settle(20);
    expect(itemNames('project')).toContain('orders');
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ destructive: true });
    expect(confirm.mock.calls[0]?.[0].title).toContain('orders');
    confirm.mockResolvedValueOnce(true);
    await openMenu(`code.sidebar.item.${id}.menu`);
    await click(`code.sidebar.item.${id}.delete`);
    await until(() => !itemNames('project').includes('orders'));
  });

  it('offers Save to the Project folder as a file for Project scratchpads only', async () => {
    app = await ready();
    await openMenu(`code.sidebar.item.${idOf('users')}.menu`);
    expect(await waitFor(`code.sidebar.item.${idOf('users')}.saveToRepository`)).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle(20);
    // scratch is in no Project, so it shows under No project (UI-19).
    app.shell.workspace.setActiveProject(null);
    await until(() => byTestId(`code.sidebar.item.${idOf('scratch')}`) !== null);
    await openMenu(`code.sidebar.item.${idOf('scratch')}.menu`);
    await waitFor(`code.sidebar.item.${idOf('scratch')}.rename`);
    expect(byTestId(`code.sidebar.item.${idOf('scratch')}.saveToRepository`)).toBeNull();
  });

  it('opens a scratchpad in a tab, and focuses that tab when opened again', async () => {
    app = await ready();
    const tabs = useWorkbenchTabsStore();
    await click(`code.sidebar.item.${idOf('users')}`);
    await click(`code.sidebar.item.${idOf('orders')}`);
    await click(`code.sidebar.item.${idOf('users')}`);
    expect(tabs.tabs.map((tab) => tab.title)).toEqual(['users', 'orders']);
    expect(tabs.active?.title).toBe('users');
    expect(byTestId(`code.tab.${tabs.active?.id ?? ''}`)?.getAttribute('aria-selected')).toBe('true');
  });

  it('opens a shared scratchpad marked read-only', async () => {
    app = await ready();
    await click('code.sidebar.shared.top-customers.php');
    const tab = useWorkbenchTabsStore().active;
    expect(tab?.ref).toMatchObject({ source: 'shared', fileName: 'top-customers.php' });
    expect(await waitFor('code.scratchpad.readOnly')).not.toBeNull();
  });
});

describe('the workbench with nothing open', () => {
  it('offers New scratchpad and the recent scratchpads', async () => {
    app = await ready();
    expect((await waitFor('code.welcome')).textContent).toContain(
      'The scratchpad you open shows here, with what its code returns.',
    );
    expect(byTestId('shared.emptyState.action')?.textContent?.trim()).toBe('New scratchpad');
    expect(
      [...document.querySelectorAll('[data-testid^="code.welcome.recent."]')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['users', 'orders']);
    await click('shared.emptyState.action');
    await until(() => useWorkbenchTabsStore().active?.title === 'Scratchpad 1');
    expect(byTestId('code.welcome')).toBeNull();
    await click(`code.tab.${useWorkbenchTabsStore().active?.id ?? ''}.close`);
    await waitFor('code.welcome');
    await click(`code.welcome.recent.${idOf('orders')}`);
    await until(() => useWorkbenchTabsStore().active?.title === 'orders');
  });

  // UI bug hunt, design question 10: with a Project chosen, the text says where a scratchpad runs, not "plain PHP".
  it('says a scratchpad runs in the Project environment once a Project is chosen, and as plain PHP without one', async () => {
    app = await ready();
    const text = (await waitFor('code.welcome')).textContent ?? '';
    expect(text).toContain('It runs in the Project environment chosen in the sidebar');
    expect(text).not.toContain('plain PHP');
    app.unmount();

    app = await ready({ project: null });
    expect((await waitFor('code.welcome')).textContent).toContain('It runs as plain PHP until you choose');
  });

  // The hunt of 2026-11-20, C4: Runs in offers plain PHP, the Project's environments and a folder (a site card comes
  // only from a branch site's Tinker here), so the text promises no site.
  it('promises only what Runs in offers, never a site', async () => {
    app = await ready();
    expect((await waitFor('code.welcome')).textContent).not.toContain('site');
    app.unmount();

    app = await ready({ project: null });
    expect((await waitFor('code.welcome')).textContent).not.toContain('site');
    const store = useScratchpadsStore();
    for (const pad of [...store.listed]) await store.remove(pad.id);
    await settle();
    const empty = (await waitFor('code.welcome')).textContent ?? '';
    expect(empty).toContain('No scratchpads yet');
    expect(empty).not.toContain('site');
  });

  // UI bug hunt 2, findings 10 and 11: the empty state says a scratchpad is PHP, and a Project with only shared
  // scratchpads offers them rather than say there are none.
  it('offers the shared scratchpads when you have none of your own, and says PHP only when there are none', async () => {
    app = await ready();
    const store = useScratchpadsStore();
    for (const pad of [...store.listed]) await store.remove(pad.id);
    await settle();
    const welcome = await waitFor('code.welcome');
    expect(welcome.textContent).not.toContain('No scratchpads yet');
    expect(byTestId('code.welcome.shared')?.textContent).toContain('Shared in the Project folder');
    await click('code.welcome.shared.top-customers.php');
    await until(() => useWorkbenchTabsStore().active?.title === 'top-customers.php');
    app.unmount();

    app = await ready({ project: null });
    const none = useScratchpadsStore();
    for (const pad of [...none.listed]) await none.remove(pad.id);
    await settle();
    const empty = (await waitFor('code.welcome')).textContent ?? '';
    expect(empty).toContain('No scratchpads yet');
    // The applet's first screen (board PatEmpty): its icon over the heading, and no sentence. The title bar names the
    // applet, so the empty state doesn't (calm-UI pass 10).
    expect(byTestId('code.welcome')?.querySelector('[data-slot="empty-state-icon"]')).not.toBeNull();
    expect(byTestId('code.welcome')?.querySelector('[data-slot="empty-state-description"]')).toBeNull();
    expect(empty).not.toContain('SQL');
  });

  it('keeps its open tabs across a reload', async () => {
    const storage = memoryStorage();
    app = await ready({ storage });
    await click(`code.sidebar.item.${idOf('users')}`);
    await click('code.sidebar.shared.top-customers.php');
    await settle(650);
    app.unmount();
    app = await mountCode({ storage });
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('code');
    expect(useWorkbenchTabsStore().tabs.map((tab) => tab.title)).toEqual(['users', 'top-customers.php']);
    expect(useWorkbenchTabsStore().active?.title).toBe('top-customers.php');
  });

  // The hunt of 2026-11-18, findings 6, 7 and 14: a long name truncates in the list, its tab and its header, and each
  // holds the whole name in its title.
  it('shows a long name whole on hover in the list, its tab and its header', async () => {
    app = await ready();
    const id = idOf('users');
    const long = 'Backfill missing invoice numbers for legacy EU customers before the 2026 audit';
    vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValueOnce(long);
    await openMenu(`code.sidebar.item.${id}.menu`);
    await click(`code.sidebar.item.${id}.rename`);
    await until(() => itemNames('project').includes(long));
    await click(`code.sidebar.item.${id}`);
    const tab = useWorkbenchTabsStore().active;
    await until(() => byTestId('code.header.name')?.textContent === long);
    expect(byTestId(`code.sidebar.item.${id}.name`)?.getAttribute('title')).toBe(long);
    expect(byTestId(`code.tab.${tab?.id ?? ''}.title`)?.getAttribute('title')).toBe(long);
    expect(byTestId('code.header.name')?.getAttribute('title')).toBe(long);
  });

  // Finding 8: the editor/result split keeps the size the user gave it with its tab, across a reload.
  it('keeps a moved split with its tab across a reload, and writes nothing until it moves', async () => {
    const storage = memoryStorage();
    app = await ready({ storage });
    await click(`code.sidebar.item.${idOf('users')}`);
    await click(`code.sidebar.item.${idOf('orders')}`);
    await settle();
    const tabs = useWorkbenchTabsStore();
    expect(tabs.tabs.map((tab) => tab.split)).toEqual([undefined, undefined]);
    const orders = tabs.active?.id ?? '';
    tabs.update(orders, { split: 30 });
    await settle(650);
    app.unmount();
    app = await mountCode({ storage });
    await settle();
    expect(useWorkbenchTabsStore().tabs.map((tab) => [tab.title, tab.split])).toEqual([
      ['users', undefined],
      ['orders', 30],
    ]);
  });

  it('leaves the window’s saved state alone when the scratchpads load and nothing changed', async () => {
    app = await mountCode();
    await until(() => useScratchpadsStore().list.personal.length > 0);
    await settle();
    expect(app.shell.workspace.applets['code']).toBeUndefined();
  });
});
