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

// In-app notifications (suite principles §7, F4 Review Focus 5): the sidebar's Notifications line with the unread count
// (UI-10), the list (newest first, the core keeps 50), opening an entry's link in-app, Mark all read, a toast for a new
// one while the window has focus, and a refresh when the window regains focus (another window may have marked them
// read).

/** Resizes happy-dom's window; its media queries follow. */
const viewport = (width: number): void =>
  (
    window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  ).happyDOM.setViewport({ width, height: 768 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  viewport(1024);
});

type Toast = Parameters<ToastService['show']>[0];

/** The app, by default with a connection open. */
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
  (await waitFor('shell.nav.notifications', 10_000)).click();
  await waitFor('notifications.list', 10_000);
}

describe("the sidebar's Notifications line", () => {
  it('sits between Search and Settings with the word and the unread count, and none at zero', async () => {
    const mounted = await mount({ connection: false });
    app = mounted.app;
    const item = await waitFor('shell.nav.notifications', 10_000);
    const lines = [...(byTestId('shell.switcher')?.querySelectorAll('button') ?? [])].map(
      (b) => b.dataset['testid'],
    );
    expect(lines.slice(-3)).toEqual([
      'shell.nav.search',
      'shell.nav.notifications',
      'shell.switcher.settings',
    ]);
    expect(item.textContent).toContain('Notifications');
    expect(count()).toBe('1');
    expect(item.getAttribute('aria-label')).toBe('Notifications: 1 unread');
    await app.shell.commands.execute('notifications.markAllRead');
    await settle();
    expect(byTestId('notifications.bell.count')).toBeNull();
    expect(item.getAttribute('aria-label')).toBe('Notifications');
  });

  it('shows the bell with a dot while collapsed, and its name in the tooltip', async () => {
    viewport(800);
    const mounted = await mount({ connection: false });
    app = mounted.app;
    const item = await waitFor('shell.nav.notifications', 10_000);
    expect(item.querySelector('svg')).not.toBeNull();
    expect(byTestId('notifications.bell.count')).toBeNull();
    expect(byTestId('notifications.bell.dot')).not.toBeNull();
    expect(item.getAttribute('aria-label')).toBe('Notifications: 1 unread');
    expect(await tooltipOf('shell.nav.notifications')).toBe('Notifications');
    await app.shell.commands.execute('notifications.markAllRead');
    await settle();
    expect(byTestId('notifications.bell.dot')).toBeNull();
  });

  it('opens the list on Home, with no connection, and from the palette', async () => {
    const mounted = await mount({ connection: false });
    app = mounted.app;
    await openList();
    expect(byTestId('notifications.popover')?.textContent).toContain('Restore shop-staging');
    expect(byTestId('shell.nav.notifications')?.getAttribute('aria-expanded')).toBe('true');
    byTestId('shell.nav.notifications')?.click();
    await settle();
    expect(byTestId('notifications.popover')).toBeNull();
    await app.shell.commands.execute('notifications.show');
    expect((await waitFor('notifications.popover', 10_000)).textContent).toContain('Restore shop-staging');
  });

  // UI bug hunt, finding 10: focus on Mark all as read opened its tooltip over the list as the popover opened.
  it('opens on the newest notification, with no tooltip showing', async () => {
    const mounted = await mount({ connection: false });
    app = mounted.app;
    await openList();
    await settle();
    expect((document.activeElement as HTMLElement | null)?.dataset['testid']).toMatch(
      /^notifications\.item\./,
    );
    expect(byTestId('notifications.markAllRead.tooltip')).toBeNull();
  });
});

describe('the notifications list', () => {
  it('shows the unread count and lists newest first', async () => {
    const mounted = await mount();
    app = mounted.app;
    await waitFor('shell.nav.notifications', 10_000);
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
    await waitFor('shell.nav.notifications', 10_000);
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

  // v2 (board ShellNotifications): a 400px panel; the applet's bare icon (calm-UI pass 10), a dot while unread, the
  // status as a badge, a failure's detail as a mono line and Open when it has a link.
  it('draws each entry as v2: icon, unread dot, status badge, mono failure line and Open', async () => {
    const mounted = await mount();
    app = mounted.app;
    const failed = post(app, {
      id: 'ntf_failed',
      level: 'error',
      title: 'Back up failed',
      body: 'pg_dump: timeout',
    });
    await settle();
    await openList();
    expect(byTestId('notifications.popover')?.className).toContain('w-[400px]');
    const row = byTestId(`notifications.item.${failed.id}`);
    expect(row?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(row?.querySelector('[data-slot="notification-icon"]')).not.toBeNull();
    expect(byTestId(`notifications.item.${failed.id}.unread`)).not.toBeNull();
    expect(byTestId(`notifications.item.${failed.id}.level`)?.textContent?.trim()).toBe('Failed');
    expect(row?.querySelector('.font-mono')?.textContent).toBe('pg_dump: timeout');
    expect(byTestId('notifications.item.ntf_seed_30.opens')?.textContent).toContain('Open');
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
      body: 'The dump couldn’t be read. Its file is in the Project timeline, which this notification opens.',
      link: `${brand.executableName}://shell/openTimeline?project=shop`,
      projectId: PROJECT_IDS.shop,
    });
    await settle();
    expect(mounted.toasts).toEqual([expect.objectContaining({ kind: 'error', title: 'Restore failed' })]);
    // One line (UI-14; the hunt of 2026-11-18): the body is in the list, not the toast.
    expect(mounted.toasts[0]?.reason).toBeUndefined();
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
    await waitFor('shell.nav.notifications', 10_000);
    expect(count()).toBe('1');
    // Another window marked them read.
    app.mock.state.notifications = app.mock.state.notifications.map((n) => ({ ...n, read: true }));
    window.dispatchEvent(new Event('focus'));
    await settle(20);
    expect(count()).toBe('');
  });
});
