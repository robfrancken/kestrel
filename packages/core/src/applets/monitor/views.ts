import {
  MONITOR_EOL_ITEMS_MAX,
  MonitorAccessSchema,
  MonitorServerDetailSchema,
  MonitorCertificatesSchema,
  MonitorHardeningSchema,
  MonitorUpdatesSchema,
  type MonitorAccess,
  type MonitorCertificates,
  type MonitorHardening,
  type MonitorEolList,
  type MonitoredServer,
  type MonitorServerDetail,
  type MonitorServerState,
  type MonitorUpdates,
  type ProjectLinkRef,
  type Server,
  type SuiteErrorCode,
} from '@suite/contracts';

import {
  EOL_VERSION,
  EolReadSchema,
  judgeProject,
  judgeServer,
  type EolData,
  type InstalledProduct,
  type ProjectRuntime,
} from '#core/eol';
import type { MonitorAlertRecord, MonitorServerRecord } from '#core/store/types';
import { diskForecasts, FORECAST_SHOWN_DAYS } from './forecast';
import { DOWN_CHECKS } from './rules';
import type { MonitorStore, ScansStore } from './store';

// Monitor applet design §4.13: the contract's records of a watched Server, built from its Server record, its row, its
// monitor.db and its live alerts. Facts are read back through the contract's schemas: one that doesn't parse reads as
// not known yet.

/** What the scheduler knows that the store doesn't. `stopped`: background checks wait for a window. */
export interface RuntimeStatus {
  checked: boolean;
  lastCheckedAt: number | null;
  lastError: SuiteErrorCode | null;
  stopped: 'needsSignIn' | 'hostKeyChanged' | null;
  unreachable: boolean;
}

const NO_ACCESS = (login: string): MonitorAccess => ({
  login,
  privilege: 'none',
  groups: { adm: false, systemdJournal: false },
  helper: false,
  gaps: [],
  appUser: false,
});

const HealthFactSchema = MonitorServerDetailSchema.pick({
  facts: true,
  disks: true,
  topProcesses: true,
  latest: true,
})
  .extend({
    kernel: MonitorServerDetailSchema.shape.kernel,
    uptimeSeconds: MonitorServerDetailSchema.shape.uptimeSeconds,
  })
  .partial();
const OsFactSchema = MonitorServerDetailSchema.shape.os;

function stateOf(status: RuntimeStatus, alerts: readonly MonitorAlertRecord[]): MonitorServerState {
  if (status.stopped) return status.stopped;
  if (!status.checked) return 'checking';
  if (status.unreachable) return 'unreachable';
  if (alerts.some((a) => a.state !== 'resolved' && (a.severity === 'critical' || a.severity === 'high')))
    return 'problem';
  if (alerts.some((a) => a.state !== 'resolved')) return 'attention';
  return 'ok';
}

export function serverView(input: {
  server: Server;
  row: MonitorServerRecord;
  store: MonitorStore;
  status: RuntimeStatus;
  alerts: readonly MonitorAlertRecord[];
  links: readonly ProjectLinkRef[];
  now: number;
}): MonitoredServer {
  const { server, row, store, status, alerts, links, now } = input;
  const access = MonitorAccessSchema.omit({ helper: true }).safeParse(store.fact('access')?.value);
  // The read helper is the access read's own object (AccessRead.helper); a window sees whether there is one.
  const helper = (store.fact('access')?.value as { helper?: unknown } | undefined)?.helper;
  const os = OsFactSchema.safeParse(
    (store.fact('access')?.value as { os?: unknown } | undefined)?.os ?? null,
  );
  const health = HealthFactSchema.safeParse(store.fact('health')?.value ?? {});
  const updates = MonitorUpdatesSchema.partial().safeParse(store.fact('updates')?.value ?? {});
  const h = health.success ? health.data : {};
  return {
    serverId: server.id,
    name: server.name,
    host: server.host,
    environment: server.environment,
    links: links.map((l) => ({ projectId: l.projectId, environmentKey: l.environmentKey })),
    state: stateOf(status, alerts),
    lastCheckedAt: status.lastCheckedAt === null ? null : new Date(status.lastCheckedAt).toISOString(),
    lastError: status.lastError,
    mutedUntil: row.mutedUntil,
    os: os.success ? os.data : null,
    kernel: h.kernel ?? null,
    uptimeSeconds: h.uptimeSeconds ?? null,
    latest: h.latest ?? { cpuPct: null, memPct: null, diskPctMax: null, load1: null },
    counts: {
      alerts: alerts.filter((a) => a.state !== 'resolved').length,
      servicesDown: store.services().filter((s) => s.watched && s.downChecks >= DOWN_CHECKS).length,
      errors24h: store.errorRate(now).day,
      securityUpdates: store.pendingUpdates().filter((u) => u.security).length,
      rebootRequired: updates.success ? (updates.data.kernel?.rebootRequired ?? false) : false,
    },
    access: access.success
      ? { ...access.data, helper: typeof helper === 'object' && helper !== null }
      : NO_ACCESS(server.user),
  };
}

