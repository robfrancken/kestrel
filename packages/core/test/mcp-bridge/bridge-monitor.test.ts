import {
  McpMonitorLogPageSchema,
  McpMonitorServerSchema,
  type MonitorAlert,
  type MonitorErrorGroupSummary,
  type MonitoredServer,
  type MonitorLogEntry,
  type MonitorLogSource,
} from '@suite/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { logCursor } from '#core/applets/monitor/api';
import monitorLend, { projectMonitor, type MonitorReads } from '#core/applets/monitor/mcp';
import { mcpSources } from '#core/mcp-bridge/applets';
import { monitorHandlers } from '#core/mcp-bridge/monitor/records';
import { agent, project, useBridge, type BridgeFixture } from './harness';

// Server observability (WP 16.25): the monitor's records for coding agents. They are invisible until the user turns
// `mcp.monitor` on, scoped to the watched Servers linked to the agent's Project, and read-only: allow-listed fields of
// what the app shows, never a host, login, access, path or log source. The monitor's reads are a stand-in here; what
// the monitor lends (applets/monitor/mcp.ts), the bridge, its gate and its activity log are the core's own.

const ENVIRONMENTS = [
  { key: 'staging', name: 'Staging', tag: 'staging' as const },
  { key: 'production', name: 'Production', tag: 'production' as const },
];
const AT = '2026-11-14T12:00:00.000Z';
const minutes = (n: number) => new Date(Date.parse(AT) + n * 60_000).toISOString();

function server(serverId: string, links: MonitoredServer['links']): MonitoredServer {
  return {
    serverId,
    name: `${serverId}.internal`,
    host: '203.0.113.7',
    environment: 'production',
    links,
    state: 'attention',
    lastCheckedAt: AT,
    lastError: null,
    mutedUntil: null,
    os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
    kernel: '6.8.0-48-generic',
    uptimeSeconds: 1000,
    latest: { cpuPct: 12, memPct: 40, diskPctMax: 71, load1: 0.4 },
    counts: {
      alerts: 1,
      servicesDown: 0,
      errors24h: 3,
      securityUpdates: 2,
      rebootRequired: false,
      vulns: { critical: 1, high: 2 },
    },
    access: {
      login: 'deploy',
      privilege: 'sudo',
      groups: { adm: true, systemdJournal: true },
      helper: false,
      gaps: [],
      appUser: true,
    },
  };
}

const alert = (alertId: string, serverId: string, opened: number): MonitorAlert => ({
  alertId,
  serverId,
  ruleId: 'serviceDown',
  subject: 'php8.3-fpm.service',
  severity: 'high',
  state: 'firing',
  title: 'php8.3-fpm.service is down',
  body: 'It failed in 2 checks in a row.',
  openedAt: minutes(opened),
  changedAt: minutes(opened),
  resolvedAt: null,
  snoozedUntil: null,
  muted: false,
  sentByWatcher: { at: minutes(opened), via: 'webhook' },
});

const group = (
  groupId: string,
  serverId: string,
  count: number,
  lastSeen: number,
): MonitorErrorGroupSummary => ({
  groupId,
  serverId,
  kind: 'laravel',
  level: 4,
  title: 'SQLSTATE[HY000] [2002] Connection refused',
  culprit: 'app/Jobs/SyncOrders.php',
  count,
  hourly: [count],
  firstSeen: AT,
  lastSeen: minutes(lastSeen),
  status: 'open',
  regressedAt: null,
});

const entry = (id: number, sourceId = 'laravel', detail: string | null = null): MonitorLogEntry => ({
  id: String(id),
  at: minutes(-id),
  approx: false,
  sourceId,
  level: 4,
  message: `production.ERROR: Connection refused (${id})`,
  detail,
  groupId: 'g1',
  release: '20261114120000',
});

const source = (id: string, kind: MonitorLogSource['kind']): MonitorLogSource => ({
  id,
  kind,
  origin: 'file',
  label: id,
  locator: `/var/www/shop/storage/logs/${id}.log`,
  enabled: true,
  root: false,
  available: true,
  reason: null,
  lastReadAt: AT,
  skippedBytes: 0,
  maskedBy: 'env',
});

/** What the stand-in was asked, and its records. */
interface Monitor {
  servers: MonitoredServer[];
  alerts: MonitorAlert[];
  groups: MonitorErrorGroupSummary[];
  entries: MonitorLogEntry[];
  asked: unknown[];
}

let monitor: Monitor;

const reads: MonitorReads = {
  list: () => ({ watched: monitor.servers, available: [] }),
  alerts: (params) => {
    monitor.asked.push(['alerts', params]);
    return { alerts: monitor.alerts.filter((one) => one.serverId === params.serverId), nextCursor: null };
  },
  errors: (params) => {
    monitor.asked.push(['errors', params]);
    return { groups: monitor.groups.filter((one) => one.serverId === params.serverId), nextCursor: null };
  },
  search: (params) => {
    monitor.asked.push(['search', params]);
    return { entries: monitor.entries.slice(0, params.limit), nextCursor: 'next-page' };
  },
  sources: () => [source('laravel', 'laravel'), source('nginx-error', 'nginxError')],
};

