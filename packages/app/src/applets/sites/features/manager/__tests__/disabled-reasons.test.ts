import { afterEach, describe, expect, it, vi } from 'vitest';

import { useNativeStore } from '../stores/native';
import { useSiteSnapshotsStore } from '../stores/snapshots';
import { useSystemStore } from '../stores/system';
import { useManagerUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountSites,
  openMenu,
  settle,
  showSites,
  showTab,
  sidebarMenuItem,
  SITE_IDS,
  inert,
  reasonOf,
  textOf,
  type,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// UI clarity, pass 2 (2026-11-03): the user can tell what a control does, and why it is off, before pressing it. An
// icon-only button's tooltip names the action and its object; a disabled button's tooltip gives the first reason it is
// off, and changes as that reason goes away. The tooltip is the button's `title`, or, for a button with a
// disabledReason (CommonButton), its own tooltip and aria-describedby text, which keyboards and screen readers reach.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

describe('the sidebar header', () => {
  // UI-12 item 5: one worded main action, Add a site, and the rest in a ··· menu that says what each opens.
  it('has one worded Add a site and a ··· menu with words', async () => {
    app = await mountSites();
    // The file's first mount loads every applet: on a busy machine it takes longer than showSites waits.
    await app.shell.commands.execute('app.switchApplet', { appletId: 'sites' });
    await waitFor('sites.sidebar', 60_000);
    expect(textOf('sites.sidebar.add')).toBe('Add a site');
    expect(byTestId('sites.sidebar.more')?.getAttribute('aria-label')).toBe('More for sites');
    expect(byTestId('sites.runtimes.open')).toBeNull();
    await openMenu('sites.sidebar.more');
    expect(textOf('sites.runtimes.open')).toBe('Runtimes');
    expect(textOf('sites.native.open')).toBe('Native services');
    expect(textOf('sites.system.open')).toBe('System integration');
  });
});

describe('disabled buttons say why', () => {
  it('System integration: Preview says a change is in progress, and stops saying so after it', async () => {
    app = await mountSites();
    await showSites(app);
    await sidebarMenuItem('sites.system.open');
    await waitFor('sites.system.testNames.preview');
    expect(reasonOf('sites.system.testNames.preview')).toBeNull();
    const store = useSystemStore();
    store.busy = true;
    await settle(10);
    expect(inert('sites.system.testNames.preview')).toBe(true);
    expect(reasonOf('sites.system.testNames.preview')).toBe('Wait for the change in progress to finish.');
    store.busy = false;
    await settle(10);
    expect(reasonOf('sites.system.testNames.preview')).toBeNull();
  });

  it('a native service: Stop says its change is in progress', async () => {
    app = await mountSites();
    await showSites(app);
    await sidebarMenuItem('sites.native.open');
    await waitFor('sites.native.postgres-18.stop');
    const store = useNativeStore();
    store.busy = new Set(['postgres-18']);
    await settle(10);
    expect(reasonOf('sites.native.postgres-18.stop')).toBe(
      'Wait for this service’s change in progress to finish.',
    );
    expect(reasonOf('sites.native.postgres-18.remove')).toBe(reasonOf('sites.native.postgres-18.stop'));
    store.busy = new Set();
    await settle(10);
    expect(reasonOf('sites.native.postgres-18.stop')).toBeNull();
  });

  it('Remove and delete data asks for the id first, then says nothing once it is typed', async () => {
    app = await mountSites();
    await showSites(app);
    await sidebarMenuItem('sites.native.open');
    await click('sites.native.postgres-18.remove');
    await waitFor('sites.native.remove.dialog');
    expect(reasonOf('sites.native.remove.confirm')).toBeNull();
    await click('sites.native.remove.data');
    await waitFor('sites.native.remove.typed');
    expect(reasonOf('sites.native.remove.confirm')).toBe('Type postgres-18 above first.');
    await type('sites.native.remove.typed', 'postgres-18');
    expect(reasonOf('sites.native.remove.confirm')).toBeNull();
  });

  // The `sites` scenario's api has no vendor/ (2026-11-18): a process that runs the Composer packages (artisan,
  // vendor/bin) can't start until Composer's install has run. Its Start or Restart says so, under the notice's Install
  // Composer packages; once that has run, it starts.
  it('a process that needs the Composer packages: Start says to install them first, until they are', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.api}`);
    await showTab('overview');
    await waitFor('sites.health.vendor.action');
    await until(() => inert('sites.process.queue.start'));
    expect(reasonOf('sites.process.queue.start')).toBe('No Composer packages yet: install them first.');
    expect(inert('sites.process.schedule.start')).toBe(true);
    await click('sites.health.vendor.action');
    await showTab('overview');
    await until(() => byTestId('sites.health.vendor.action') === null, 30_000);
    await until(() => byTestId('sites.process.queue.start') !== null && !inert('sites.process.queue.start'));
    expect(reasonOf('sites.process.queue.start')).toBeNull();
  });

  it('Add site says to choose a folder first', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    useManagerUiStore().openAdd();
    await waitFor('sites.add.submit');
    expect(inert('sites.add.submit')).toBe(true);
    expect(reasonOf('sites.add.submit')).toBe('Choose the folder the site lives in.');
    expect(reasonOf('sites.add.submitAndStart')).toBe(reasonOf('sites.add.submit'));
  });

  // disabledReason rollout: a button that's off still takes focus, ignores presses and announces its reason.
  it('keeps Preview focusable while a change runs, ignores presses and announces why', async () => {
    app = await mountSites();
    await showSites(app);
    await sidebarMenuItem('sites.system.open');
    await waitFor('sites.system.testNames.preview');
    const store = useSystemStore();
    const look = vi.spyOn(store, 'look').mockResolvedValue();
    store.busy = true;
    await settle(10);
    const button = byTestId('sites.system.testNames.preview')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute('disabled')).toBe(false);
    button.click();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle(10);
    expect(look).not.toHaveBeenCalled();
    expect(reasonOf('sites.system.testNames.preview')).toBe('Wait for the change in progress to finish.');
    store.busy = false;
    await settle(10);
    await click('sites.system.testNames.preview');
    expect(look).toHaveBeenCalledOnce();
  });

  it('a snapshot’s Restore says to stop the site first, then that a change is in progress', async () => {
    app = await mountSites();
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.featureX}`);
    await showTab('snapshots');
    const restore = await until(() => document.querySelector('[data-testid$=".restore"]') !== null).then(() =>
      document.querySelector<HTMLButtonElement>('[data-testid$=".restore"]')!,
    );
    const testId = restore.dataset['testid']!;
    expect(reasonOf(testId)).toBe(
      'Stop the site to restore a snapshot: a restore replaces the database it uses.',
    );
    // A keyboard reaches it, and pressing it does nothing.
    restore.focus();
    expect(document.activeElement).toBe(restore);
    await click(testId);
    expect(byTestId('sites.snapshots.dialog')).toBeNull();
    await click('sites.header.stop');
    await until(() => !(reasonOf(testId) ?? '').startsWith('Stop the site'));
    expect(reasonOf(testId)).toBeNull();
    expect(inert(testId)).toBe(false);
    const store = useSiteSnapshotsStore();
    store.busy = true;
    await settle(10);
    expect(inert(testId)).toBe(true);
    expect(reasonOf(testId)).toBe('Wait for the change in progress to finish.');
  });
});
