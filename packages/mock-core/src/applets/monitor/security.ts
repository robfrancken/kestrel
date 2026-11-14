import {
  MONITOR_VULN_SEVERITIES,
  type MonitorCertificate,
  type MonitorCertificates,
  type MonitorEolItem,
  type MonitorEolList,
  type MonitorHardening,
  type MonitorHardeningFinding,
  type MonitorHardeningId,
  type MonitorInventoryFile,
  type MonitorInventoryItem,
  type MonitorLocation,
  type MonitorPrivilege,
  type MonitorScanTarget,
  type MonitorSite,
  type MonitorVulnCounts,
  type MonitorVulnDetail,
  type MonitorVulnFinding,
} from '@suite/contracts';

import { PROJECT_IDS } from '#mock-core/fixtures/projects';
import type { MockState } from '#mock-core/runtime/state';
import { iso } from './series';
import {
  APP,
  ROOT_CHECKS,
  SECURITY,
  SHOP_PROJECT,
  type EolDef,
  type PackageDef,
  type VulnDef,
} from './security-data';
import { monitorStore, type Watched } from './store';

// Phase 2 in the monitor mock (monitor applet design §4.6–§4.8, WP 16.9 for WP 16.15): findings, inventory, hardening,
// certificates and end of life as monitor.* answers them, from security-data.ts. The two data feeds follow the real
// settings, off by default (MON-20): with vulnerability data off there are no findings and nothing is checked; with
// end-of-life data off, what is installed and where it came from, and no dates.

const DAY = 86_400_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;

/** What a scan reads: a watched server, or a Project's lockfiles and runtimes. */
export type Target = { kind: 'server'; watched: Watched } | { kind: 'project'; projectId: string };

const targetId = (target: Target): string =>
  target.kind === 'server' ? target.watched.serverId : target.projectId;

export const scanTargetOf = (target: Target): MonitorScanTarget =>
  target.kind === 'server' ? { serverId: target.watched.serverId } : { projectId: target.projectId };

/** A target's definitions: a server's once its first check has read it; only the shop Project has lockfiles. */
function dataOf(target: Target): { vulns: VulnDef[]; packages: PackageDef[]; eol: EolDef[] } {
  if (target.kind === 'project')
    return target.projectId === PROJECT_IDS.shop ? SHOP_PROJECT : { vulns: [], packages: [], eol: [] };
  return target.watched.read ? SECURITY[target.watched.machine.key] : { vulns: [], packages: [], eol: [] };
}

function locationOf(target: Target, def: PackageDef): MonitorLocation {
  if (!def.file) return { kind: 'os' };
  const { path: file, dev } = def.file;
  return target.kind === 'server'
    ? { kind: 'release', app: APP, file, dev }
    : { kind: 'project', projectId: target.projectId, file, dev };
}

/** A finding's id: its target's, then the vulnerability's key, so it stays put across scans. */
const findingIdOf = (target: Target, def: VulnDef): string => `${targetId(target)}~${def.key}`;

/** An ignore still in force: none, or one whose `until` has passed, leaves the finding open. */
function ignoreOf(mock: MockState, findingId: string) {
  const ignore = monitorStore(mock).ignores.get(findingId);
  if (!ignore || (ignore.until !== null && Date.parse(ignore.until) <= mock.now().getTime())) return null;
  return { ...ignore };
}

function findingOf(mock: MockState, target: Target, def: VulnDef): MonitorVulnFinding {
  const store = monitorStore(mock);
  const findingId = findingIdOf(target, def);
  if (!store.firstSeen.has(findingId)) store.firstSeen.set(findingId, mock.now().getTime());
  const ignore = ignoreOf(mock, findingId);
  return {
    findingId,
    primaryId: def.primaryId,
    aliases: [...def.aliases],
    summary: def.summary,
    severity: def.severity,
    score: def.score,
    scoreSource: def.scoreSource,
    package: { ecosystem: def.ecosystem, name: def.name, version: def.version },
    scope: def.scope,
    location: locationOf(target, def),
    fixedVersion: def.fixedVersion,
    fixOnServer: target.kind === 'server' ? def.fixOnServer : null,
    fixRoute: target.kind === 'server' ? def.fixRoute : null,
    references: [...def.references],
    status: ignore ? 'ignored' : 'open',
    ignore,
    firstSeenAt: iso(store.firstSeen.get(findingId)!),
    fixedAt: null,
  };
}

