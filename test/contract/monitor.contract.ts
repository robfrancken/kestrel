import { CORE_EVENTS, type CoreEventName, type CoreEvents } from '@suite/contracts';
import { createMockCore, type ScenarioName } from '@suite/mock-core';
import type { CoreClient } from '@suite/rpc';
import { expect, onTestFinished } from 'vitest';

import { contract, type ContractContext } from './_harness';

// monitor.* (monitor applet design §4.13, WP 16.6). Frozen by the monitor Phase 1 contract (2.58.0). The core answers
// every method UNSUPPORTED until WP 16.5 builds the service, so each behaviour case runs on the mock only until then;
// 16.5 runs them on the core with a fake remote (§6). The first case runs on both: the contract's own bounds refuse
// bad input before any handler, the core's stubs included. On the mock, the `monitor` scenario watches web-1 (a
// reboot and 4 security updates waiting), staging-1 (shop-queue down) and db-1 (healthy), as the design boards show.

const CORE_PENDING = { mockOnly: '16.5' } as const;
/** The cases that wait for a first check or a throttled event. */
const SLOW = { ...CORE_PENDING, timeout: 15_000 } as const;

interface MonitorWindows {
  core: CoreClient;
  /** Another window on the same instance. */
  other: () => CoreClient;
}

/** Windows on the mock's monitor scenario; on the core, the target's own (nothing is watched there). */
function monitorWindows(ctx: ContractContext, scenario: ScenarioName = 'monitor'): MonitorWindows {
  if (ctx.target !== 'mock') return { core: ctx.core, other: () => ctx.openWindow('other') };
  const mock = createMockCore({ scenario, validateResults: true });
  onTestFinished(() => mock.close());
  return {
    core: mock.createClient({ windowId: 'contract', validateResults: true }),
    other: () => mock.createClient({ windowId: 'other', validateResults: true }),
  };
}

/** The watched server's id, by name. */
async function watchedId(core: CoreClient, name: string): Promise<string> {
  const found = (await core.monitor.servers.list({})).watched.find((server) => server.name === name);
  if (!found) throw new Error(`${name} isn't watched`);
  return found.serverId;
}

/** The next `event` matching `where`, checked against the catalogue's schema; rejects after `timeoutMs`. */
function eventWhere<E extends CoreEventName>(
  core: CoreClient,
  event: E,
  where: (payload: CoreEvents[E]) => boolean,
  timeoutMs = 4000,
): Promise<CoreEvents[E]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`No matching ${event} event within ${timeoutMs} ms`));
    }, timeoutMs);
    const off = core.on(event, (payload) => {
      const parsed = CORE_EVENTS[event].payload.parse(payload) as CoreEvents[E];
      if (!where(parsed)) return;
      clearTimeout(timer);
      off();
      resolve(parsed);
    });
  });
}

/** The events of `event` the window receives while `run` and then `ms` more pass. */
async function eventsDuring<E extends CoreEventName>(
  core: CoreClient,
  event: E,
  ms: number,
  run: () => Promise<unknown> = () => Promise.resolve(),
): Promise<CoreEvents[E][]> {
  const seen: CoreEvents[E][] = [];
  const off = core.on(event, (payload) =>
    seen.push(CORE_EVENTS[event].payload.parse(payload) as CoreEvents[E]),
  );
  await run();
  await new Promise((resolve) => setTimeout(resolve, ms));
  off();
  return seen;
}

const HOUR = 3_600_000;
const isoAgo = (ms: number): string => new Date(Date.now() - ms).toISOString();

