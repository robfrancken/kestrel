import {
  APT_PACKAGE_PATTERN,
  MONITOR_PINNED_VERSION_PATTERN,
  MONITOR_PLANNED_PACKAGES_MAX,
  MONITOR_REBOOT_STOPS_MAX,
  MONITOR_SERVER_REACHES_MAX,
  RESTART_UNIT_PATTERN,
  suiteError,
  type MonitorPlannedPackage,
  type Server,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { aptInst, isSecurityOrigin } from '#core/servers/apt';
import { KERNEL_RELEASE, UNIT_STATE } from '#core/servers/reboot';
import { framedLines } from '#core/servers/frame';
import { bashCommand, newMarker, runRemote, withSignal } from '#core/servers/remote';
import { rootFunction } from '#core/servers/root-reads';
import { shellQuote } from '#core/util/shell-quote';
import type { RootPrivilege } from '#core/applets/deploy/jobs/privilege';
import { refusal } from '#core/applets/deploy/refusals';

// What the upkeep areas read on the Server (monitor applet design §4.9, WP 16.18), each through a named builder whose
// values are shellQuote'd and whose output is framed with a marker per call: apt's lists refreshed and its simulation
// (updates), the kernel a reboot should come back with and the services it stops (reboot), and each unit's states
// (restart); and the cancel of a scheduled reboot. Only the refresh and the cancel run as root. What the Server prints
// is checked against the contract's patterns, and none of it reaches an error message.

export const UPDATES_REFRESH_HEADER = '# updates: refresh';
export const UPDATES_SIMULATE_HEADER = '# updates: simulate (read-only)';
export const REBOOT_CHECK_HEADER = '# reboot check (read-only)';
export const RESTART_CHECK_HEADER = '# restart check (read-only)';
export const REBOOT_CANCEL_HEADER = '# reboot cancel';

/** Where systemd-logind notes a scheduled shutdown (apply.sh's job_lock refuses while it is there). */
export const SHUTDOWN_SCHEDULED = '/run/systemd/shutdown/scheduled';

const SAY = `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`;
const asRoot = (root: RootPrivilege): string => rootFunction(root, 'kept');
/** Drops every control character but the line break, the framing's own too, so no value read splits a line. */
const PLAIN = `tr -d '\\000-\\011\\013-\\037\\177'`;
/** At most this many `Inst` and `Remv` lines are read: more than a plan holds says so. */
const APT_LINES_MAX = MONITOR_PLANNED_PACKAGES_MAX * 2;
const OUTPUT_MAX_BYTES = 4 * 1024 * 1024;

const PIN_VERSION = MONITOR_PINNED_VERSION_PATTERN;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;

/** What an `updates` plan read: when apt's lists were refreshed, what installing the updates does, and apt's hosts. */
export interface UpdatesRead {
  refreshedAt: string;
  /** Every package the simulation installs, as apt ordered them; none when nothing is pending. */
  packages: MonitorPlannedPackage[];
  /** What the simulation would remove. */
  removes: string[];
  hosts: string[];
}

/** A simulation's lines, framed: each `Inst` and `Remv` line, then apt's exit status. */
const simulate = (args: string): string =>
  `LC_ALL=C apt-get -s -o Debug::NoLocking=1 ${args} 2>/dev/null </dev/null | grep -E '^(Inst|Remv) ' | ` +
  `head -n ${APT_LINES_MAX + 1} | ${PLAIN} | while IFS= read -r l; do say apt "$l"; done; say status "\${PIPESTATUS[0]}"`;

/**
 * apt's lists refreshed as root (a cache refresh the plan names), when, and the hosts apt's sources name; and, to pick
 * every security update or every update from, what a full upgrade would install.
 */
export function updatesRefreshScript(marker: string, root: RootPrivilege, candidates: boolean): string {
  return [
    UPDATES_REFRESH_HEADER,
    `K=${shellQuote(marker)}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    SAY,
    asRoot(root),
    'if r env DEBIAN_FRONTEND=noninteractive apt-get -q -o DPkg::Lock::Timeout=60 update >/dev/null 2>&1 </dev/null; ' +
      'then say refreshed "$(date -u +%s)"; else say refreshed failed; fi',
    `apt-get indextargets --format '$(SITE)' 2>/dev/null </dev/null | sort -u | head -n ${MONITOR_SERVER_REACHES_MAX} | ` +
      `${PLAIN} | while IFS= read -r l; do say site "$l"; done`,
    ...(candidates ? [simulate('dist-upgrade')] : []),
    'true',
  ].join('\n');
}

/** Installing `names` as the job will, simulated as the SSH user: `--only-upgrade`, local config files kept. */
export function updatesSimulateScript(marker: string, names: readonly string[]): string {
  return [
    UPDATES_SIMULATE_HEADER,
    `K=${shellQuote(marker)}`,
    SAY,
    simulate(
      `install --only-upgrade -o Dpkg::Options::=--force-confold ${names.map((name) => shellQuote(name)).join(' ')}`,
    ),
  ].join('\n');
}

interface Simulation {
  lines: string[];
  status: number | null;
}

const simulation = (rows: string[][]): Simulation => {
  const status = rows.find(([key]) => key === 'status')?.[1];
  return {
    lines: rows.flatMap(([key, line]) => (key === 'apt' && line !== undefined ? [line] : [])),
    status: status !== undefined && /^\d{1,3}$/.test(status) ? Number(status) : null,
  };
};

const cantPin = (server: Server) =>
  suiteError('TOOL_FAILED', `apt on ${server.name} listed a package or version that can’t be pinned`, {
    hint: 'Plan the updates by package, leaving that one out, or install it on the server by hand.',
  });

/** The simulation's packages, each pinnable, and what it removes; TOOL_FAILED for any line it can't pin. */
function plannedOf(server: Server, { lines }: Simulation): Pick<UpdatesRead, 'packages' | 'removes'> {
  const packages: MonitorPlannedPackage[] = [];
  const removes: string[] = [];
  for (const line of lines) {
    if (line.startsWith('Remv ')) {
      const name = line.split(' ')[1] ?? '';
      removes.push(APT_PACKAGE_PATTERN.test(name) ? name : 'a package');
      continue;
    }
    const found = aptInst(line);
    if (
      found === null ||
      !APT_PACKAGE_PATTERN.test(found.name) ||
      !PIN_VERSION.test(found.to) ||
      (found.from !== null && !PIN_VERSION.test(found.from)) ||
      packages.some((planned) => planned.name === found.name)
    )
      throw cantPin(server);
    packages.push({
      name: found.name,
      from: found.from,
      to: found.to,
      security: isSecurityOrigin(found.origin),
    });
  }
  return { packages, removes };
}

/** The hosts of a package manager's http and https sources: where the Server will reach. */
export function hostsOf(sites: readonly string[]): string[] {
  const hosts = new Set<string>();
  for (const site of sites) {
    try {
      const url = new URL(site);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && HOST.test(url.hostname))
        hosts.add(url.hostname);
    } catch {
      // Not a URL: a source apt names some other way reaches no host here.
    }
  }
  return [...hosts].slice(0, MONITOR_SERVER_REACHES_MAX);
}

/**
 * The updates `selection` would install on the Server: apt's lists refreshed as root, the packages picked (each
 * security update, each update, or those named), and installing them simulated as the job will. No packages when
 * nothing is pending. TOOL_FAILED when apt can't refresh or simulate, or lists what can't be pinned.
 */
export async function readUpdates(
  session: SshSession,
  server: Server,
  root: RootPrivilege,
  selection: 'security' | 'all' | readonly string[],
  signal?: AbortSignal,
): Promise<UpdatesRead> {
  const options = { maxOutputBytes: OUTPUT_MAX_BYTES, ...withSignal(signal) };
  const marker = newMarker();
  const candidates = typeof selection === 'string';
  const rows = framedLines(
    await runRemote(session, updatesRefreshScript(marker, root, candidates), 'refresh apt’s lists', options),
    marker,
  );
  const refreshed = rows.find(([key]) => key === 'refreshed')?.[1] ?? '';
  if (!/^\d{1,12}$/.test(refreshed))
    throw suiteError('TOOL_FAILED', `apt couldn’t refresh its package lists on ${server.name}`, {
      hint: 'Run sudo apt-get update on the server to see why.',
    });
  const hosts = hostsOf(rows.flatMap(([key, site]) => (key === 'site' && site !== undefined ? [site] : [])));
  const names = candidates
    ? simulation(rows).lines.flatMap((line) => {
        const found = aptInst(line);
        return found !== null &&
          found.from !== null &&
          APT_PACKAGE_PATTERN.test(found.name) &&
          (selection === 'all' || isSecurityOrigin(found.origin))
          ? [found.name]
          : [];
      })
    : [...selection];
  const refreshedAt = new Date(Number(refreshed) * 1000).toISOString();
  if (names.length === 0) return { refreshedAt, packages: [], removes: [], hosts };
  const simulateMarker = newMarker();
  const simulated = simulation(
    framedLines(
      await runRemote(session, updatesSimulateScript(simulateMarker, names), 'simulate the updates', options),
      simulateMarker,
    ),
  );
  if (simulated.status !== 0)
    throw suiteError(
      'TOOL_FAILED',
      `apt couldn’t plan these updates on ${server.name} (exit ${simulated.status ?? 'unknown'})`,
      {
        hint: 'A package may be unknown, held or broken: simulate installing it on the server to see why.',
      },
    );
  return { refreshedAt, ...plannedOf(server, simulated), hosts };
}

/** What a reboot plan read: the kernel the Server should come back with (null when unknown), and what stops. */
export interface RebootRead {
  kernel: string | null;
  /** The services running now, which the reboot stops. */
  stops: string[];
}

/**
 * The newest kernel in /boot, as GRUB's own version sort orders them (its default entry), and the services running,
 * as the SSH user.
 */
export function rebootCheckScript(marker: string): string {
  return [
    REBOOT_CHECK_HEADER,
    `K=${shellQuote(marker)}`,
    SAY,
    `say kernel "$(find /boot -maxdepth 1 -name 'vmlinuz-*' -printf '%f\\n' 2>/dev/null | sed 's/^vmlinuz-//' | ` +
      `sort -V | tail -n 1 | ${PLAIN})"`,
    `systemctl list-units --type=service --state=running --no-legend --plain 2>/dev/null </dev/null | ` +
      `awk '{print $1}' | head -n ${MONITOR_REBOOT_STOPS_MAX} | ${PLAIN} | while IFS= read -r u; do say unit "$u"; done`,
    'true',
  ].join('\n');
}

export async function readReboot(session: SshSession, signal?: AbortSignal): Promise<RebootRead> {
  const marker = newMarker();
  const rows = framedLines(
    await runRemote(session, rebootCheckScript(marker), 'read the kernel and the running services', {
      maxOutputBytes: 256 * 1024,
      ...withSignal(signal),
    }),
    marker,
  );
  const kernel = rows.find(([key]) => key === 'kernel')?.[1] ?? '';
  return {
    kernel: KERNEL_RELEASE.test(kernel) ? kernel : null,
    stops: rows
      .flatMap(([key, unit]) =>
        key === 'unit' && unit !== undefined && RESTART_UNIT_PATTERN.test(unit) ? [unit] : [],
      )
      .slice(0, MONITOR_REBOOT_STOPS_MAX),
  };
}

/** Each unit a restart names, with its LoadState and ActiveState as systemd reports them. */
export type RestartRead = Map<string, { load: string; active: string }>;

/** systemd's load and active state of each unit, as the SSH user. */
export function restartCheckScript(marker: string, units: readonly string[]): string {
  return [
    RESTART_CHECK_HEADER,
    `K=${shellQuote(marker)}`,
    SAY,
    `U=(${units.map((unit) => shellQuote(unit)).join(' ')})`,
    'for u in "${U[@]}"; do',
    `  systemctl show -p LoadState -p ActiveState -- "$u" 2>/dev/null </dev/null | head -n 2 | ${PLAIN} | ` +
      `while IFS='=' read -r k v; do say unit "$u" "$k" "$v"; done`,
    'done',
    'true',
  ].join('\n');
}

export async function readRestart(
  session: SshSession,
  units: readonly string[],
  signal?: AbortSignal,
): Promise<RestartRead> {
  const marker = newMarker();
  const rows = framedLines(
    await runRemote(session, restartCheckScript(marker, units), 'read the services’ states', {
      maxOutputBytes: 256 * 1024,
      ...withSignal(signal),
    }),
    marker,
  );
  const read: RestartRead = new Map();
  for (const unit of units) {
    const state = (name: string) =>
      rows.find(
        ([key, u, k, v]) => key === 'unit' && u === unit && k === name && UNIT_STATE.test(v ?? ''),
      )?.[3] ?? '';
    read.set(unit, { load: state('LoadState'), active: state('ActiveState') });
  }
  return read;
}

/** `shutdown -c` as root, only while a reboot is scheduled: exit 3 when none is. */
export function cancelRebootScript(root: RootPrivilege): string {
  return [
    REBOOT_CANCEL_HEADER,
    asRoot(root),
    `grep -qx 'MODE=reboot' ${shellQuote(SHUTDOWN_SCHEDULED)} 2>/dev/null </dev/null || exit 3`,
    'r shutdown -c',
  ].join('\n');
}

/** Cancels the reboot scheduled on the Server: INVALID_INPUT `noRebootScheduled` when none is. */
export async function cancelReboot(
  session: SshSession,
  root: RootPrivilege,
  server: Pick<Server, 'name'>,
  signal?: AbortSignal,
): Promise<void> {
  const result = await session.exec(bashCommand(cancelRebootScript(root)), withSignal(signal));
  if (result.code === 3)
    throw refusal('INVALID_INPUT', 'noRebootScheduled', `No reboot is scheduled on ${server.name}`);
  if (result.code !== 0)
    throw suiteError(
      'TOOL_FAILED',
      `Could not cancel the reboot on ${server.name} (exit ${result.code ?? 'signal'})`,
    );
}
