import {
  suiteError,
  type MonitorAccess,
  type MonitorErrorGroup,
  type MonitorErrorGroupSummary,
  type MonitorLogSource,
  type MonitorRefusal,
  type MonitorScanTarget,
  type MonitorServerDetail,
  type MonitorService,
  type MonitorServerState,
  type MonitoredServer,
  type Server,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import type { Machine, SourceDef } from './machines';
import { countsOf, findingsOf, type Target } from './security';
import { monitorStore, type MonitorStore, type Watched } from './store';

// The monitor mock's records as monitor.* answers them (monitor applet design §4.13): the overview's state comes from
// what the checks found (§5.2), and what a source can be read with comes from the login (§4.2, MON-18).

/** NOT_FOUND for an id this mock doesn't watch or hold, as the core answers for an unwatched one. */
export function notFound(
  what: 'server' | 'error group' | 'alert' | 'log source' | 'scan' | 'finding',
  id: string,
): never {
  throw suiteError('NOT_FOUND', `No watched ${what} ${id}`);
}

/** The watched record and its saved Server; NOT_FOUND when either is gone. */
export function watchedOf(mock: MockState, serverId: string): { watched: Watched; server: Server } {
  const watched = monitorStore(mock).watched.get(serverId);
  const server = mock.savedServers.get(serverId);
  if (!watched || !server) return notFound('server', serverId);
  return { watched, server };
}

/** A scan's target: a watched server, or a Project this mock holds; NOT_FOUND otherwise. */
export function targetOf(mock: MockState, target: MonitorScanTarget): Target {
  if ('serverId' in target) return { kind: 'server', watched: watchedOf(mock, target.serverId).watched };
  if (!mock.projectRecords.has(target.projectId))
    throw suiteError('NOT_FOUND', `No Project ${target.projectId}`);
  return { kind: 'project', projectId: target.projectId };
}

/** Every target with findings: the watched servers, then the Projects. */
export function allTargets(mock: MockState): Target[] {
  return [
    ...[...monitorStore(mock).watched.values()].map((watched): Target => ({ kind: 'server', watched })),
    ...[...mock.projectRecords.keys()].map((projectId): Target => ({ kind: 'project', projectId })),
  ];
}

/** What a login can read there: root reads everything; another login what its groups and sudo allow (§4.2). */
export function accessOf(machine: Machine, login: Server): MonitorAccess {
  if (login.user === 'root')
    return {
      login: login.user,
      privilege: 'root',
      groups: { adm: true, systemdJournal: true },
      helper: false,
      gaps: [],
      appUser: false,
    };
  const { privilege, adm, journal, appUser } = machine.deployAccess;
  const blocked =
    privilege === 'sudo' ? [] : machine.sources.filter((source) => source.needs === 'adm' && !adm);
  return {
    login: login.user,
    privilege,
    groups: { adm, systemdJournal: journal },
    helper: false,
    gaps: blocked.length === 0 ? [] : [{ gap: 'admGroup', affects: blocked.map((source) => source.id) }],
    appUser,
  };
}

/** A machine's source as this login reads it. */
export function sourceFor(
  def: SourceDef,
  access: MonitorAccess,
  lastReadAt: string | null,
): MonitorLogSource {
  const blocked =
    def.needs === 'adm' && !access.groups.adm && access.privilege !== 'root' && access.privilege !== 'sudo';
  return {
    id: def.id,
    kind: def.kind,
    origin: def.origin,
    label: def.label,
    locator: def.locator,
    enabled: true,
    root: def.needs === 'adm' && access.privilege === 'sudo' && !access.groups.adm,
    available: !blocked,
    reason: blocked ? 'admGroup' : null,
    lastReadAt: blocked ? null : lastReadAt,
    skippedBytes: 0,
    maskedBy: def.maskedBy,
  };
}

/** The login record: its own unless setLogin picked another of the same machine. */
export function loginOf(mock: MockState, watched: Watched): Server {
  return mock.savedServers.get(watched.loginServerId) ?? mock.savedServers.get(watched.serverId)!;
}

/** Firing alerts of the server, the ones the overview counts. */
const firing = (store: MonitorStore, serverId: string) =>
  [...store.alerts.values()].filter((alert) => alert.serverId === serverId && alert.state === 'firing');

/** The overview's state (§5.2): a check's own state first, else problems before things to look at. */
function stateOf(store: MonitorStore, watched: Watched): MonitorServerState {
  if (watched.status !== null) return watched.status;
  const alerts = firing(store, watched.serverId);
  const down = watched.read?.services.filter((s) => s.watched && s.state === 'failed').length ?? 0;
  if (down > 0 || alerts.some((alert) => alert.severity === 'critical')) return 'problem';
  if (alerts.length > 0 || watched.read?.updates.kernel.rebootRequired) return 'attention';
  return 'ok';
}

/** The last 24 hours of errors: every group's hourly counts. */
const errors24h = (watched: Watched): number =>
  [...(watched.read?.groups.values() ?? [])].reduce(
    (sum, group) => sum + group.hourly.reduce((a, b) => a + b, 0),
    0,
  );

function vulnsCount(mock: MockState, watched: Watched) {
  const { critical, high } = countsOf(findingsOf(mock, { kind: 'server', watched }));
  return { critical, high };
}

export function monitoredServer(mock: MockState, watched: Watched, server: Server): MonitoredServer {
  const store = monitorStore(mock);
  const { read, machine } = watched;
  const links = mock.projectLinks
    .filter((link) => link.applet === 'shared' && link.kind === 'server' && link.targetId === server.id)
    .map((link) => ({ projectId: link.projectId, environmentKey: link.environmentKey }));
  return {
    serverId: server.id,
    name: server.name,
    host: server.host,
    environment: server.environment,
    links,
    state: stateOf(store, watched),
    lastCheckedAt: watched.lastCheckedAt,
    lastError: watched.lastError,
    mutedUntil: watched.mutedUntil,
    os: read === null ? null : machine.os,
    kernel: read === null ? null : read.updates.kernel.running,
    uptimeSeconds:
      read === null ? null : Math.max(0, Math.round((mock.now().getTime() - read.bootedAt) / 1000)),
    latest: read?.latest ?? { cpuPct: null, memPct: null, diskPctMax: null, load1: null },
    counts: {
      alerts: firing(store, server.id).length,
      servicesDown: read?.services.filter((s) => s.watched && s.state === 'failed').length ?? 0,
      errors24h: errors24h(watched),
      securityUpdates: read?.updates.pending.filter((update) => update.security).length ?? 0,
      rebootRequired: read?.updates.kernel.rebootRequired ?? false,
      // Phase 2: the open critical and high findings, while vulnerability data is on (MON-20).
      ...(mock.settings['monitor.vulnerabilityData'] && read !== null
        ? { vulns: vulnsCount(mock, watched) }
        : {}),
    },
    access: accessOf(machine, loginOf(mock, watched)),
  };
}

export function serverDetail(mock: MockState, watched: Watched, server: Server): MonitorServerDetail {
  const { read, machine } = watched;
  return {
    ...monitoredServer(mock, watched, server),
    facts:
      read === null
        ? { cores: 0, memoryBytes: 0, virtualization: null, timeSynced: null, clockSkewSeconds: null }
        : {
            cores: machine.cores,
            memoryBytes: machine.memoryBytes,
            virtualization: machine.virtualization,
            timeSynced: true,
            clockSkewSeconds: 0,
          },
    disks: read === null ? [] : structuredClone(machine.disks),
    topProcesses: read === null ? [] : structuredClone(machine.topProcesses),
  };
}

/** A group for lists, without its sample or releases. */
export function groupSummary(group: MonitorErrorGroup): MonitorErrorGroupSummary {
  const { firstRelease, lastRelease, sample, ...summary } = group;
  void firstRelease;
  void lastRelease;
  void sample;
  return structuredClone(summary);
}

/** The saved Servers not watched yet, each with the watched record of its machine, if one is. */
export function availableServers(mock: MockState) {
  const store = monitorStore(mock);
  const watchedHost = (server: Server) =>
    [...store.watched.keys()].find(
      (id) => id !== server.id && mock.savedServers.get(id)?.host === server.host,
    ) ?? null;
  return [...mock.savedServers.values()]
    .filter((server) => !store.watched.has(server.id))
    .map((server) => ({
      serverId: server.id,
      name: server.name,
      host: server.host,
      sameMachineAs: watchedHost(server),
    }));
}

/** INVALID_INPUT with a `data.reason` from MONITOR_REFUSALS, as the core refuses. */
export function refused(reason: MonitorRefusal, message: string, serverId?: string): never {
  throw suiteError('INVALID_INPUT', message, {
    data: serverId === undefined ? { reason } : { reason, serverId },
  });
}

/** A time from a request; INVALID_INPUT invalidRange when it isn't one. */
export function timeOf(value: string): number {
  const at = Date.parse(value);
  return Number.isNaN(at) ? refused('invalidRange', `${value} isn't a time`) : at;
}

/** One page of `items` from an opaque cursor (`o:<offset>`); the next page's cursor, or null at the end. */
export function pageOf<T>(items: readonly T[], cursor: string | undefined, limit: number) {
  const offset = cursor === undefined ? 0 : Number(/^o:(\d{1,9})$/.exec(cursor)?.[1] ?? Number.NaN);
  if (Number.isNaN(offset) || offset > items.length)
    refused('invalidRange', "This cursor isn't one of this list's");
  const page = items.slice(offset, offset + limit);
  return { page, nextCursor: offset + limit < items.length ? `o:${offset + limit}` : null };
}

/** The services the checks read, with the user's pins: a pinned unit is listed even before a check has seen it. */
export function servicesOf(watched: Watched): MonitorService[] {
  const read = (watched.read?.services ?? []).map((service) => {
    const pinned = watched.pins.get(service.id);
    return pinned === undefined
      ? structuredClone(service)
      : { ...structuredClone(service), pinned, watched: service.watched || pinned };
  });
  for (const [unit, pinned] of watched.pins)
    if (pinned && !read.some((service) => service.id === unit))
      read.push({
        id: unit,
        kind: unit.endsWith('.timer') ? 'timer' : 'systemd',
        name: unit.replace(/\.[a-z]+$/, ''),
        state: 'unknown',
        since: null,
        restarts: null,
        memoryBytes: null,
        lastResult: null,
        pinned: true,
        watched: true,
        logSourceIds: [],
      });
  return read;
}

/** The sources the checks found, then the ones the user added. */
export function sourcesOf(watched: Watched): MonitorLogSource[] {
  return structuredClone([...(watched.read?.sources ?? []), ...watched.addedSources]);
}