contract('monitor', ({ test }) => {
  test('the contract refuses bad input before anything runs, on the core’s stubs too', async (ctx) => {
    const { core } = monitorWindows(ctx);
    const serverId = 'any-server';
    for (const call of [
      // A unit that could read as an option, and one without a known suffix.
      () => core.monitor.services.pin({ serverId, unit: '-rf.service', pinned: true }),
      () => core.monitor.services.pin({ serverId, unit: 'nginx', pinned: true }),
      // A log path that isn't absolute, or climbs out with `..`.
      () => core.monitor.logs.addSource({ serverId, path: 'storage/logs/laravel.log', kind: 'laravel' }),
      () => core.monitor.logs.addSource({ serverId, path: '/var/log/../../etc/shadow', kind: 'generic' }),
      // hostKeyChanged is always on: no server switch for it.
      () => core.monitor.rules.setForServer({ serverId, ruleId: 'hostKeyChanged' as 'disk', enabled: false }),
      () => core.monitor.servers.check({ serverId, checks: [] }),
      () =>
        core.monitor.health.series({
          serverId,
          metrics: ['cpu.busy'],
          from: isoAgo(HOUR),
          to: isoAgo(0),
          maxPoints: 5000,
        }),
      () => core.monitor.logs.search({ serverId, filter: { text: 'x'.repeat(257) } }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test(
    'lists the watched servers with their state and counts, and the saved ones not watched yet',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const { watched, available } = await core.monitor.servers.list({});
      const byName = new Map(watched.map((server) => [server.name, server]));
      expect([...byName.keys()].sort()).toEqual(['db-1', 'staging-1', 'web-1']);
      expect(byName.get('web-1')).toMatchObject({
        state: 'attention',
        environment: 'production',
        os: { id: 'ubuntu', version: '24.04' },
        kernel: '6.8.0-45-generic',
        counts: { alerts: 2, securityUpdates: 4, rebootRequired: true, servicesDown: 0 },
        access: { login: 'deploy', privilege: 'sudoPassword', groups: { adm: false } },
      });
      expect(byName.get('web-1')?.access.gaps).toEqual([{ gap: 'admGroup', affects: ['mysql', 'auth'] }]);
      expect(byName.get('staging-1')).toMatchObject({
        state: 'problem',
        counts: { alerts: 1, servicesDown: 1, securityUpdates: 9 },
      });
      expect(byName.get('db-1')).toMatchObject({ state: 'ok', counts: { alerts: 0, securityUpdates: 0 } });
      // The overview's "128 errors today".
      expect(watched.reduce((sum, server) => sum + server.counts.errors24h, 0)).toBe(128);
      for (const server of watched) expect(server.links.length).toBeGreaterThan(0);
      // A second record of web-1's machine is offered, naming the record already watched.
      expect(available.find((server) => server.name === 'web-1 (root)')?.sameMachineAs).toBe(
        byName.get('web-1')?.serverId,
      );
    },
    CORE_PENDING,
  );

  test(
    'a server’s page: its facts, services, updates and log sources, and what the login can’t read',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const web1 = await watchedId(core, 'web-1');
      const detail = await core.monitor.servers.get({ serverId: web1 });
      expect(detail.facts).toMatchObject({ cores: 2, virtualization: 'kvm', timeSynced: true });
      expect(detail.disks.map((disk) => disk.mount)).toEqual(['/', '/boot']);
      expect(detail.topProcesses.map((p) => p.name)).toEqual([
        'php-fpm8.3',
        'mysqld',
        'nginx',
        'redis-server',
        'supervisord',
      ]);

      const updates = await core.monitor.updates.get({ serverId: web1 });
      const security = updates.pending.filter((update) => update.security).map((update) => update.name);
      expect(security).toEqual(['libssl3t64', 'openssl', 'libcurl4t64', 'sudo']);
      expect(updates.copyCommand).toBe(
        'sudo apt-get install --only-upgrade libssl3t64 openssl libcurl4t64 sudo',
      );
      expect(updates.kernel).toMatchObject({
        running: '6.8.0-45-generic',
        newestInstalled: '6.8.0-49-generic',
        rebootRequired: true,
      });
      expect(updates.needsRestart.services).toEqual(['nginx', 'php8.3-fpm', 'mysql']);

      const sources = await core.monitor.logs.sources({ serverId: web1 });
      const blocked = sources.filter((source) => !source.available);
      expect(blocked.map((source) => [source.label, source.reason])).toEqual([
        ['MySQL', 'admGroup'],
        ['auth.log', 'admGroup'],
      ]);
      expect(sources.find((source) => source.id === 'laravel')?.maskedBy).toBe('env');

      const staging = await watchedId(core, 'staging-1');
      const queue = (await core.monitor.services.list({ serverId: staging })).find(
        (s) => s.name === 'shop-queue',
      );
      expect(queue).toMatchObject({ kind: 'supervisor', state: 'failed', restarts: 3, watched: true });
    },
    CORE_PENDING,
  );

  test(
    'health comes at the finest tier that fits, one series per disk, and a gap is a break with its reason',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const hour = await core.monitor.health.series({
        serverId,
        metrics: ['cpu.busy', 'disk.used'],
        from: isoAgo(HOUR),
        to: isoAgo(0),
        maxPoints: 120,
      });
      expect(hour.tier).toBe('raw');
      expect(hour.series.filter((s) => s.metric === 'disk.used').map((s) => s.series)).toEqual([
        '/',
        '/boot',
      ]);

      const day = await core.monitor.health.series({
        serverId,
        metrics: ['cpu.busy'],
        from: isoAgo(24 * HOUR),
        to: isoAgo(0),
        maxPoints: 300,
      });
      expect(day.tier).toBe('5m');
      const closed = day.gaps.find((gap) => gap.reason === 'notChecked');
      expect(closed).toBeDefined();
      const points = day.series[0]!.points;
      expect(points.length).toBeLessThanOrEqual(300);
      const inGap = points.filter((p) => p.at >= closed!.from && p.at < closed!.to);
      expect(inGap).toEqual([]);
      for (const p of points) expect(p.min <= p.avg && p.avg <= p.max).toBe(true);

      const month = await core.monitor.health.series({
        serverId,
        metrics: ['mem.used'],
        from: isoAgo(30 * 24 * HOUR),
        to: isoAgo(0),
        maxPoints: 1000,
      });
      expect(month.tier).toBe('1h');

      await expect(
        core.monitor.health.series({
          serverId,
          metrics: ['cpu.busy'],
          from: isoAgo(0),
          to: isoAgo(HOUR),
          maxPoints: 10,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } });
    },
    CORE_PENDING,
  );

  test(
    'log search finds lines by terms, level, source and group, newest first, page by page; lines are stored redacted',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const found = await core.monitor.logs.search({
        serverId,
        filter: { text: 'duplicate ORDERS_reference' },
      });
      expect(found.entries.length).toBeGreaterThan(0);
      for (const entry of found.entries) {
        expect(entry.message).toContain("Duplicate entry '[redacted]'");
        expect(entry.groupId).not.toBeNull();
      }
      const groupId = found.entries[0]!.groupId!;
      const byGroup = await core.monitor.logs.search({ serverId, filter: { groupId } });
      expect(byGroup.entries.every((entry) => entry.groupId === groupId)).toBe(true);

      const errors = await core.monitor.logs.search({
        serverId,
        filter: { minLevel: 4, sourceIds: ['nginx-error'] },
      });
      expect(errors.entries.length).toBeGreaterThan(0);
      expect(errors.entries.every((e) => e.level >= 4 && e.sourceId === 'nginx-error')).toBe(true);
      // Nothing from a source the login can't read.
      const all = await core.monitor.logs.search({ serverId, filter: {}, limit: 500 });
      expect(all.entries.some((entry) => entry.sourceId === 'mysql' || entry.sourceId === 'auth')).toBe(
        false,
      );

      const first = await core.monitor.logs.search({ serverId, filter: {}, limit: 20 });
      expect(first.entries).toHaveLength(20);
      const times = first.entries.map((entry) => Date.parse(entry.at));
      expect(times).toEqual([...times].sort((a, b) => b - a));
      const second = await core.monitor.logs.search({
        serverId,
        filter: {},
        limit: 20,
        cursor: first.nextCursor!,
      });
      expect(second.entries[0]?.id).not.toBe(first.entries[0]?.id);
      await expect(
        core.monitor.logs.search({ serverId, filter: {}, cursor: 'not-a-cursor' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } });
    },
    CORE_PENDING,
  );

  test(
    'a file source the user adds is read as the login; only an added source can be removed',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      await expect(
        core.monitor.logs.addSource({ serverId, path: '/proc/self/environ', kind: 'generic' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeLogPath' } });
      const added = await core.monitor.logs.addSource({
        serverId,
        path: '/home/deploy/shop/shared/storage/logs/import.log',
        kind: 'laravel',
      });
      expect(added).toMatchObject({ origin: 'file', root: false, available: true, label: 'import.log' });
      const syslog = await core.monitor.logs.addSource({
        serverId,
        path: '/var/log/syslog',
        kind: 'generic',
      });
      expect(syslog).toMatchObject({ available: false, reason: 'admGroup', root: false });

      await core.monitor.logs.setSource({ serverId, sourceId: 'journal', enabled: false });
      const sources = await core.monitor.logs.sources({ serverId });
      expect(sources.find((s) => s.id === 'journal')?.enabled).toBe(false);
      expect(sources.map((s) => s.id)).toContain(added.id);

      await core.monitor.logs.removeSource({ serverId, sourceId: added.id });
      expect((await core.monitor.logs.sources({ serverId })).map((s) => s.id)).not.toContain(added.id);
      await expect(core.monitor.logs.removeSource({ serverId, sourceId: 'laravel' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notRemovable' },
      });
      await expect(core.monitor.logs.removeSource({ serverId, sourceId: 'nope' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    CORE_PENDING,
  );

  test(
    'error groups across servers and per server; resolving one broadcasts the change',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const web1 = await watchedId(core, 'web-1');
      const all = await core.monitor.errors.list({});
      expect(new Set(all.groups.map((g) => g.serverId)).size).toBe(2);
      const lastSeen = all.groups.map((g) => Date.parse(g.lastSeen));
      expect(lastSeen).toEqual([...lastSeen].sort((a, b) => b - a));

      const open = await core.monitor.errors.list({ serverId: web1, status: 'open', sort: 'count' });
      expect(open.groups.map((g) => g.title)).toEqual([
        "QueryException: Duplicate entry for key 'orders_reference_unique'",
        'upstream timed out while reading response header',
        'ErrorException: Undefined array key "vat_rate"',
        'RedisException: Connection refused',
      ]);
      const top = open.groups[0]!;
      expect(top).toMatchObject({ count: 1284, culprit: 'CheckoutController@store' });
      expect(top.regressedAt).not.toBeNull();
      expect(top.hourly).toHaveLength(24);

      const group = await core.monitor.errors.get({ groupId: top.groupId });
      expect(group.sample.message).toContain('[redacted]');
      expect(group.lastRelease).toBe('e5e7219');

      const changed = eventWhere(core, 'monitor.errors.changed', (p) =>
        p.groups.some((g) => g.groupId === top.groupId && g.status === 'resolved'),
      );
      await core.monitor.errors.setStatus({ groupId: top.groupId, status: 'resolved' });
      await changed;
      await expect(core.monitor.errors.get({ groupId: 'grp_none' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    SLOW,
  );

  test(
    'alerts newest first, by state; a snooze is broadcast and must end in the future',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const firing = await core.monitor.alerts.list({ state: 'firing' });
      expect(firing.alerts.map((a) => a.title).sort()).toEqual([
        '4 security updates waiting up to 5 days',
        'Reboot needed for kernel 6.8.0-49',
        'shop-queue is down',
      ]);
      const all = await core.monitor.alerts.list({});
      const changedAt = all.alerts.map((a) => Date.parse(a.changedAt));
      expect(changedAt).toEqual([...changedAt].sort((a, b) => b - a));
      expect(all.alerts.some((a) => a.state === 'resolved')).toBe(true);

      const queue = firing.alerts.find((a) => a.ruleId === 'serviceDown')!;
      expect(queue).toMatchObject({
        severity: 'critical',
        subject: 'shop-queue',
        muted: false,
        sentByWatcher: null,
      });
      await expect(
        core.monitor.alerts.snooze({ alertId: queue.alertId, until: isoAgo(HOUR) }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } });
      const snoozed = eventWhere(core, 'monitor.alert.changed', (p) => p.alert.alertId === queue.alertId);
      const until = new Date(Date.now() + HOUR).toISOString();
      await core.monitor.alerts.snooze({ alertId: queue.alertId, until });
      expect((await snoozed).alert).toMatchObject({ state: 'snoozed', snoozedUntil: until });
      await expect(core.monitor.alerts.snooze({ alertId: 'alr_none', until })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    CORE_PENDING,
  );

  test(
    'muting keeps the alerts, marks them muted and broadcasts it; null unmutes',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const server = eventWhere(core, 'monitor.server.changed', (p) => p.server.serverId === serverId);
      const changes = await eventsDuring(core, 'monitor.alert.changed', 200, () =>
        core.monitor.servers.mute({ serverId, until: 'forever' }),
      );
      expect(changes.map((c) => c.alert.muted)).toEqual([true, true, true]);
      expect((await server).server.mutedUntil).toBe('forever');
      expect((await core.monitor.alerts.list({ serverId })).alerts.every((a) => a.muted)).toBe(true);
      await core.monitor.servers.mute({ serverId, until: null });
      expect((await core.monitor.alerts.list({ serverId })).alerts.some((a) => a.muted)).toBe(false);
      await expect(core.monitor.servers.mute({ serverId, until: isoAgo(HOUR) })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'invalidRange' },
      });
    },
    SLOW,
  );

  test(
    'watching starts with a first check: checking, then the server’s state, its alerts and a notification',
    async (ctx) => {
      const { core } = monitorWindows(ctx, 'monitor-empty');
      const { watched, available } = await core.monitor.servers.list({});
      expect(watched).toEqual([]);
      expect(available.map((s) => s.name).sort()).toEqual(
        expect.arrayContaining(['db-1', 'staging-1', 'web-1']),
      );
      const web1 = available.find((s) => s.name === 'web-1')!.serverId;

      const alerts = eventsDuring(core, 'monitor.alert.changed', 4500);
      const notified = eventWhere(
        core,
        'notification.posted',
        (p) => p.notification.applet === 'monitor',
        6000,
      );
      const ready = eventWhere(core, 'monitor.server.changed', (p) => p.server.state !== 'checking', 6000);
      const first = await core.monitor.servers.watch({ serverId: web1 });
      expect(first).toMatchObject({ state: 'checking', os: null, latest: { cpuPct: null } });
      await expect(core.monitor.updates.get({ serverId: web1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });

      expect((await ready).server).toMatchObject({ state: 'attention', counts: { securityUpdates: 4 } });
      expect((await alerts).map((a) => a.alert.title).sort()).toEqual([
        '4 security updates waiting up to 5 days',
        'Reboot needed for kernel 6.8.0-49',
      ]);
      expect((await notified).notification.title).toBe('web-1 · The first check found 2 things to look at');
      // Watching again is the same record.
      expect(await core.monitor.servers.watch({ serverId: web1 })).toMatchObject({ serverId: web1 });
    },
    SLOW,
  );

  test(
    'one machine is watched once: another record of it is refused, and can be its login instead',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const web1 = await watchedId(core, 'web-1');
      const { available } = await core.monitor.servers.list({});
      const root = available.find((s) => s.name === 'web-1 (root)')!.serverId;
      await expect(core.monitor.servers.watch({ serverId: root })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'sameMachineWatched', serverId: web1 },
      });
      const asRoot = await core.monitor.servers.setLogin({ serverId: web1, loginServerId: root });
      expect(asRoot.access).toMatchObject({ login: 'root', privilege: 'root', gaps: [] });
      const sources = await core.monitor.logs.sources({ serverId: web1 });
      expect(sources.every((s) => s.available)).toBe(true);

      const staging = await watchedId(core, 'staging-1');
      await expect(
        core.monitor.servers.setLogin({ serverId: web1, loginServerId: staging }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'otherMachine' },
      });
      await expect(core.monitor.servers.get({ serverId: 'no-such-server' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    CORE_PENDING,
  );

  test(
    'unwatch keeps the data unless asked, and Delete data empties the server but keeps watching it',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const staging = await watchedId(core, 'staging-1');
      await core.monitor.servers.unwatch({ serverId: staging, deleteData: false });
      const after = await core.monitor.servers.list({});
      expect(after.watched.map((s) => s.name)).not.toContain('staging-1');
      expect(after.available.map((s) => s.name)).toContain('staging-1');
      expect((await core.monitor.alerts.list({})).alerts.some((a) => a.serverId === staging)).toBe(false);
      await expect(core.monitor.services.list({ serverId: staging })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });

      const web1 = await watchedId(core, 'web-1');
      await core.monitor.servers.deleteData({ serverId: web1 });
      expect((await core.monitor.errors.list({ serverId: web1 })).groups).toEqual([]);
      expect((await core.monitor.logs.search({ serverId: web1, filter: {} })).entries).toEqual([]);
      expect((await core.monitor.alerts.list({ serverId: web1 })).alerts).toEqual([]);
      const series = await core.monitor.health.series({
        serverId: web1,
        metrics: ['cpu.busy'],
        from: isoAgo(HOUR),
        to: isoAgo(0),
        maxPoints: 60,
      });
      expect(series.series[0]?.points ?? []).toEqual([]);
      expect((await core.monitor.services.list({ serverId: web1 })).length).toBeGreaterThan(0);
      expect((await core.monitor.servers.list({})).watched.map((s) => s.name)).toContain('web-1');
    },
    CORE_PENDING,
  );

  test(
    'samples go to the windows that focus the server, live lines to the windows that follow its logs',
    async (ctx) => {
      const { core, other } = monitorWindows(ctx);
      const elsewhere = other();
      const serverId = await watchedId(core, 'web-1');
      const unseen = eventsDuring(elsewhere, 'monitor.health.sample', 1500);
      const sample = eventWhere(core, 'monitor.health.sample', (p) => p.serverId === serverId, 2000);
      await core.monitor.servers.focus({ serverId });
      const values = (await sample).values;
      expect(values.find((v) => v.metric === 'cpu.busy' && v.series === null)?.value).toBeGreaterThanOrEqual(
        0,
      );
      expect(values.filter((v) => v.metric === 'disk.used').map((v) => v.series)).toEqual(['/', '/boot']);
      expect(await unseen).toEqual([]);
      await core.monitor.servers.unfocus({ serverId });

      const lines = eventWhere(core, 'monitor.logs.appended', (p) => p.serverId === serverId, 3000);
      await core.monitor.logs.live({ serverId, on: true });
      const appended = await lines;
      expect(appended.entries.length).toBeGreaterThan(0);
      expect(appended.dropped).toBe(0);
      const newest = (await core.monitor.logs.search({ serverId, filter: {}, limit: 1 })).entries[0];
      expect(appended.entries.map((e) => e.id)).toContain(newest?.id);
      await core.monitor.logs.live({ serverId, on: false });
    },
    SLOW,
  );

  test(
    'Check now: checking, then checked again; pinning a unit lists it',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'db-1');
      const before = (await core.monitor.servers.get({ serverId })).lastCheckedAt!;
      const checking = eventWhere(core, 'monitor.server.changed', (p) => p.server.state === 'checking');
      const done = eventWhere(
        core,
        'monitor.server.changed',
        (p) => p.server.state === 'ok' && p.server.lastCheckedAt !== before,
      );
      await core.monitor.servers.check({ serverId, checks: ['cycle', 'updates'] });
      await checking;
      await done;

      await core.monitor.services.pin({ serverId, unit: 'cron.service', pinned: true });
      expect(
        (await core.monitor.services.list({ serverId })).find((s) => s.id === 'cron.service'),
      ).toMatchObject({
        pinned: true,
        watched: true,
      });
      await core.monitor.services.pin({ serverId, unit: 'cron.service', pinned: false });
      expect((await core.monitor.services.list({ serverId })).some((s) => s.id === 'cron.service')).toBe(
        false,
      );
      await core.monitor.rules.setForServer({ serverId, ruleId: 'disk', enabled: false });
    },
    SLOW,
  );

  test(
    'a server that needs the user to sign in stays so: a check never prompts',
    async (ctx) => {
      const { core } = monitorWindows(ctx, 'monitor-sign-in');
      const serverId = await watchedId(core, 'web-1');
      expect((await core.monitor.servers.get({ serverId })).state).toBe('needsSignIn');
      const changed = eventWhere(core, 'monitor.server.changed', (p) => p.server.serverId === serverId);
      await core.monitor.servers.check({ serverId });
      expect((await changed).server).toMatchObject({ state: 'needsSignIn', lastError: 'SSH_AUTH_FAILED' });
      // What it read before still shows.
      expect((await core.monitor.updates.get({ serverId })).pending.length).toBeGreaterThan(0);
    },
    CORE_PENDING,
  );

  test(
    'the first-check scenario: web-1 checking with nothing read, then read',
    async (ctx) => {
      const { core } = monitorWindows(ctx, 'monitor-first-check');
      const [web1] = (await core.monitor.servers.list({})).watched;
      expect(web1).toMatchObject({ name: 'web-1', state: 'checking', lastCheckedAt: null, kernel: null });
      expect(await core.monitor.services.list({ serverId: web1!.serverId })).toEqual([]);
      const ready = await eventWhere(
        core,
        'monitor.server.changed',
        (p) => p.server.state !== 'checking',
        6000,
      );
      expect(ready.server.state).toBe('attention');
    },
    SLOW,
  );
});
