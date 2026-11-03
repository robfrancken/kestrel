import { brand } from '@suite/brand';
import type { SuiteNotification } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRIMARY_BUTTON } from '#app/shared/components/__tests__/buttons';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { tooltipOf } from '#app/shell/__tests__/tooltip';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import type { ToastService } from '#app/shell/types';

vi.setConfig({ testTimeout: 30_000 });

// In-app notifications (suite principles §7, F4 Review Focus 5): the status bar's bell with the unread count, the list
// (newest first, the core keeps 50), opening an entry's link in-app, Mark all read, a toast for a new one while the
// window has focus, and a refresh when the window regains focus (another window may have marked them read).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

type Toast = Parameters<ToastService['show']>[0];

/** The app with a connection open: the status bar, and its bell, belong to a connection's workspace. */
async function mount(options: { connection?: boolean } = {}): Promise<{ app: TestApp; toasts: Toast[] }> {
  const mounted = await mountTestApp({
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario: 'projects',
  });
  await settle();
  if (options.connection ?? true) await openConnection(mounted, CONNECTION_IDS.localSqlite);
  const toasts: Toast[] = [];
  mounted.shell.toasts.show = (toast) => void toasts.push(toast);
  return { app: mounted, toasts };
}

/** Posts through the mock as the core does when a job finishes. */
function post(target: TestApp, fields: Partial<SuiteNotification> = {}): SuiteNotification {
  const notification: SuiteNotification = {
    id: `ntf_test_${Math.random().toString(36).slice(2)}`,
    applet: 'database',
    level: 'success',
    title: 'Back up shop to shop.sql finished',
    body: 'shop backed up with pg_dump',
    at: new Date().toISOString(),
    read: false,
    link: null,
    projectId: null,
    environmentKey: null,
    ...fields,
  };
  target.mock.state.notifications = [notification, ...target.mock.state.notifications];
  target.mock.state.events.broadcast('notification.posted', { notification });
  return notification;
}

const count = (): string => byTestId('notifications.bell.count')?.textContent?.trim() ?? '';

async function openList(): Promise<void> {
  (await waitFor('notifications.bell', 10_000)).click();
  await waitFor('notifications.list', 10_000);
}

