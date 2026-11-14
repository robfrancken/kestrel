import { describe, expect, it } from 'vitest';

import { CORE_EVENTS } from '#contracts/events';
import { CORE_METHODS } from '#contracts/methods';
import {
  MONITOR_EVENTS,
  MONITOR_LOG_MESSAGE_BYTES,
  MONITOR_METHODS,
  MONITOR_RULE_IDS,
  MONITOR_SWITCHABLE_RULES,
  MonitorErrorGroupSchema,
  MonitorLogEntrySchema,
  MonitorLogFilterSchema,
  MonitorLogPathSchema,
  MonitorRefusalDataSchema,
  MonitorServerDetailSchema,
  MonitorUnitSchema,
  MonitorUpdatesSchema,
  MonitoredServerSchema,
  defaultMonitorRules,
  type MonitorServerDetail,
  type MonitoredServer,
} from '../index';

// Monitor applet design §4.13 (WP 16.1): the Phase 1 namespace.

const server: MonitoredServer = {
  serverId: 's1',
  name: 'web-1',
  host: '203.0.113.10',
  environment: 'production',
  links: [{ projectId: 'p1', environmentKey: 'production' }],
  state: 'attention',
  lastCheckedAt: '2026-11-14T08:00:00.000Z',
  lastError: null,
  mutedUntil: null,
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  kernel: '6.8.0-49-generic',
  uptimeSeconds: 3_542_400,
  latest: { cpuPct: 12.5, memPct: 61, diskPctMax: 72, load1: 0.4 },
  counts: { alerts: 1, servicesDown: 0, errors24h: 3, securityUpdates: 2, rebootRequired: true },
  access: {
    login: 'deploy',
    privilege: 'none',
    groups: { adm: false, systemdJournal: true },
    helper: false,
    gaps: [{ gap: 'admGroup', affects: ['nginx-error'] }],
    appUser: true,
  },
};