/** A server's page; each disk with its forecast (WP 16.23) when the mount fills within FORECAST_SHOWN_DAYS. */
export function serverDetail(view: MonitoredServer, store: MonitorStore, now: number): MonitorServerDetail {
  const health = HealthFactSchema.safeParse(store.fact('health')?.value ?? {});
  const h = health.success ? health.data : {};
  const forecasts = new Map(diskForecasts(store, Math.floor(now / 1000)).map((f) => [f.mount, f.days]));
  const fullInDays = (mount: string): number | null => {
    const days = forecasts.get(mount);
    return days !== undefined && days <= FORECAST_SHOWN_DAYS ? days : null;
  };
  return {
    ...view,
    facts: h.facts ?? {
      cores: 0,
      memoryBytes: 0,
      virtualization: null,
      timeSynced: null,
      clockSkewSeconds: null,
    },
    disks: (h.disks ?? []).map((disk) => ({ ...disk, fullInDays: fullInDays(disk.mount) })),
    topProcesses: h.topProcesses ?? [],
  };
}

/** The last updates check, with each pending update's first sighting; null before the first. */
export function updatesView(store: MonitorStore): MonitorUpdates | null {
  const parsed = MonitorUpdatesSchema.omit({ pending: true }).safeParse(store.fact('updates')?.value);
  return parsed.success ? { ...parsed.data, pending: store.pendingUpdates() } : null;
}

const LARAVEL = 'laravel/framework';
/** More than any server or Project has: each app's live release lists Laravel once. */
const LARAVEL_ROWS = 50;

/**
 * Laravel as the last scan found it (MON-25): laravel/framework in a live release's or the Project's lockfile, one
 * entry per version, each an upstream build. None before a scan.
 */
export function laravelOf(scans: Pick<ScansStore, 'inventory'> | null): InstalledProduct[] {
  const versions = new Set<string>();
  for (const { package: pkg } of scans?.inventory({ query: LARAVEL, limit: LARAVEL_ROWS }).items ?? []) {
    const version = /^\d+(?:\.\d+)*/.exec(pkg.version)?.[0];
    if (pkg.ecosystem === 'Packagist' && pkg.name === LARAVEL && version && EOL_VERSION.test(version))
      versions.add(version);
  }
  return [...versions].map((version) => ({ product: 'laravel', version, origin: 'upstream' }));
}

/**
 * End of life (§4.7): the last version read, with Laravel from the last scan, judged against `data` on `now`; null
 * before the first read.
 */
export function eolView(store: MonitorStore, data: EolData | null, now: number): MonitorEolList | null {
  const parsed = EolReadSchema.safeParse(store.fact('eol')?.value);
  if (!parsed.success) return null;
  const read = { os: parsed.data.os, installed: [...parsed.data.installed, ...laravelOf(store)] };
  return {
    items: judgeServer(read, data, now).slice(0, MONITOR_EOL_ITEMS_MAX),
    dataAt: data?.fetchedAt ?? null,
  };
}

/** A local Project's end of life: the runtimes its files ask for, and Laravel from its last scan. */
export function projectEolView(
  projectId: string,
  runtimes: readonly ProjectRuntime[],
  scans: Pick<ScansStore, 'inventory'> | null,
  data: EolData | null,
  now: number,
): MonitorEolList {
  const laravel = laravelOf(scans).map((item) => ({ ...item, exact: true }));
  return {
    items: judgeProject(projectId, [...runtimes, ...laravel], data, now).slice(0, MONITOR_EOL_ITEMS_MAX),
    dataAt: data?.fetchedAt ?? null,
  };
}

/** Hardening (§4.8): the last read's findings and the checks it couldn't run; nothing before the first. */
export function hardeningView(store: MonitorStore): MonitorHardening {
  const parsed = MonitorHardeningSchema.safeParse(store.fact('hardening')?.value);
  return parsed.success ? parsed.data : { checkedAt: null, findings: [], unread: [] };
}

/** The certificates nginx serves (§4.8), as the last read found them; none before the first. */
export function certificatesView(store: MonitorStore): MonitorCertificates {
  const parsed = MonitorCertificatesSchema.safeParse(store.fact('certificates')?.value);
  return parsed.success ? parsed.data : { checkedAt: null, certificates: [] };
}
