import { afterEach, describe, expect, it, vi } from 'vitest';

import { useNativeStore } from '../stores/native';
import { useSiteSnapshotsStore } from '../stores/snapshots';
import { useSystemStore } from '../stores/system';
import { useManagerUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountSites,
  settle,
  showSites,
  showTab,
  SITE_IDS,
  inert,
  reasonOf,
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

const titleOf = (testId: string): string | null => byTestId(testId)?.getAttribute('title') ?? null;
const disabled = (testId: string): boolean =>
  (byTestId(testId) as HTMLButtonElement | null)?.disabled ?? false;

describe('icon-only buttons', () => {
  it('the sidebar’s buttons name what they open', async () => {
    app = await mountSites();
    // The file's first mount loads every applet: on a busy machine it takes longer than showSites waits.
    await app.shell.commands.execute('app.switchApplet', { appletId: 'sites' });
    await waitFor('sites.sidebar', 60_000);
    expect(titleOf('sites.runtimes.open')).toContain('Open Runtimes');
    expect(titleOf('sites.native.open')).toContain('Open Native services');
    expect(titleOf('sites.system.open')).toContain('Open System integration');
    expect(byTestId('sites.runtimes.open')?.getAttribute('aria-label')).toBe(titleOf('sites.runtimes.open'));
  });
});

describe('disabled buttons say why', () => {
  it('System integration: Preview says a change is in progress, and stops saying so after it', async () => {
    app = await mountSites();
    await showSites(app);
    await click('sites.system.open');
    await waitFor('sites.system.testNames.preview');
    expect(titleOf('sites.system.testNames.preview')).toBeNull();
    const store = useSystemStore();
    store.busy = true;
    await settle(10);
    expect(disabled('sites.system.testNames.preview')).toBe(true);
    expect(titleOf('sites.system.testNames.preview')).toBe('Wait for the change in progress to finish.');
    store.busy = false;
    await settle(10);
    expect(titleOf('sites.system.testNames.preview')).toBeNull();
  });

  it('a native service: Stop says its change is in progress', async () => {
    app = await mountSites();
    await showSites(app);
    await click('sites.native.open');
    await waitFor('sites.native.postgres-18.stop');
    const store = useNativeStore();
    store.busy = new Set(['postgres-18']);
    await settle(10);
    expect(titleOf('sites.native.postgres-18.stop')).toBe(
      'Wait for this service’s change in progress to finish.',
    );
    expect(titleOf('sites.native.postgres-18.remove')).toBe(titleOf('sites.native.postgres-18.stop'));
    store.busy = new Set();
    await settle(10);
    expect(titleOf('sites.native.postgres-18.stop')).toBeNull();
  });

  it('Remove and delete data asks for the id first, then says nothing once it is typed', async () => {
    app = await mountSites();
    await showSites(app);
    await click('sites.native.open');
    await click('sites.native.postgres-18.remove');
    await waitFor('sites.native.remove.dialog');
    expect(titleOf('sites.native.remove.confirm')).toBeNull();
    await click('sites.native.remove.data');
    await waitFor('sites.native.remove.typed');
    expect(titleOf('sites.native.remove.confirm')).toBe('Type postgres-18 above first.');
    await type('sites.native.remove.typed', 'postgres-18');
    expect(titleOf('sites.native.remove.confirm')).toBeNull();
  });

  it('Add site says to choose a folder first', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    useManagerUiStore().openAdd();
    await waitFor('sites.add.submit');
    expect(disabled('sites.add.submit')).toBe(true);
    expect(titleOf('sites.add.submit')).toBe('Choose the folder the site lives in.');
    expect(titleOf('sites.add.submitAndStart')).toBe(titleOf('sites.add.submit'));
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
