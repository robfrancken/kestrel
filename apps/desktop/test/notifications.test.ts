import type { OpenRequest, Settings, SuiteNotification } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { describe, expect, it } from 'vitest';

import { createNotifier, type NotifierDeps } from '../src/main/notifications';

// OS notifications for finished long jobs (suite principles §7, F4 Review Focus 5): shown only while no app window is
// focused and `notifications.os` is on; a click focuses a window and hands the link over as an OpenRequest, so the
// renderer shows the confirmation sheet; the subscription follows the core across restarts.

type Handler = (payload: unknown) => void;

/** A core client with just what the notifier uses: events, settings.get and close. */
function fakeClient(os = true) {
  const handlers = new Map<string, Handler[]>();
  let closed = false;
  const client = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () =>
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter((h) => h !== handler),
        );
    },
    settings: { get: () => Promise.resolve({ 'notifications.os': os } as Settings) },
    close() {
      closed = true;
    },
  };
  return {
    client: client as unknown as CoreClient,
    emit: (event: string, payload: unknown) => {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
    closed: () => closed,
  };
}

const notification = (link: string | null = null): SuiteNotification => ({
  id: 'n1',
  applet: 'database',
  level: 'error',
  title: 'Back up shop to shop.sql failed',
  body: 'pg_dump failed (exit code 1)',
  at: '2026-10-14T10:00:00.000Z',
  read: false,
  link,
  projectId: null,
  environmentKey: null,
});

function setup(options: { os?: boolean; focused?: boolean; supported?: boolean } = {}) {
  const clients = [fakeClient(options.os ?? true)];
  const shown: { title: string; body: string; click: () => void; close: () => void }[] = [];
  const requests: OpenRequest[] = [];
  const state = { focused: options.focused ?? false, focusCalls: 0 };
  const deps: NotifierDeps = {
    scheme: 'acme',
    openCoreClient: () => clients.at(-1)?.client ?? null,
    supported: () => options.supported ?? true,
    anyWindowFocused: () => state.focused,
    create({ title, body }) {
      const entry: (typeof shown)[number] = { title, body, click: () => undefined, close: () => undefined };
      return {
        onClick: (cb) => void (entry.click = cb),
        onClose: (cb) => void (entry.close = cb),
        show: () => void shown.push(entry),
      };
    },
    focusWindow: () => void state.focusCalls++,
    openRequest: (request) => void requests.push(request),
    log: { info: () => undefined, warn: () => undefined },
  };
  const notifier = createNotifier(deps);
  return { notifier, clients, shown, requests, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the OS notifier', () => {
  it('shows a posted notification while no window is focused', async () => {
    const t = setup();
    t.notifier.start();
    await settle();
    t.clients[0]?.emit('notification.posted', { notification: notification() });
    expect(t.shown.map((n) => [n.title, n.body])).toEqual([
      ['Back up shop to shop.sql failed', 'pg_dump failed (exit code 1)'],
    ]);
  });

  it('stays quiet while a window is focused, without OS support, or with notifications.os off', async () => {
    for (const options of [{ focused: true }, { supported: false }, { os: false }]) {
      const t = setup(options);
      t.notifier.start();
      await settle();
      t.clients[0]?.emit('notification.posted', { notification: notification() });
      expect(t.shown, JSON.stringify(options)).toEqual([]);
    }
  });

  it('follows settings.changed', async () => {
    const t = setup();
    t.notifier.start();
    await settle();
    t.clients[0]?.emit('settings.changed', { settings: { 'notifications.os': false } });
    t.clients[0]?.emit('notification.posted', { notification: notification() });
    expect(t.shown).toEqual([]);
    t.clients[0]?.emit('settings.changed', { settings: { 'notifications.os': true } });
    t.clients[0]?.emit('notification.posted', { notification: notification() });
    expect(t.shown).toHaveLength(1);
  });

  it("a click focuses a window and hands the app link over as an OpenRequest; any other link isn't", async () => {
    const t = setup();
    t.notifier.start();
    await settle();
    t.clients[0]?.emit('notification.posted', {
      notification: notification('acme://shell/openTimeline?project=shop'),
    });
    t.clients[0]?.emit('notification.posted', { notification: notification('postgres://evil@db/x') });
    t.clients[0]?.emit('notification.posted', { notification: notification(null) });
    for (const shown of t.shown) shown.click();
    expect(t.state.focusCalls).toBe(3);
    expect(t.requests).toEqual([
      { kind: 'url', url: 'acme://shell/openTimeline?project=shop', source: 'notification' },
    ]);
  });

  it('subscribes again after a core restart, letting the old client go', async () => {
    const t = setup();
    t.notifier.start();
    await settle();
    t.clients.push(fakeClient());
    t.notifier.restart();
    await settle();
    expect(t.clients[0]?.closed()).toBe(true);
    t.clients[0]?.emit('notification.posted', { notification: notification() });
    expect(t.shown).toEqual([]);
    t.clients[1]?.emit('notification.posted', { notification: notification() });
    expect(t.shown).toHaveLength(1);
    t.notifier.stop();
    expect(t.clients[1]?.closed()).toBe(true);
  });
});
