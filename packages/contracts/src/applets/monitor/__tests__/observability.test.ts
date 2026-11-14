import { describe, expect, it } from 'vitest';

import {
  HANDOFF_CATALOGUE,
  MONITOR_METRICS,
  MONITOR_SITE_CHECKS_MAX,
  MonitorEcosystemSchema,
  MonitorProjectSectionSchema,
  MonitorRulesSchema,
  MonitorServerDetailSchema,
  MonitorSiteSchema,
  NON_PORTABLE_SETTINGS,
  SYNC_SETTING_KEYS,
  defaultMonitorRules,
  defaultSettings,
  type MonitorServerDetail,
  type MonitorSite,
} from '#contracts/index';
import { MonitorWatcherConfigSchema } from '#contracts/server-changes/watcher';

// Server observability (2.64.0): {applet.monitor}'s Later items. Site checks from the server (their project file key, their
// metrics, the list the Health tab shows), the disk-full forecast on a disk row, their three rules, the database
// hand-offs, the per-computer switch for the MCP server's monitor tools, and Red Hat's OSV ecosystem.

describe('server observability (2.64.0)', () => {
  it('adds siteDown, siteSlow and diskForecast, on by default, and fills them into rules saved before', () => {
    expect(defaultMonitorRules()).toMatchObject({
      siteDown: { enabled: true },
      siteSlow: { enabled: true, p95Ms: 2000, minutes: 15 },
      diskForecast: { enabled: true, days: 14, warnDays: 7 },
    });
    expect(MonitorRulesSchema.parse({ disk: { enabled: false, pct: 80 } }).siteDown).toEqual({
      enabled: true,
    });
    expect(
      MonitorRulesSchema.safeParse({ diskForecast: { enabled: true, days: 7, warnDays: 14 } }).success,
    ).toBe(false);
    expect(
      MonitorRulesSchema.safeParse({ diskForecast: { enabled: true, days: 31, warnDays: 7 } }).success,
    ).toBe(false);
    expect(
      MonitorRulesSchema.safeParse({ siteSlow: { enabled: true, p95Ms: 50, minutes: 15 } }).success,
    ).toBe(false);
  });

  it('records site checks as health metrics, and lists each site with its last answer', () => {
    expect(MONITOR_METRICS).toEqual(expect.arrayContaining(['site.status', 'site.ms']));
    const site: MonitorSite = {
      name: 'shop.example.com',
      path: '/health',
      tls: true,
      port: 443,
      expect: 204,
      status: 204,
      ms: 85,
      p95Ms: 140,
      state: 'up',
      checkedAt: '2026-11-14T10:00:00.000Z',
      projectId: 'p1',
    };
    expect(MonitorSiteSchema.parse(site)).toEqual(site);
    // Nothing answered: status 0.
    expect(MonitorSiteSchema.safeParse({ ...site, status: 0, state: 'down' }).success).toBe(true);
    for (const name of ['-shop.example.com', 'shop example.com', 'shop.example.com;id', '_'])
      expect(MonitorSiteSchema.safeParse({ ...site, name }).success, name).toBe(false);
  });

  it('gives the watcher the same site checks, a path of each site once, and parses a config without them', () => {
    const config = {
      rules: defaultMonitorRules(),
      units: [],
      sources: [],
      channels: { webhook: null, email: false },
      perHour: 6,
    };
    expect(MonitorWatcherConfigSchema.safeParse(config).success).toBe(true);
    const site = { name: 'shop.example.com', path: '/health', tls: true, port: 443, expect: 204 };
    expect(MonitorWatcherConfigSchema.parse({ ...config, sites: [site] }).sites).toEqual([site]);
    expect(MonitorWatcherConfigSchema.safeParse({ ...config, sites: [site, site] }).success).toBe(false);
    expect(
      MonitorWatcherConfigSchema.safeParse({ ...config, sites: [{ ...site, name: 'shop.example.com;id' }] })
        .success,
    ).toBe(false);
  });

  it('shows a disk-full forecast on a disk row, of at most 30 days, and parses a core that sends none', () => {
    const detail: MonitorServerDetail = {
      serverId: 's1',
      name: 'web-1',
      host: '203.0.113.10',
      environment: 'production',
      links: [],
      state: 'ok',
      lastCheckedAt: null,
      lastError: null,
      mutedUntil: null,
      os: null,
      kernel: null,
      uptimeSeconds: null,
      latest: { cpuPct: null, memPct: null, diskPctMax: null, load1: null },
      counts: { alerts: 0, servicesDown: 0, errors24h: 0, securityUpdates: 0, rebootRequired: false },
      access: {
        login: 'deploy',
        privilege: 'sudo',
        groups: { adm: true, systemdJournal: true },
        helper: false,
        gaps: [],
        appUser: false,
      },
      facts: { cores: 2, memoryBytes: 4e9, virtualization: null, timeSynced: null, clockSkewSeconds: null },
      disks: [{ mount: '/', type: 'ext4', sizeBytes: 8e10, usedBytes: 5e10, inodesPct: 12, fullInDays: 6 }],
      topProcesses: [],
    };
    expect(MonitorServerDetailSchema.parse(detail).disks[0]?.fullInDays).toBe(6);
    const [disk] = detail.disks;
    const before = { ...detail, disks: [{ ...disk!, fullInDays: undefined }] };
    expect(MonitorServerDetailSchema.safeParse(before).success).toBe(true);
    expect(
      MonitorServerDetailSchema.safeParse({ ...detail, disks: [{ ...disk!, fullInDays: 31 }] }).success,
    ).toBe(false);
  });

  it('takes site checks in the project file: plain paths, at most 20, each with a status it may expect', () => {
    const checks = [
      { site: 'shop.example.com', path: '/health', expect: 204 },
      { site: 'shop.example.com', path: '/' },
    ];
    expect(MonitorProjectSectionSchema.parse({ checks }).checks).toEqual(checks);
    for (const path of [
      'health',
      '/a/../etc',
      '/./x',
      '/search?q=1',
      '/a b',
      '/%2e%2e',
      `/${'a'.repeat(256)}`,
    ])
      expect(
        MonitorProjectSectionSchema.safeParse({ checks: [{ site: 'shop.example.com', path }] }).success,
        path,
      ).toBe(false);
    expect(
      MonitorProjectSectionSchema.safeParse({
        checks: [{ site: 'shop.example.com', path: '/', expect: 600 }],
      }).success,
    ).toBe(false);
    expect(
      MonitorProjectSectionSchema.safeParse({ checks: [{ site: 'shop.example.com', path: '/', run: 'id' }] })
        .success,
    ).toBe(false);
    const many = Array.from({ length: MONITOR_SITE_CHECKS_MAX + 1 }, (_, n) => ({
      site: 'a.example.com',
      path: `/${n}`,
    }));
    expect(MonitorProjectSectionSchema.safeParse({ checks: many }).success).toBe(false);
  });

  it('opens the database applet’s Server activity on the linked connection, or its empty form', () => {
    expect(HANDOFF_CATALOGUE['database.openServerActivity']).toMatchObject({
      applet: 'database',
      link: true,
      target: { applet: 'database', kind: 'connection' },
    });
    expect(HANDOFF_CATALOGUE['database.newConnection']).toMatchObject({ applet: 'database', target: null });
    expect(
      HANDOFF_CATALOGUE['database.openServerActivity']?.payload.safeParse({ sql: 'select 1' }).success,
    ).toBe(false);
  });

  it('keeps the MCP server’s monitor tools off on each computer until turned on there', () => {
    expect(defaultSettings()['mcp.monitor']).toBe(false);
    expect(NON_PORTABLE_SETTINGS).toContain('mcp.monitor');
    expect(SYNC_SETTING_KEYS).not.toContain('mcp.monitor');
  });

  it('names Red Hat’s product streams as OSV does, and nothing else', () => {
    for (const ecosystem of [
      'Red Hat:enterprise_linux:9::baseos',
      'Red Hat:enterprise_linux:9::appstream',
      'Red Hat:rhel_aus:8.4::appstream',
      'Red Hat:enterprise_linux:10.0',
      'Rocky Linux:9',
      'AlmaLinux:9',
    ])
      expect(MonitorEcosystemSchema.safeParse(ecosystem).success, ecosystem).toBe(true);
    for (const ecosystem of [
      'Red Hat',
      'Red Hat:',
      'Red Hat:enterprise_linux',
      'Red Hat:EL:9',
      'Red Hat:x:9::a/b',
    ])
      expect(MonitorEcosystemSchema.safeParse(ecosystem).success, ecosystem).toBe(false);
  });
});