/** A severity's place: 0 is critical. */
export const rankOf = (severity: MonitorVulnFinding['severity']): number =>
  MONITOR_VULN_SEVERITIES.indexOf(severity);

/** Most severe first, then the higher score. */
export const bySeverity = (a: MonitorVulnFinding, b: MonitorVulnFinding): number =>
  rankOf(a.severity) - rankOf(b.severity) || (b.score ?? 0) - (a.score ?? 0);

/** A target's findings, most severe first; none while vulnerability data is off. */
export function findingsOf(mock: MockState, target: Target): MonitorVulnFinding[] {
  if (!mock.settings['monitor.vulnerabilityData']) return [];
  return dataOf(target)
    .vulns.map((def) => findingOf(mock, target, def))
    .sort(bySeverity);
}

/** One finding with OSV's details, or null when its target or vulnerability is gone. */
export function findingDetail(mock: MockState, target: Target, findingId: string): MonitorVulnDetail | null {
  if (!mock.settings['monitor.vulnerabilityData']) return null;
  const def = dataOf(target).vulns.find((vuln) => findingIdOf(target, vuln) === findingId);
  if (!def) return null;
  const finding = findingOf(mock, target, def);
  const since = Date.parse(finding.firstSeenAt);
  return {
    ...finding,
    details: def.details,
    publishedAt: iso(since - 30 * DAY),
    modifiedAt: iso(since - DAY),
  };
}

/** Open findings by severity, ignored ones left out. */
export function countsOf(findings: readonly MonitorVulnFinding[]): MonitorVulnCounts {
  const counts: MonitorVulnCounts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
  for (const finding of findings) if (finding.status === 'open') counts[finding.severity] += 1;
  return counts;
}

const packagesOf = (target: Target): PackageDef[] => {
  const { vulns, packages } = dataOf(target);
  return [...vulns, ...packages];
};

/** What the target has installed: its vulnerable packages, the others and the private one, each with its check. */
export function inventoryOf(mock: MockState, target: Target): MonitorInventoryItem[] {
  const on = mock.settings['monitor.vulnerabilityData'];
  const checkedAt = on ? iso(mock.now().getTime() - 6 * HOUR) : null;
  const open = findingsOf(mock, target).filter((finding) => finding.status === 'open');
  return packagesOf(target).map((def): MonitorInventoryItem => ({
    package: { ecosystem: def.ecosystem, name: def.name, version: def.version },
    scope: def.scope,
    location: locationOf(target, def),
    check: def.private ? 'private' : on ? 'checked' : 'unchecked',
    findings: open.filter((f) => f.package.name === def.name && f.package.version === def.version).length,
    checkedAt: def.private ? null : checkedAt,
  }));
}

/** The files a scan read: the OS's package list, then each lockfile, with how many packages it held. */
export function inventoryFilesOf(target: Target): MonitorInventoryFile[] {
  const files = new Map<string, MonitorInventoryFile>();
  for (const def of packagesOf(target)) {
    const key = def.file?.path ?? '';
    const file: MonitorInventoryFile = files.get(key) ?? {
      scope: def.scope,
      format: def.file?.format ?? 'dpkg',
      location: locationOf(target, def.file ? { ...def, file: { ...def.file, dev: false } } : def),
      state: 'ok',
      packages: 0,
    };
    file.packages += 1;
    files.set(key, file);
  }
  return [...files.values()];
}

/** The private packages: never sent to OSV (§4.15). */
export const privateCountOf = (target: Target): number =>
  packagesOf(target).filter((def) => def.private).length;

/** The Project environment a server is linked to, if any. */
export const serverLinkOf = (mock: MockState, serverId: string) =>
  mock.projectLinks.find((l) => l.applet === 'shared' && l.kind === 'server' && l.targetId === serverId);

