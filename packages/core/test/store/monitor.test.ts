import type { ServerDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { MonitorAlertOpen } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// Monitor applet design §4.12 (WP 16.5): the watched Servers and their alerts, in both stores. Rows go with their
// Server; a Server's alerts go with its row; at most one alert per (Server, rule, subject) isn't resolved.

const draft = (name: string): ServerDraft => ({
  name,
  host: `${name}.example.com`,
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
});

const alertInput = (serverId: string, overrides: Partial<MonitorAlertOpen> = {}): MonitorAlertOpen => ({
  serverId,
  ruleId: 'serviceDown',
  subject: 'nginx.service',
  severity: 'high',
  title: 'web-1 · nginx is down',
  body: 'nginx.service failed in 2 checks in a row.',
  data: { units: ['nginx.service'] },
  openedAt: '2026-11-14T10:00:00.000Z',
  ...overrides,
});

describe.each(STORES)('%s store: monitor servers and alerts', (_name, make) => {
  const f = useStore(make);
  const server = (name = 'web-1') => f.store.servers.insert(draft(name)).id;

  it('watches a Server with default prefs, and watching again keeps the prefs', () => {
    const id = server();
    const row = f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    expect(row).toEqual({
      serverId: id,
      watching: true,
      addedAt: '2026-11-14T09:00:00.000Z',
      mutedUntil: null,
      prefs: { loginServerId: null, pinnedUnits: [], disabledSources: [], addedSources: [], rules: {} },
    });
    f.store.monitorServers.setPrefs(id, {
      ...row.prefs,
      pinnedUnits: ['cron.service'],
      rules: { disk: false },
    });
    f.store.monitorServers.unwatch(id);
    expect(f.store.monitorServers.get(id)?.watching).toBe(false);
    const again = f.store.monitorServers.watch(id, '2026-11-15T09:00:00.000Z');
    expect(again).toMatchObject({ watching: true, addedAt: '2026-11-14T09:00:00.000Z' });
    expect(again.prefs).toMatchObject({ pinnedUnits: ['cron.service'], rules: { disk: false } });
  });

  it('needs the Server, and refuses a Server with no row', () => {
    expect(() => f.store.monitorServers.watch('nope', '2026-11-14T09:00:00.000Z')).toThrow(/No Server/);
    expect(() => f.store.monitorServers.unwatch('nope')).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    expect(() => f.store.monitorServers.setMuted('nope', 'forever')).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('mutes until a time or forever, and unmutes', () => {
    const id = server();
    f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    f.store.monitorServers.setMuted(id, 'forever');
    expect(f.store.monitorServers.get(id)?.mutedUntil).toBe('forever');
    f.store.monitorServers.setMuted(id, null);
    expect(f.store.monitorServers.get(id)?.mutedUntil).toBeNull();
  });

  it('checks prefs before storing them: a unit or path that could reach a command is refused', () => {
    const id = server();
    const { prefs } = f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    expect(() => f.store.monitorServers.setPrefs(id, { ...prefs, pinnedUnits: ['x; reboot'] })).toThrow();
    expect(() =>
      f.store.monitorServers.setPrefs(id, {
        ...prefs,
        addedSources: [{ id: 'a1', path: '/var/log/../../etc/shadow', kind: 'generic' }],
      }),
    ).toThrow();
    expect(f.store.monitorServers.get(id)?.prefs).toEqual(prefs);
  });

  it('opens one live alert per key, and a new one after it resolved', () => {
    const id = server();
    f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    const alert = f.store.monitorAlerts.open(alertInput(id));
    expect(alert).toMatchObject({
      state: 'firing',
      changedAt: alert.openedAt,
      resolvedAt: null,
      notifiedAt: null,
    });
    expect(f.store.monitorAlerts.live(id, 'serviceDown', 'nginx.service')?.alertId).toBe(alert.alertId);
    expect(f.store.monitorAlerts.live(id, 'serviceDown', 'php8.3-fpm.service')).toBeNull();
    expect(() => f.store.monitorAlerts.open(alertInput(id))).toThrow(/already live/);
    // Another subject, and a server-wide rule, are other keys.
    f.store.monitorAlerts.open(alertInput(id, { subject: 'php8.3-fpm.service' }));
    f.store.monitorAlerts.open(alertInput(id, { ruleId: 'kernel', subject: null }));
    expect(f.store.monitorAlerts.live(id, 'kernel', null)?.subject).toBeNull();

    const resolved = f.store.monitorAlerts.update(alert.alertId, {
      state: 'resolved',
      resolvedAt: '2026-11-14T10:05:00.000Z',
      changedAt: '2026-11-14T10:05:00.000Z',
    });
    expect(resolved).toMatchObject({ state: 'resolved', changedAt: '2026-11-14T10:05:00.000Z' });
    expect(f.store.monitorAlerts.live(id, 'serviceDown', 'nginx.service')).toBeNull();
    expect(
      f.store.monitorAlerts.open(alertInput(id, { openedAt: '2026-11-14T11:00:00.000Z' })).alertId,
    ).not.toBe(alert.alertId);
    expect(f.store.monitorAlerts.liveFor(id)).toHaveLength(3);
  });

  it('keeps names and counts in data, and sets changedAt on every change', () => {
    const id = server();
    f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    const alert = f.store.monitorAlerts.open(alertInput(id));
    const escalated = f.store.monitorAlerts.update(alert.alertId, {
      severity: 'critical',
      data: { units: ['nginx.service', 'redis-server.service'] },
      notifiedAt: '2026-11-14T10:01:00.000Z',
      changedAt: '2026-11-14T10:01:00.000Z',
    });
    expect(escalated).toMatchObject({
      severity: 'critical',
      title: alert.title,
      data: { units: ['nginx.service', 'redis-server.service'] },
      notifiedAt: '2026-11-14T10:01:00.000Z',
      changedAt: '2026-11-14T10:01:00.000Z',
    });
    expect(() => f.store.monitorAlerts.update('nope', { changedAt: 'x' })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('records what the watcher sent, and keeps it through later changes (monitor applet design §4.10)', () => {
    const id = server();
    f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    const alert = f.store.monitorAlerts.open(alertInput(id));
    expect(alert.sentByWatcher).toBeNull();
    const sent = { at: '2026-11-14T03:12:00.000Z', via: 'webhook' as const };
    f.store.monitorAlerts.update(alert.alertId, {
      sentByWatcher: sent,
      changedAt: '2026-11-14T10:01:00.000Z',
    });
    f.store.monitorAlerts.update(alert.alertId, {
      severity: 'critical',
      changedAt: '2026-11-14T10:02:00.000Z',
    });
    expect(f.store.monitorAlerts.get(alert.alertId)?.sentByWatcher).toEqual(sent);
  });

  it('lists newest first in pages, across watched Servers only without a serverId', () => {
    const web = server('web-1');
    const db = server('db-1');
    f.store.monitorServers.watch(web, '2026-11-14T09:00:00.000Z');
    f.store.monitorServers.watch(db, '2026-11-14T09:00:00.000Z');
    const at = (minute: number) => `2026-11-14T10:0${minute}:00.000Z`;
    for (const minute of [1, 2, 3])
      f.store.monitorAlerts.open(alertInput(web, { subject: `u${minute}.service`, openedAt: at(minute) }));
    f.store.monitorAlerts.open(alertInput(db, { openedAt: at(4) }));

    const first = f.store.monitorAlerts.list({ limit: 2 });
    expect(first.more).toBe(true);
    expect(first.alerts.map((a) => a.openedAt)).toEqual([at(4), at(3)]);
    const last = first.alerts.at(-1)!;
    const second = f.store.monitorAlerts.list({
      limit: 2,
      before: { openedAt: last.openedAt, alertId: last.alertId },
    });
    expect(second).toMatchObject({ more: false });
    expect(second.alerts.map((a) => a.openedAt)).toEqual([at(2), at(1)]);
    expect(f.store.monitorAlerts.list({ serverId: db, limit: 10 }).alerts).toHaveLength(1);
    expect(f.store.monitorAlerts.list({ state: 'resolved', limit: 10 }).alerts).toEqual([]);

    f.store.monitorServers.unwatch(db);
    expect(f.store.monitorAlerts.list({ limit: 10 }).alerts).toHaveLength(3);
    expect(f.store.monitorAlerts.list({ serverId: db, limit: 10 }).alerts).toHaveLength(1);
  });

  it('removes a Server’s alerts for Delete local data, and resolved ones past their age', () => {
    const id = server();
    f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    const old = f.store.monitorAlerts.open(alertInput(id, { subject: 'a.service' }));
    f.store.monitorAlerts.update(old.alertId, {
      state: 'resolved',
      resolvedAt: '2026-08-01T00:00:00.000Z',
      changedAt: '2026-08-01T00:00:00.000Z',
    });
    f.store.monitorAlerts.open(alertInput(id, { subject: 'b.service' }));
    expect(f.store.monitorAlerts.pruneResolved('2026-08-16T00:00:00.000Z')).toBe(1);
    expect(f.store.monitorAlerts.get(old.alertId)).toBeNull();
    expect(f.store.monitorAlerts.removeForServer(id)).toBe(1);
    expect(f.store.monitorAlerts.liveFor(id)).toEqual([]);
  });

  it('goes with its Server: the row and its alerts', () => {
    const id = server();
    f.store.monitorServers.watch(id, '2026-11-14T09:00:00.000Z');
    const alert = f.store.monitorAlerts.open(alertInput(id));
    f.store.servers.remove(id);
    expect(f.store.monitorServers.get(id)).toBeNull();
    expect(f.store.monitorAlerts.get(alert.alertId)).toBeNull();
    expect(() => f.store.monitorAlerts.open(alertInput(id))).toThrow(/no monitor row/);
  });
});
