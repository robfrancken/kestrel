import {
  MCP_MONITOR_SERVERS_MAX,
  suiteError,
  type McpMonitorAlert,
  type McpMonitorErrorGroup,
  type McpMonitorLogEntry,
  type McpMonitorServer,
  type MonitorAlert,
  type MonitorErrorGroupSummary,
  type MonitoredServer,
  type MonitorLogEntry,
  type MonitorLogKind,
} from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { jsonBytes } from '#core/util/utf8';
import { mcpSources } from '../applets';
import { BRIDGE_RESULT_MAX_BYTES, type BridgeCallContext, type BridgeMethodHandlers } from '../handlers';
import type { ProjectMonitor } from '../sources';

// Server observability (WP 16.25): the monitor's records for coding agents, read-only, while the user has `mcp.monitor`
// on (`wrap` refuses the call otherwise, handlers.ts). Only the watched Servers linked to the agent's Project, as the
// monitor lends them (applets/monitor/mcp.ts): an agent in no Project has none, and a Server it can't see, unknown or
// not, is one NOT_FOUND. Fields are allow-listed from what the app shows (no host, login, access, path or log source),
// and log and error text is what the log pipeline stored after redaction. No call opens a session to a Server.

/** The monitor's records of one Project. */
export type MonitorOf = (services: CoreServices, projectId: string) => ProjectMonitor;

const PAGE = 20;
const LOG_PAGE = 50;
/** Room in a log page for its own fields (the cursor is at most 512 characters). */
const LOG_PAGE_FIELDS_BYTES = 1024;

/** One answer for an unknown Server, one not watched and one the agent's Project isn't linked to. */
const noServer = () => suiteError('NOT_FOUND', 'No server with that id is available to agents');

/**
 * The agent's Project's records and the Servers a call covers: the one it names, once the agent may see it, else every
 * one it can see. An agent in no Project sees none.
 */
function covered(
  monitorOf: MonitorOf,
  { services, client, target }: Pick<BridgeCallContext, 'services' | 'client' | 'target'>,
  serverId: string | undefined,
): { monitor: ProjectMonitor | null; servers: MonitoredServer[] } {
  const project = client.info.project;
  const monitor = project === null ? null : monitorOf(services, project.id);
  const servers = monitor?.servers() ?? [];
  if (serverId === undefined) return { monitor, servers };
  const server = servers.find((one) => one.serverId === serverId);
  if (!server) throw noServer();
  target(server.name);
  return { monitor, servers: [server] };
}

const idsOf = (servers: readonly MonitoredServer[]): string[] => servers.map((server) => server.serverId);

const serverForAgent = (server: MonitoredServer, projectId: string): McpMonitorServer => ({
  serverId: server.serverId,
  name: server.name,
  environments: server.links
    .filter((link) => link.projectId === projectId)
    .map((link) => link.environmentKey),
  state: server.state,
  lastCheckedAt: server.lastCheckedAt,
  lastError: server.lastError,
  os: server.os?.pretty ?? null,
  kernel: server.kernel,
  uptimeSeconds: server.uptimeSeconds,
  latest: {
    cpuPct: server.latest.cpuPct,
    memPct: server.latest.memPct,
    diskPctMax: server.latest.diskPctMax,
    load1: server.latest.load1,
  },
  counts: {
    alerts: server.counts.alerts,
    servicesDown: server.counts.servicesDown,
    errors24h: server.counts.errors24h,
    securityUpdates: server.counts.securityUpdates,
    rebootRequired: server.counts.rebootRequired,
  },
});

const alertForAgent = (alert: MonitorAlert): McpMonitorAlert => ({
  alertId: alert.alertId,
  serverId: alert.serverId,
  ruleId: alert.ruleId,
  subject: alert.subject,
  severity: alert.severity,
  state: alert.state,
  title: alert.title,
  body: alert.body,
  openedAt: alert.openedAt,
  resolvedAt: alert.resolvedAt,
});

const groupForAgent = (group: MonitorErrorGroupSummary): McpMonitorErrorGroup => ({
  groupId: group.groupId,
  serverId: group.serverId,
  kind: group.kind,
  level: group.level,
  title: group.title,
  culprit: group.culprit,
  count: group.count,
  firstSeen: group.firstSeen,
  lastSeen: group.lastSeen,
  status: group.status,
  regressedAt: group.regressedAt,
});

const entryForAgent = (entry: MonitorLogEntry, kind: MonitorLogKind): McpMonitorLogEntry => ({
  at: entry.at,
  approx: entry.approx,
  level: entry.level,
  message: entry.message,
  detail: entry.detail,
  groupId: entry.groupId,
  release: entry.release,
  kind,
});

/** The handlers, reading through `monitorOf`: the monitor's lent records, or a test's stand-in. */
export function monitorHandlers(monitorOf: MonitorOf): BridgeMethodHandlers {
  return {
    'bridge.monitor.servers': (_params, { services, client }) => {
      const project = client.info.project;
      if (project === null) return [];
      return monitorOf(services, project.id)
        .servers()
        .slice(0, MCP_MONITOR_SERVERS_MAX)
        .map((server) => serverForAgent(server, project.id));
    },

    'bridge.monitor.alerts': ({ serverId, state, limit }, context) => {
      const { monitor, servers } = covered(monitorOf, context, serverId);
      return (monitor?.alerts({ serverIds: idsOf(servers), state, limit: limit ?? PAGE }) ?? []).map(
        alertForAgent,
      );
    },

    'bridge.monitor.errorGroups': ({ serverId, status, sort = 'lastSeen', limit }, context) => {
      const { monitor, servers } = covered(monitorOf, context, serverId);
      return (
        monitor?.errorGroups({ serverIds: idsOf(servers), status, sort, limit: limit ?? PAGE }) ?? []
      ).map(groupForAgent);
    },

    // A page ends early when its next line would pass the bridge's line, with the cursor at its last line, so the
    // agent's next call goes on from there and no line is skipped.
    'bridge.monitor.logs': ({ serverId, cursor, limit, ...filter }, context) => {
      // `covered` throws for a Server the agent can't see, so there is a monitor here.
      const monitor = covered(monitorOf, context, serverId).monitor!;
      const page = monitor.logs(serverId, { filter, cursor, limit: limit ?? LOG_PAGE });
      const entries: McpMonitorLogEntry[] = [];
      let bytes = LOG_PAGE_FIELDS_BYTES;
      let last: MonitorLogEntry | null = null;
      for (const { entry, kind } of page.lines) {
        const shown = entryForAgent(entry, kind);
        bytes += jsonBytes(shown) + 1;
        if (bytes > BRIDGE_RESULT_MAX_BYTES) break;
        entries.push(shown);
        last = entry;
      }
      const truncated = entries.length < page.lines.length;
      return {
        entries,
        nextCursor: truncated ? last && monitor.cursorAfter(last) : page.nextCursor,
        truncated,
      };
    },
  };
}

/** The monitor's records as the monitor applet lends them; UNSUPPORTED in a build without it. */
export const lentMonitor: MonitorOf = (services, projectId) => {
  const lent = mcpSources().monitor;
  if (!lent) throw suiteError('UNSUPPORTED', 'Server monitoring isn’t available in this build');
  return lent(services, projectId);
};
