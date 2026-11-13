import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError, type SuiteError } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NotificationInput } from '#core/notifications/service';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import { monitorApi, type MonitorApi } from '../api';
import { createMonitorService, type MonitorInternals } from '../service';
import { monitorServerDir } from '../store';
import { draft, fakePipeline, fakeRemote, fakeSession, type FakeRemote } from './fakes';

// Monitor applet design §4.1–§4.3, §4.11 and §4.13: the service through its API, with fakes of the remote, the log
// pipeline and the SSH session, on a fake clock.

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const WINDOW: OriginPort = { id: 'w1', windowId: 'window-1' };
const BACKGROUND: OriginPort = { id: 'monitor:bg', windowId: null };

const service = (name: string, state: 'running' | 'failed') => ({
  id: `${name}.service`,
  kind: 'systemd' as const,
  name,
  state,
  since: null,
  restarts: 0,
  memoryBytes: null,
  lastResult: null,
});

describe('the monitor service', () => {
  let store: AppStore;
  let dataDir: string;
  let remote: FakeRemote;
  let notices: NotificationInput[];
  let broadcasts: [string, unknown][];
  let routed: [string, string, unknown][];
  let opened: { serverId: string; origin: OriginPort }[];
  let openError: SuiteError | null;
  let internals: MonitorInternals;
  let api: MonitorApi;
  let serverId: string;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    store = createMemoryStore();
    dataDir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-service-'));
    remote = fakeRemote();
    notices = [];
    broadcasts = [];
    routed = [];
    opened = [];
    openError = null;
    serverId = store.servers.insert(draft('web-1')).id;
    internals = createMonitorService({
      store,
      events: {
        broadcast: (event, payload) => broadcasts.push([event, payload]),
        toOrigin: (origin, event, payload) => routed.push([origin.id, event, payload]),
      },
      logger: { warn: () => undefined, info: () => undefined },
      dataDir,
      openSession: (id, origin) => {
        opened.push({ serverId: id, origin });
        return openError
          ? Promise.reject(suiteError(openError.code, openError.message))
          : Promise.resolve(fakeSession());
      },
      notify: (input) => notices.push(input),
      link: (commandId, payload) => `suite://${commandId}?${JSON.stringify(payload)}`,
      parts: () => ({ remote, pipeline: fakePipeline }),
      apps: () => Promise.resolve([]),
      now: () => Date.now(),
      random: () => 0.5,
      yieldTo: () => Promise.resolve(),
      background: BACKGROUND,
    });
    api = monitorApi(internals);
  });
  afterEach(() => {
    internals.close();
    rmSync(dataDir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  const settle = () => vi.advanceTimersByTimeAsync(0);
  const checkNow = async (kinds?: ('access' | 'cycle' | 'updates' | 'discovery')[]) => {
    api.check({ serverId, ...(kinds ? { checks: kinds } : {}) }, WINDOW);
    await settle();
  };

  it('watches a Server: lists it, runs a first check of every kind in the asking window, and fills its page', async () => {
    expect(api.list().available).toEqual([expect.objectContaining({ serverId, sameMachineAs: null })]);
    api.watch({ serverId }, WINDOW);
    await settle();
    expect(remote.calls).toEqual(['access', 'discovery', 'updates', 'cycle']);
    expect(opened).toEqual([{ serverId, origin: WINDOW }]);
    const { watched, available } = api.list();
    expect(available).toEqual([]);
    expect(watched[0]).toMatchObject({
      serverId,
      name: 'web-1',
      state: 'ok',
      os: { id: 'ubuntu' },
      access: { login: 'deploy' },
    });
    const detail = api.get({ serverId });
    expect(detail).toMatchObject({
      facts: { cores: 2 },
      disks: [{ mount: '/' }],
      topProcesses: [{ name: 'php-fpm8.3' }],
    });
    expect(api.updates({ serverId })).toMatchObject({ family: 'apt', pending: [] });
    expect(api.sources({ serverId })).toEqual([expect.objectContaining({ id: 'laravel', enabled: true })]);
    expect(broadcasts.some(([event]) => event === 'monitor.server.changed')).toBe(true);
  });

  it('refuses a second record of a machine already watched, naming it', async () => {
    api.watch({ serverId }, WINDOW);
    const twin = store.servers.insert(draft('web-1-root', 'web-1.example.com')).id;
    expect(api.list().available).toEqual([
      expect.objectContaining({ serverId: twin, sameMachineAs: serverId }),
    ]);
    expect(() => api.watch({ serverId: twin }, WINDOW)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'sameMachineWatched', serverId } }),
    );
    const other = store.servers.insert(draft('db-1')).id;
    expect(() => api.setLogin({ serverId, loginServerId: other }, WINDOW)).toThrow(
      expect.objectContaining({ data: { reason: 'otherMachine' } }),
    );
    expect(api.setLogin({ serverId, loginServerId: twin }, WINDOW)).toMatchObject({ serverId });
    await settle();
    expect(opened.at(-1)?.serverId).toBe(twin);
  });

  it('opens serviceDown on the second failed check, notifies with a link to the alert, and recovers', async () => {
    remote.next.cycle.services = [service('nginx', 'failed')];
    api.watch({ serverId }, WINDOW);
    await settle();
    expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    await checkNow(['cycle']);
    const [alert] = store.monitorAlerts.liveFor(serverId);
    expect(alert).toMatchObject({ ruleId: 'serviceDown', subject: 'nginx.service' });
    expect(notices).toEqual([
      expect.objectContaining({
        applet: 'monitor',
        level: 'error',
        title: 'web-1 · nginx is down',
        link: `suite://monitor.openAlert?${JSON.stringify({ alertId: alert!.alertId })}`,
      }),
    ]);
    expect(api.list().watched[0]).toMatchObject({ state: 'problem', counts: { alerts: 1, servicesDown: 1 } });
    expect(broadcasts.some(([event]) => event === 'monitor.alert.changed')).toBe(true);

    remote.next.cycle.services = [service('nginx', 'running')];
    await checkNow(['cycle']);
    await checkNow(['cycle']);
    expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    expect(notices.at(-1)).toMatchObject({ level: 'success', title: 'web-1 · nginx is back' });
  });

  it('stores redacted lines, groups errors, and sends lines to a window that follows them', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    api.live({ serverId, on: true }, WINDOW);
    remote.next.cycle.chunks = [
      {
        sourceId: 'laravel',
        text: 'INFO started\nERROR order 7 failed secret=abc\nERROR order 9 failed secret=def\n',
        cursor: { offset: 99 },
        skippedBytes: 0,
        backfill: false,
      },
    ];
    await vi.advanceTimersByTimeAsync(5000);
    const { groups } = api.errors({});
    expect(groups).toEqual([
      expect.objectContaining({ count: 2, title: 'ERROR order <n> failed secret=[redacted]' }),
    ]);
    expect(api.search({ serverId, filter: { text: 'order 9' } }).entries[0]?.message).toBe(
      'ERROR order 9 failed secret=[redacted]',
    );
    const appended = routed.filter(([origin, event]) => origin === 'w1' && event === 'monitor.logs.appended');
    expect(appended).toHaveLength(1);
    // A new group from an app source alerts, naming the source, never the line.
    expect(notices).toEqual([expect.objectContaining({ title: 'web-1 · A new error in shop laravel.log' })]);
    expect(JSON.stringify(notices)).not.toContain('secret');
    // Read when the window turned live logs on.
    expect(api.sources({ serverId })[0]).toMatchObject({ lastReadAt: new Date(T0).toISOString() });
  });

  it('marks the Server needsSignIn when a background check would prompt, and stops until a window asks', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    openError = { code: 'SECRET_UNAVAILABLE', message: 'No secret' } as SuiteError;
    internals.runtime(serverId).session = null;
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(api.list().watched[0]).toMatchObject({ state: 'needsSignIn', lastError: 'SECRET_UNAVAILABLE' });
    expect(opened.at(-1)?.origin).toBe(BACKGROUND);
    const tries = opened.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(opened).toHaveLength(tries);
    openError = null;
    await checkNow(['cycle']);
    expect(api.list().watched[0]?.state).toBe('ok');
  });

  it('opens a critical hostKeyChanged alert when the host key no longer matches', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    openError = { code: 'SSH_HOST_KEY_MISMATCH', message: 'Changed' } as SuiteError;
    internals.runtime(serverId).session = null;
    await checkNow(['cycle']);
    expect(store.monitorAlerts.live(serverId, 'hostKeyChanged', null)).toMatchObject({
      severity: 'critical',
    });
    expect(api.list().watched[0]?.state).toBe('hostKeyChanged');
  });

  it('keeps alerts but notifies nothing while muted', async () => {
    remote.next.cycle.services = [service('nginx', 'failed')];
    api.watch({ serverId }, WINDOW);
    await settle();
    api.mute({ serverId, until: 'forever' });
    await checkNow(['cycle']);
    expect(store.monitorAlerts.liveFor(serverId)).toHaveLength(1);
    expect(notices).toEqual([]);
    expect(api.alerts({}).alerts[0]?.muted).toBe(true);
    expect(() => api.mute({ serverId, until: 'soon' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('adds, turns off and removes file sources; only an added one can be removed', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    const added = api.addSource({ serverId, path: '/srv/app/worker.log', kind: 'worker' });
    expect(added).toMatchObject({
      origin: 'file',
      locator: '/srv/app/worker.log',
      root: false,
      enabled: true,
    });
    api.setSource({ serverId, sourceId: added.id, enabled: false });
    expect(api.sources({ serverId }).find((s) => s.id === added.id)?.enabled).toBe(false);
    expect(() => api.removeSource({ serverId, sourceId: 'laravel' })).toThrow(
      expect.objectContaining({ data: { reason: 'notRemovable' } }),
    );
    expect(() => api.setSource({ serverId, sourceId: 'nope', enabled: true })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    api.removeSource({ serverId, sourceId: added.id });
    expect(api.sources({ serverId }).map((s) => s.id)).toEqual(['laravel']);
  });

  it('refuses a cursor it didn’t give out, and ids it doesn’t watch', () => {
    expect(() => api.errors({ cursor: 'garbage' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } }),
    );
    expect(() => api.get({ serverId })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => api.errorGroup({ groupId: 'x' })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('stops watching, and with Delete local data removes the folder and the alerts', async () => {
    remote.next.cycle.services = [service('nginx', 'failed')];
    api.watch({ serverId }, WINDOW);
    await settle();
    await checkNow(['cycle']);
    expect(existsSync(monitorServerDir(dataDir, serverId))).toBe(true);
    api.unwatch({ serverId, deleteData: true });
    expect(existsSync(monitorServerDir(dataDir, serverId))).toBe(false);
    expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    expect(api.list().watched).toEqual([]);
    const calls = remote.calls.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(remote.calls).toHaveLength(calls);
  });

  it('forgets a window’s focus and live logs when it goes away', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    api.focus({ serverId }, WINDOW, true);
    api.live({ serverId, on: true }, WINDOW);
    internals.releaseOrigin(WINDOW);
    remote.calls = [];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(remote.calls).toEqual([]);
  });
});