describe('the monitor namespace (§4.13)', () => {
  it('spreads its methods and events into the core catalogues, each with the WP that builds it', () => {
    // Phase 2 (2.59.0): scans and the inventory in 16.10, the feeds and findings in 16.11, end of life in 16.12,
    // hardening and certificates in 16.13. Phase 3 (2.61.0): updates' plan and apply, reboots and restarts in 16.19,
    // the watcher and its channels in 16.20. Server observability (2.63.0): site checks in 16.22.
    const byNamespace: Record<string, string> = {
      feeds: '16.11',
      vulns: '16.11',
      scans: '16.10',
      inventory: '16.10',
      eol: '16.12',
      hardening: '16.13',
      certificates: '16.13',
      reboot: '16.19',
      restart: '16.19',
      watcher: '16.20',
      channels: '16.20',
      sites: '16.22',
    };
    const byMethod: Record<string, string> = {
      'monitor.updates.plan': '16.19',
      'monitor.updates.apply': '16.19',
    };
    for (const [name, spec] of Object.entries(MONITOR_METHODS)) {
      expect(name.startsWith('monitor.'), name).toBe(true);
      expect(CORE_METHODS[name as keyof typeof CORE_METHODS], name).toBe(spec);
      expect(spec.impl, name).toBe(byMethod[name] ?? byNamespace[name.split('.')[1] ?? ''] ?? '16.5');
    }
    for (const [name, spec] of Object.entries(MONITOR_EVENTS)) {
      expect(name.startsWith('monitor.'), name).toBe(true);
      expect(CORE_EVENTS[name as keyof typeof CORE_EVENTS], name).toBe(spec);
    }
    expect(Object.keys(MONITOR_METHODS)).toHaveLength(55);
  });

  it('routes samples and live lines to the windows that asked, and the rest to every window', () => {
    const routing = Object.fromEntries(
      Object.entries(MONITOR_EVENTS).map(([name, spec]) => [name, spec.routing]),
    );
    expect(routing).toEqual({
      'monitor.server.changed': 'broadcast',
      'monitor.health.sample': 'origin',
      'monitor.logs.appended': 'origin',
      'monitor.errors.changed': 'broadcast',
      'monitor.alert.changed': 'broadcast',
      'monitor.scan.changed': 'broadcast',
      'monitor.reboot.changed': 'broadcast',
    });
  });

  it('bounds every id at 256 characters', () => {
    const get = MONITOR_METHODS['monitor.servers.get'].params;
    expect(get.safeParse({ serverId: 's'.repeat(256) }).success).toBe(true);
    expect(get.safeParse({ serverId: 's'.repeat(257) }).success).toBe(false);
    expect(get.safeParse({ serverId: '' }).success).toBe(false);
  });

  it('parses a watched server and its detail', () => {
    expect(MonitoredServerSchema.parse(server)).toEqual(server);
    const detail: MonitorServerDetail = {
      ...server,
      facts: { cores: 2, memoryBytes: 4e9, virtualization: 'kvm', timeSynced: true, clockSkewSeconds: 0.2 },
      disks: [{ mount: '/', type: 'ext4', sizeBytes: 8e10, usedBytes: 5e10, inodesPct: 12 }],
      topProcesses: [{ name: 'php-fpm8.3', cpuPct: 8, memPct: 14 }],
    };
    expect(MonitorServerDetailSchema.parse(detail)).toEqual(detail);
    expect(
      MonitoredServerSchema.safeParse({ ...server, latest: { ...server.latest, cpuPct: 101 } }).success,
    ).toBe(false);
    expect(MonitoredServerSchema.safeParse({ ...server, mutedUntil: 'forever' }).success).toBe(true);
  });

  it('names needrestart too old to run safely as an access gap (2.62.0)', () => {
    const access = { ...server.access, gaps: [{ gap: 'needrestartOld' as const, affects: ['updates'] }] };
    expect(MonitoredServerSchema.parse({ ...server, access })).toMatchObject({ access });
  });

  it('adds file sources by absolute path only, with no .. segment or control character', () => {
    for (const path of ['/var/www/shop/storage/logs/worker.log', '/srv/app.log'])
      expect(MonitorLogPathSchema.safeParse(path).success, path).toBe(true);
    for (const path of ['storage/logs/x.log', '/var/log/../../etc/shadow', '/var/log/a\nb', '/'])
      expect(MonitorLogPathSchema.safeParse(path).success, path).toBe(false);
  });

  it('pins systemd units by name only', () => {
    for (const unit of ['nginx.service', 'php8.3-fpm.service', 'backup@daily.timer'])
      expect(MonitorUnitSchema.safeParse(unit).success, unit).toBe(true);
    for (const unit of ['nginx', 'nginx.service; reboot', '../x.service', '$(id).service', '-H.service', ''])
      expect(MonitorUnitSchema.safeParse(unit).success, unit).toBe(false);
  });

  it('caps a stored line and keeps control characters out of a search', () => {
    const entry = {
      id: 'e1',
      at: '2026-11-14T08:00:00.000Z',
      approx: false,
      sourceId: 'laravel',
      level: 4,
      message: 'x'.repeat(MONITOR_LOG_MESSAGE_BYTES),
      detail: null,
      groupId: 'g1',
      release: null,
    };
    expect(MonitorLogEntrySchema.safeParse(entry).success).toBe(true);
    expect(MonitorLogEntrySchema.safeParse({ ...entry, message: `${entry.message}x` }).success).toBe(false);
    expect(MonitorLogEntrySchema.safeParse({ ...entry, level: 6 }).success).toBe(false);
    expect(MonitorLogFilterSchema.safeParse({ text: 'SQLSTATE "23000"' }).success).toBe(true);
    expect(MonitorLogFilterSchema.safeParse({ text: 'a\u0000b' }).success).toBe(false);
    const search = MONITOR_METHODS['monitor.logs.search'].params;
    expect(search.safeParse({ serverId: 's1', filter: {}, limit: 500 }).success).toBe(true);
    expect(search.safeParse({ serverId: 's1', filter: {}, limit: 501 }).success).toBe(false);
  });

  it('parses an error group and the updates', () => {
    const group = {
      groupId: 'g1',
      serverId: 's1',
      kind: 'laravel',
      level: 4,
      title: 'Illuminate\\Database\\QueryException: SQLSTATE[23000]',
      culprit: 'app/Http/Controllers/OrderController.php:42',
      count: 12,
      hourly: Array.from({ length: 24 }, () => 0),
      firstSeen: '2026-11-13T08:00:00.000Z',
      lastSeen: '2026-11-14T08:00:00.000Z',
      status: 'open',
      regressedAt: null,
      firstRelease: null,
      lastRelease: null,
      sample: { at: '2026-11-14T08:00:00.000Z', sourceId: 'laravel', message: 'boom', detail: '#0 {main}' },
    };
    expect(MonitorErrorGroupSchema.safeParse(group).success).toBe(true);
    expect(
      MonitorErrorGroupSchema.safeParse({ ...group, hourly: Array.from({ length: 25 }, () => 0) }).success,
    ).toBe(false);
    const updates = {
      family: 'apt',
      checkedAt: '2026-11-14T08:00:00.000Z',
      listsUpdatedAt: null,
      pending: [
        {
          name: 'openssl',
          from: '3.0.13-0ubuntu3.4',
          to: '3.0.13-0ubuntu3.5',
          security: true,
          origin: 'noble-security',
          phased: false,
          firstSeenAt: '2026-11-10T08:00:00.000Z',
        },
      ],
      held: [],
      removals: 0,
      kernel: {
        running: '6.8.0-48-generic',
        newestInstalled: '6.8.0-49-generic',
        pending: null,
        rebootRequired: true,
        rebootPackages: ['linux-image-6.8.0-49-generic'],
        livepatch: null,
      },
      needsRestart: { checked: true, services: ['php8.3-fpm.service'] },
      unattended: { installed: true, enabled: false, lastRunAt: null, lastOutcome: null },
      copyCommand: 'sudo apt-get install --only-upgrade openssl',
    };
    expect(MonitorUpdatesSchema.safeParse(updates).success).toBe(true);
  });

  it('switches every rule per server except hostKeyChanged, which is always on', () => {
    expect([...MONITOR_SWITCHABLE_RULES].sort()).toEqual(
      MONITOR_RULE_IDS.filter((id) => id !== 'hostKeyChanged').sort(),
    );
    const set = MONITOR_METHODS['monitor.rules.setForServer'].params;
    expect(set.safeParse({ serverId: 's1', ruleId: 'disk', enabled: false }).success).toBe(true);
    expect(set.safeParse({ serverId: 's1', ruleId: 'hostKeyChanged', enabled: false }).success).toBe(false);
    expect(Object.keys(defaultMonitorRules()).sort()).toEqual([...MONITOR_SWITCHABLE_RULES].sort());
  });

  it('names a refusal with its reason, and the other record for a machine already watched', () => {
    expect(MonitorRefusalDataSchema.safeParse({ reason: 'sameMachineWatched', serverId: 's2' }).success).toBe(
      true,
    );
    expect(MonitorRefusalDataSchema.safeParse({ reason: 'nope' }).success).toBe(false);
  });
});