async function setUp(f: BridgeFixture, { on = true } = {}) {
  await f.app.mcp.setEnabled({ enabled: true });
  if (on) await f.app.settings.set({ key: 'mcp.monitor', value: true });
  const shop = await project(f, 'shop', ENVIRONMENTS);
  const other = await project(f, 'other', ENVIRONMENTS);
  monitor.servers = [
    server('web-1', [{ projectId: shop.id, environmentKey: 'production' }]),
    server('web-2', [{ projectId: other.id, environmentKey: 'production' }]),
    server('web-3', []),
    server('web-4', [
      { projectId: other.id, environmentKey: 'staging' },
      { projectId: shop.id, environmentKey: 'staging' },
    ]),
  ];
  return { shop, inShop: () => agent(f, { root: shop.root }) };
}

const MONITOR_TOOLS = [
  'monitor_list_servers',
  'monitor_list_alerts',
  'monitor_list_error_groups',
  'monitor_search_logs',
];
const notFound = { code: 'NOT_FOUND', message: 'No server with that id is available to agents' };

describe('bridge.monitor', () => {
  const f = useBridge({
    handlers: monitorHandlers((_services, projectId) => projectMonitor(reads, projectId)),
  });
  beforeEach(() => {
    monitor = { servers: [], alerts: [], groups: [], entries: [], asked: [] };
  });

  it('invisible while mcp.monitor is off, and refused again once it is turned off', async () => {
    const { inShop } = await setUp(f, { on: false });
    const a = await inShop();
    for (const tool of MONITOR_TOOLS) expect(a.tools).not.toContain(tool);
    const off = { code: 'INVALID_INPUT', data: { reason: 'sourceOff' } };
    await expect(a.bridge.bridge.monitor.servers()).rejects.toMatchObject(off);
    await expect(a.bridge.bridge.monitor.alerts({})).rejects.toMatchObject(off);
    await expect(a.bridge.bridge.monitor.errorGroups({})).rejects.toMatchObject(off);
    await expect(a.bridge.bridge.monitor.logs({ serverId: 'web-1' })).rejects.toMatchObject(off);
    expect(monitor.asked).toEqual([]);

    await f.app.settings.set({ key: 'mcp.monitor', value: true });
    expect((await a.bridge.bridge.monitor.servers()).map((one) => one.serverId)).toEqual(['web-1', 'web-4']);
    expect((await inShop()).tools).toEqual(expect.arrayContaining(MONITOR_TOOLS));

    await f.app.settings.set({ key: 'mcp.monitor', value: false });
    await expect(a.bridge.bridge.monitor.servers()).rejects.toMatchObject(off);
  });

  it('only the watched Servers linked to the agent’s Project, by allow-listed fields', async () => {
    const { inShop } = await setUp(f);
    const a = await inShop();
    const servers = await a.bridge.bridge.monitor.servers();
    expect(servers[1]).toEqual({
      serverId: 'web-4',
      name: 'web-4.internal',
      environments: ['staging'],
      state: 'attention',
      lastCheckedAt: AT,
      lastError: null,
      os: 'Ubuntu 24.04.1 LTS',
      kernel: '6.8.0-48-generic',
      uptimeSeconds: 1000,
      latest: { cpuPct: 12, memPct: 40, diskPctMax: 71, load1: 0.4 },
      counts: { alerts: 1, servicesDown: 0, errors24h: 3, securityUpdates: 2, rebootRequired: false },
    });
    for (const one of servers) expect(McpMonitorServerSchema.parse(one)).toEqual(one);
    expect(JSON.stringify(servers)).not.toMatch(/203\.0\.113\.7|deploy|sudo/);

    // Another Project's Server, one linked to none and one nobody has: one answer, and nothing read.
    for (const serverId of ['web-2', 'web-3', 'nowhere']) {
      await expect(a.bridge.bridge.monitor.alerts({ serverId })).rejects.toMatchObject(notFound);
      await expect(a.bridge.bridge.monitor.errorGroups({ serverId })).rejects.toMatchObject(notFound);
      await expect(a.bridge.bridge.monitor.logs({ serverId })).rejects.toMatchObject(notFound);
    }
    expect(monitor.asked).toEqual([]);

    // An agent in no Project isn't listed the tools, and sees no Server.
    const outside = await agent(f, { root: null });
    for (const tool of MONITOR_TOOLS) expect(outside.tools).not.toContain(tool);
    await expect(outside.bridge.bridge.monitor.servers()).resolves.toEqual([]);
    await expect(outside.bridge.bridge.monitor.alerts({})).resolves.toEqual([]);
    await expect(outside.bridge.bridge.monitor.logs({ serverId: 'web-1' })).rejects.toMatchObject(notFound);
  });

  it('alerts and error groups across the Project’s Servers, in order, at most the limit', async () => {
    const { inShop } = await setUp(f);
    monitor.alerts = [
      alert('a1', 'web-1', 1),
      alert('a2', 'web-2', 5),
      alert('a3', 'web-4', 3),
      alert('a4', 'web-1', 4),
    ];
    monitor.groups = [group('g1', 'web-1', 5, 1), group('g2', 'web-4', 9, 0), group('g3', 'web-2', 99, 9)];
    const a = await inShop();

    const alerts = await a.bridge.bridge.monitor.alerts({ state: 'firing' });
    expect(alerts.map((one) => one.alertId)).toEqual(['a4', 'a3', 'a1']);
    expect(alerts[0]).toEqual({
      alertId: 'a4',
      serverId: 'web-1',
      ruleId: 'serviceDown',
      subject: 'php8.3-fpm.service',
      severity: 'high',
      state: 'firing',
      title: 'php8.3-fpm.service is down',
      body: 'It failed in 2 checks in a row.',
      openedAt: minutes(4),
      resolvedAt: null,
    });
    expect((await a.bridge.bridge.monitor.alerts({ limit: 1 })).map((one) => one.alertId)).toEqual(['a4']);
    expect((await a.bridge.bridge.monitor.alerts({ serverId: 'web-4' })).map((one) => one.alertId)).toEqual([
      'a3',
    ]);

    expect((await a.bridge.bridge.monitor.errorGroups({})).map((one) => one.groupId)).toEqual(['g1', 'g2']);
    const byCount = await a.bridge.bridge.monitor.errorGroups({ sort: 'count', status: 'open' });
    expect(byCount.map((one) => one.groupId)).toEqual(['g2', 'g1']);
    expect(Object.keys(byCount[0]!)).not.toContain('hourly');
    expect(monitor.asked).toContainEqual(['errors', { serverId: 'web-4', status: 'open', sort: 'count' }]);
    expect(monitor.asked).toContainEqual(['alerts', { serverId: 'web-1', state: 'firing' }]);
  });

  it('log lines with their source’s kind; a page that would pass the bridge’s line ends early at its last line', async () => {
    const { inShop } = await setUp(f);
    monitor.entries = [entry(1), entry(2, 'nginx-error'), entry(3, 'gone')];
    const a = await inShop();

    const page = await a.bridge.bridge.monitor.logs({
      serverId: 'web-1',
      text: 'refused',
      minLevel: 3,
      limit: 3,
    });
    expect(page.entries.map((one) => one.kind)).toEqual(['laravel', 'nginxError', 'generic']);
    expect(page.entries[0]).toEqual({
      at: minutes(-1),
      approx: false,
      level: 4,
      message: 'production.ERROR: Connection refused (1)',
      detail: null,
      groupId: 'g1',
      release: '20261114120000',
      kind: 'laravel',
    });
    expect(page).toMatchObject({ nextCursor: 'next-page', truncated: false });
    expect(monitor.asked).toContainEqual([
      'search',
      {
        serverId: 'web-1',
        filter: { text: 'refused', minLevel: 3 },
        cursor: undefined,
        limit: 3,
      },
    ]);

    // 100 lines of 32 KB pass 2 MiB.
    monitor.entries = Array.from({ length: 100 }, (_, n) => entry(n + 1, 'laravel', 'x'.repeat(32_000)));
    const cut = await a.bridge.bridge.monitor.logs({ serverId: 'web-1', limit: 100 });
    expect(cut.truncated).toBe(true);
    expect(cut.entries.length).toBeGreaterThan(50);
    expect(cut.entries.length).toBeLessThan(100);
    expect(cut.nextCursor).toBe(logCursor(monitor.entries[cut.entries.length - 1]!));
    expect(McpMonitorLogPageSchema.parse(cut)).toEqual(cut);
  });

  it('each call is in the activity log, naming the Server once the agent may see it', async () => {
    const { inShop } = await setUp(f);
    const a = await inShop();
    await a.bridge.bridge.monitor.servers();
    await a.bridge.bridge.monitor.alerts({ serverId: 'web-1' });
    await a.bridge.bridge.monitor.errorGroups({});
    await a.bridge.bridge.monitor.logs({ serverId: 'web-4' });
    await expect(a.bridge.bridge.monitor.logs({ serverId: 'web-2' })).rejects.toMatchObject(notFound);
    await f.app.settings.set({ key: 'mcp.monitor', value: false });
    await expect(a.bridge.bridge.monitor.alerts({ serverId: 'web-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });

    const entries = (await f.app.mcp.activity.list({})).filter((one) => one.tool.startsWith('monitor_'));
    expect(entries.map(({ tool, target, status, reason }) => [tool, target, status, reason])).toEqual([
      ['monitor_list_servers', null, 'ok', null],
      ['monitor_list_alerts', 'web-1.internal', 'ok', null],
      ['monitor_list_error_groups', null, 'ok', null],
      ['monitor_search_logs', 'web-4.internal', 'ok', null],
      ['monitor_search_logs', null, 'error', 'NOT_FOUND'],
      ['monitor_list_alerts', null, 'refused', 'sourceOff'],
    ]);
  });

  it('is lent by the monitor applet, which the bridge finds by its file name', () => {
    expect(mcpSources().monitor).toBe(monitorLend.monitor);
  });
});