describe('the notifications bell', () => {
  it('shows the unread count and lists newest first', async () => {
    const mounted = await mount();
    app = mounted.app;
    await waitFor('notifications.bell', 10_000);
    expect(count()).toBe('1');
    await openList();
    const items = [...document.querySelectorAll<HTMLElement>('[data-testid^="notifications.item."]')]
      .map((el) => el.dataset['testid'])
      .filter((id) => /^notifications\.item\.[^.]+$/.test(id ?? ''));
    expect(items).toEqual(['notifications.item.ntf_seed_30', 'notifications.item.ntf_seed_120']);
  });

  it('says what shows in an empty list, and how many it keeps', async () => {
    const mounted = await mount();
    app = mounted.app;
    await waitFor('notifications.bell', 10_000);
    app.mock.state.notifications = [];
    window.dispatchEvent(new Event('focus'));
    await settle(20);
    await openList();
    expect(byTestId('notifications.list')?.textContent).toContain(
      'No notifications yet. Finished backups, restores and other long jobs show here: the newest 50 are kept.',
    );
  });

  it("opens an entry's link in-app and marks it read", async () => {
    const mounted = await mount();
    app = mounted.app;
    const { links } = app.shell.featureContext;
    const open = vi.spyOn(links, 'open').mockResolvedValue(undefined);
    await openList();
    byTestId('notifications.item.ntf_seed_30')?.click();
    await settle();
    expect(open).toHaveBeenCalledWith(expect.stringContaining('shell/openTimeline'), { external: false });
    expect(count()).toBe('');
    expect(app.mock.state.notifications.find((n) => n.id === 'ntf_seed_30')?.read).toBe(true);
  });

  // UI clarity audit 2, item 24: a row says it opens something only when it has a link.
  it('marks only the rows with a link as opening something', async () => {
    const mounted = await mount();
    app = mounted.app;
    await openList();
    expect(byTestId('notifications.item.ntf_seed_30.opens')?.textContent).toContain('Opens what it’s about');
    expect(byTestId('notifications.item.ntf_seed_120.opens')).toBeNull();
  });

  it('draws entries on hairline rows with the unread count as a pill, and no default button', async () => {
    const mounted = await mount();
    app = mounted.app;
    await openList();
    const list = byTestId('notifications.list');
    expect(list?.querySelectorAll(PRIMARY_BUTTON)).toHaveLength(0);
    expect(byTestId('notifications.item.ntf_seed_30')?.parentElement?.className).toContain(
      'border-line-faint',
    );
    expect(byTestId('notifications.bell.count')?.className).toContain('rounded-full');
  });

  it('marks everything read, and Mark all read says how many it marks, then why it is off', async () => {
    const mounted = await mount();
    app = mounted.app;
    post(app);
    await settle();
    expect(count()).toBe('2');
    await openList();
    expect(await tooltipOf('notifications.markAllRead')).toBe(
      'Mark the 2 unread notifications as read, in every window',
    );
    byTestId('notifications.markAllRead')?.click();
    await settle();
    expect(count()).toBe('');
    expect(await tooltipOf('notifications.markAllRead')).toBe('Every notification is already read');
    expect(app.mock.state.notifications.every((n) => n.read)).toBe(true);
  });

  it('toasts a new one while the window has focus, with its link’s command as the action', async () => {
    const mounted = await mount();
    app = mounted.app;
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { links } = app.shell.featureContext;
    const open = vi.spyOn(links, 'open').mockResolvedValue(undefined);
    post(app, {
      level: 'error',
      title: 'Restore failed',
      link: `${brand.executableName}://shell/openTimeline?project=shop`,
      projectId: PROJECT_IDS.shop,
    });
    await settle();
    expect(mounted.toasts).toEqual([expect.objectContaining({ kind: 'error', title: 'Restore failed' })]);
    // UI clarity audit 2, item 23: the action says where it goes, not just "Open".
    expect(mounted.toasts[0]?.action?.label).toBe('Show the Project timeline');
    mounted.toasts[0]?.action?.run();
    expect(open).toHaveBeenCalledWith(`${brand.executableName}://shell/openTimeline?project=shop`, {
      external: false,
    });
    hasFocus.mockReturnValue(false);
    post(app, { title: 'Quietly', applet: 'deploy' });
    await settle();
    expect(mounted.toasts).toHaveLength(1);
    // The seeded unread one and "Quietly": opening from the toast marked the first new one read.
    expect(count()).toBe('2');
  });

  it('leaves a finished job to its own toast (UI clarity audit 2, item 29)', async () => {
    const mounted = await mount();
    app = mounted.app;
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    // A long job's notification: the database applet's, with no link. The jobs feature toasts the job itself.
    post(app);
    // Another link-less one still toasts.
    post(app, { applet: 'sites', title: 'shop keeps crashing' });
    await settle();
    expect(mounted.toasts.map((t) => t.title)).toEqual(['shop keeps crashing']);
    expect(mounted.toasts[0]?.action).toBeUndefined();
    hasFocus.mockRestore();
  });

  it('refreshes when the window regains focus', async () => {
    const mounted = await mount();
    app = mounted.app;
    await waitFor('notifications.bell', 10_000);
    expect(count()).toBe('1');
    // Another window marked them read.
    app.mock.state.notifications = app.mock.state.notifications.map((n) => ({ ...n, read: true }));
    window.dispatchEvent(new Event('focus'));
    await settle(20);
    expect(count()).toBe('');
  });

  it('shows the list in a dialog from the palette when no bell is on screen', async () => {
    const mounted = await mount({ connection: false });
    app = mounted.app;
    expect(byTestId('notifications.bell')).toBeNull();
    await app.shell.commands.execute('notifications.show');
    expect((await waitFor('notifications.dialog', 10_000)).textContent).toContain('Restore shop-staging');
  });
});