/** A server's hardening: the checks that need root are unread through a login without it (§4.2). */
export function hardeningOf(
  mock: MockState,
  watched: Watched,
  privilege: MonitorPrivilege,
): MonitorHardening {
  if (!watched.read) return { checkedAt: null, findings: [], unread: [] };
  const link = serverLinkOf(mock, watched.serverId);
  const unread: MonitorHardeningId[] = privilege === 'root' || privilege === 'sudo' ? [] : [...ROOT_CHECKS];
  return {
    checkedAt: iso(mock.now().getTime() - 6 * HOUR),
    findings: SECURITY[watched.machine.key].hardening
      .filter((def) => !unread.includes(def.id))
      .map(({ app, ...def }): MonitorHardeningFinding => ({
        ...def,
        target: app && link ? { projectId: link.projectId, environmentKey: link.environmentKey } : null,
        status: 'open',
        firstSeenAt: iso(watched.dataSince),
        fixedAt: null,
      })),
    unread,
  };
}

/** The certificates the server's nginx serves; the renewal last failed for the one about to expire. */
export function certificatesOf(mock: MockState, watched: Watched): MonitorCertificates {
  if (!watched.read) return { checkedAt: null, certificates: [] };
  const now = mock.now().getTime();
  return {
    checkedAt: iso(now - 6 * HOUR),
    certificates: SECURITY[watched.machine.key].certificates.map((def): MonitorCertificate => ({
      serverName: def.serverName,
      checkedName: def.serverName,
      expiresAt: iso(now + def.expiresInDays * DAY),
      issuer: 'R11',
      names: [...def.names],
      error: null,
      renewal: { timer: 'certbot', lastRunAt: iso(now - 9 * HOUR), ok: def.expiresInDays > 7 },
    })),
  };
}

/**
 * The sites each server's nginx serves (2.63.0; WP 16.22), as their checks last answered: `/` on each certificate's
 * name, and on web-1 the shop Project's `/health`, which expects 204 and gets 503; staging-1's is slow.
 */
export function sitesOf(mock: MockState, watched: Watched): MonitorSite[] {
  if (!watched.read) return [];
  const checkedAt = iso(mock.now().getTime() - MINUTE);
  const site = (name: string, change: Partial<MonitorSite> = {}): MonitorSite => ({
    name,
    path: '/',
    tls: true,
    port: 443,
    expect: null,
    status: 200,
    ms: 85,
    p95Ms: 140,
    state: 'up',
    checkedAt,
    projectId: null,
    ...change,
  });
  const key = watched.machine.key;
  return SECURITY[key].certificates.flatMap(({ serverName }) => [
    key === 'staging-1' ? site(serverName, { ms: 2600, p95Ms: 2900, state: 'slow' }) : site(serverName),
    ...(key === 'web-1'
      ? [
          site(serverName, {
            path: '/health',
            expect: 204,
            status: 503,
            ms: 40,
            p95Ms: 60,
            state: 'down',
            projectId: PROJECT_IDS.shop,
          }),
        ]
      : []),
  ]);
}

/** The OS release and runtimes, or a Project's; with end-of-life data off, what is installed and where it came from. */
export function eolOf(mock: MockState, target: Target): MonitorEolList {
  const on = mock.settings['monitor.endOfLifeData'];
  const now = mock.now().getTime();
  const where: MonitorEolItem['where'] =
    target.kind === 'server' ? { kind: 'server' } : { kind: 'project', projectId: target.projectId };
  return {
    dataAt: on ? iso(now - 2 * DAY) : null,
    items: dataOf(target).eol.map((def): MonitorEolItem => {
      const ended = def.eolInDays < 0;
      const soon = !ended && def.eolInDays <= 90;
      return {
        product: def.product,
        version: def.version,
        release: def.release,
        origin: def.origin,
        follows: def.origin === 'distro' || def.origin === 'distroUniverse' ? 'os' : 'upstream',
        status: !on ? 'unknown' : ended ? 'ended' : soon ? 'endingSoon' : 'supported',
        eolFrom: on ? iso(now + def.eolInDays * DAY) : null,
        eoasFrom: null,
        latest: on && def.origin !== 'distro' ? def.latest : null,
        severity: !on ? null : ended ? 'high' : soon ? 'info' : null,
        where,
      };
    }),
  };
}
