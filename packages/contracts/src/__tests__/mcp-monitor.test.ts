import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  MCP_BRIDGE_METHODS,
  MCP_MONITOR_LOGS_MAX,
  MCP_TOOLS,
  McpActivitySchema,
  McpMonitorAlertSchema,
  McpMonitorErrorGroupSchema,
  McpMonitorLogPageSchema,
  McpMonitorServerSchema,
} from '../index';

// Server observability (2.68.0): the suite MCP server's read-only monitor tools and their bridge methods. Results are
// strict objects of allow-listed fields, so a host, a login, a path or a log source fails validation rather than reach
// an agent.

const at = '2026-11-14T12:00:00.000Z';

const server = {
  serverId: 's1',
  name: 'web-1',
  environments: ['production'],
  state: 'ok',
  lastCheckedAt: at,
  lastError: null,
  os: 'Ubuntu 24.04.1 LTS',
  kernel: '6.8.0-45-generic',
  uptimeSeconds: 86_400,
  latest: { cpuPct: 12, memPct: 40, diskPctMax: 71, load1: 0.4 },
  counts: { alerts: 1, servicesDown: 0, errors24h: 3, securityUpdates: 2, rebootRequired: false },
};

const alert = {
  alertId: 'a1',
  serverId: 's1',
  ruleId: 'siteDown',
  subject: 'shop.example.com/health',
  severity: 'high',
  state: 'firing',
  title: 'shop.example.com/health is down',
  body: 'It answered 503 in 2 checks in a row.',
  openedAt: at,
  resolvedAt: null,
};

const group = {
  groupId: 's1:abc',
  serverId: 's1',
  kind: 'laravel',
  level: 4,
  title: 'SQLSTATE[HY000] [2002] Connection refused',
  culprit: 'app/Jobs/SyncOrders.php',
  count: 12,
  firstSeen: at,
  lastSeen: at,
  status: 'open',
  regressedAt: null,
};

const entry = {
  at,
  approx: false,
  level: 4,
  message: 'production.ERROR: Connection refused',
  detail: null,
  groupId: 's1:abc',
  release: '20261114120000',
  kind: 'laravel',
};

describe('the monitor tools (2.68.0)', () => {
  it('lists four read-only tools, each one the activity log can name', () => {
    const tools = MCP_TOOLS.filter((tool) => tool.startsWith('monitor_'));
    expect(tools).toEqual([
      'monitor_list_servers',
      'monitor_list_alerts',
      'monitor_list_error_groups',
      'monitor_search_logs',
    ]);
    const activity = { id: '1', at, agent: 'claude-code', projectId: 'p1', target: 'web-1', status: 'ok' };
    for (const tool of tools)
      expect(McpActivitySchema.safeParse({ ...activity, tool, reason: null, ms: 3 }).success, tool).toBe(
        true,
      );
    expect(CONTRACT_VERSION).toBe('2.69.0');
  });

  it('gives a server without its host, login, access or vulnerability counts', () => {
    expect(McpMonitorServerSchema.safeParse(server).success).toBe(true);
    expect(McpMonitorServerSchema.safeParse({ ...server, host: '203.0.113.7' }).success).toBe(false);
    expect(McpMonitorServerSchema.safeParse({ ...server, access: {} }).success).toBe(false);
    expect(
      McpMonitorServerSchema.safeParse({
        ...server,
        counts: { ...server.counts, vulns: { critical: 1, high: 0 } },
      }).success,
    ).toBe(false);
    expect(
      McpMonitorServerSchema.safeParse({ ...server, latest: { ...server.latest, swapPct: 0 } }).success,
    ).toBe(false);
    expect(McpMonitorServerSchema.safeParse({ ...server, environments: ['../x'] }).success).toBe(false);
  });

  it('gives alerts and error groups by allow-listed fields only', () => {
    expect(McpMonitorAlertSchema.safeParse(alert).success).toBe(true);
    expect(McpMonitorAlertSchema.safeParse({ ...alert, muted: false }).success).toBe(false);
    expect(McpMonitorErrorGroupSchema.safeParse(group).success).toBe(true);
    expect(McpMonitorErrorGroupSchema.safeParse({ ...group, hourly: [1] }).success).toBe(false);
    expect(McpMonitorErrorGroupSchema.safeParse({ ...group, sample: {} }).success).toBe(false);
  });

  it('gives log lines with their source’s kind, never the source, at most a page of them', () => {
    const page = { entries: [entry], nextCursor: null, truncated: false };
    expect(McpMonitorLogPageSchema.safeParse(page).success).toBe(true);
    expect(
      McpMonitorLogPageSchema.safeParse({ ...page, entries: [{ ...entry, sourceId: 'f1' }] }).success,
    ).toBe(false);
    expect(McpMonitorLogPageSchema.safeParse({ entries: [entry], nextCursor: null }).success).toBe(false);
    const full = Array.from({ length: MCP_MONITOR_LOGS_MAX + 1 }, () => entry);
    expect(McpMonitorLogPageSchema.safeParse({ ...page, entries: full }).success).toBe(false);
    expect(
      McpMonitorLogPageSchema.safeParse({ ...page, entries: [{ ...entry, message: 'x'.repeat(4097) }] })
        .success,
    ).toBe(false);
  });

  it('takes strict, bounded params: one server for logs, text without control characters, times with an offset', () => {
    const logs = MCP_BRIDGE_METHODS['bridge.monitor.logs'];
    expect(logs.impl).toBe('16.25');
    expect(logs.params.safeParse({ serverId: 's1', text: 'refused', minLevel: 3, from: at }).success).toBe(
      true,
    );
    expect(logs.params.safeParse({ text: 'refused' }).success).toBe(false);
    expect(logs.params.safeParse({ serverId: 's1', text: 'a\u0000b' }).success).toBe(false);
    expect(logs.params.safeParse({ serverId: 's1', from: 'yesterday' }).success).toBe(false);
    expect(logs.params.safeParse({ serverId: 's1', limit: MCP_MONITOR_LOGS_MAX + 1 }).success).toBe(false);
    expect(logs.params.safeParse({ serverId: 's1', sourceIds: ['f1'] }).success).toBe(false);

    expect(MCP_BRIDGE_METHODS['bridge.monitor.servers'].params.safeParse(undefined).success).toBe(true);
    const alerts = MCP_BRIDGE_METHODS['bridge.monitor.alerts'].params;
    expect(alerts.safeParse({ state: 'firing', limit: 50 }).success).toBe(true);
    expect(alerts.safeParse({ limit: 51 }).success).toBe(false);
    const groups = MCP_BRIDGE_METHODS['bridge.monitor.errorGroups'].params;
    expect(groups.safeParse({ serverId: 's1', status: 'open', sort: 'count' }).success).toBe(true);
    expect(groups.safeParse({ sort: 'title' }).success).toBe(false);
    expect(groups.safeParse({ limit: 51 }).success).toBe(false);
  });
});
