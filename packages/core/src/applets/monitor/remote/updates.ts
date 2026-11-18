import {
  suiteError,
  MONITOR_COPY_COMMAND_MAX,
  MONITOR_HELD_MAX,
  MONITOR_PENDING_MAX,
  MONITOR_REBOOT_PACKAGES_MAX,
  MONITOR_RESTART_SERVICES_MAX,
  type MonitorKernel,
} from '@suite/contracts';

import { aptInst, isSecurityOrigin } from '#core/servers/apt';
import { KERNEL_RELEASE } from '#core/servers/reboot';
import type { UpdatesRead } from '../seams';
import { compareDpkgVersions, isDpkgVersion } from '../versions/dpkg';
import { compareRpmVersions, isRpmVersion } from '../versions/rpm';
import { count, type Framed } from '#core/servers/frame';
import { serverTime } from './services';
import { DPKG_PACKAGE_PATTERN, RPM_PACKAGE_PATTERN, UNIT_PATTERN } from './values';

// Updates and the kernel (monitor applet design §4.4): what apt's simulation (or dnf's cache) says is pending and
// which of it is a security update, holds and phasing, the installed kernels against the running one (compared with
// dpkg's and rpm's own rules, versions/), whether a reboot is wanted, the services needrestart names, and how
// automatic updates last ran. Package names and versions are checked against their patterns; anything else is dropped.

const PHASING = /deferred due to phasing:\s*$/;
const KERNEL_IMAGE = /^linux-image-(\d[A-Za-z0-9.+~-]{0,100})$/;
const KERNEL_META =
  /^linux-(?:image-)?(?:generic|amd64|arm64|virtual|aws|azure|gcp|oracle|lowlatency)(?:-hwe-[\d.]+)?$/;

/** `1794124800` with the Server's offset `+0100`: minutes east of UTC. */
const offsetOf = (framed: Framed): number => {
  const found = /^\d{1,12}([+-])(\d{2})(\d{2})$/.exec(framed.value('date') ?? '');
  if (!found) return 0;
  const minutes = Number(found[2]) * 60 + Number(found[3]);
  return found[1] === '-' ? -minutes : minutes;
};

const epochIso = (text: string | undefined): string | null => {
  const seconds = count(text);
  return seconds === null ? null : new Date(seconds * 1000).toISOString();
};

/** unattended-upgrades' last run: when it started, and whether it logged an error after. */
function unattendedRun(
  lines: string[],
  offsetMinutes: number,
): { at: string | null; outcome: 'ok' | 'failed' | null } {
  let at: string | null = null;
  let outcome: 'ok' | 'failed' | null = null;
  for (const line of lines) {
    const found = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}),\d{1,3} (\w+) (.*)$/.exec(line);
    if (!found) continue;
    if (/Starting unattended upgrades script/.test(found[4]!)) {
      at = serverTime(found[1]!, found[2]!, offsetMinutes);
      outcome = 'ok';
    } else if (at !== null && (found[3] === 'ERROR' || found[3] === 'CRITICAL')) outcome = 'failed';
  }
  return { at, outcome };
}

/** Livepatch's JSON status: applied (or nothing to apply) is active. */
function livepatch(lines: string[]): MonitorKernel['livepatch'] {
  if (lines.length === 0) return null;
  try {
    const status = JSON.parse(lines.join('\n')) as { Status?: { Livepatch?: { State?: unknown } }[] };
    const state = status.Status?.[0]?.Livepatch?.State;
    if (typeof state !== 'string') return null;
    return state === 'applied' || state === 'nothing-to-apply' ? 'active' : 'inactive';
  } catch {
    return null;
  }
}

/** needrestart -b: KSTA 2 or 3 means the kernel wants a reboot; SVC lines are services on old libraries. */
function needrestart(lines: string[]): { checked: boolean; reboot: boolean; services: string[] } {
  const services: string[] = [];
  let reboot = false;
  for (const line of lines) {
    const found = /^NEEDRESTART-(\w+):\s*(.*)$/.exec(line.trim());
    if (!found) continue;
    if (found[1] === 'KSTA') reboot = found[2] === '2' || found[2] === '3';
    else if (found[1] === 'SVC' && UNIT_PATTERN.test(found[2]!)) services.push(found[2]!);
  }
  const checked = lines.some((line) => line.startsWith('NEEDRESTART-'));
  return { checked, reboot, services: services.slice(0, MONITOR_RESTART_SERVICES_MAX) };
}

/** What apt's or dnf's own output says; parseUpdates adds the copy command for either. */
type PackageRead = Omit<UpdatesRead, 'copyCommand'>;

function apt(framed: Framed): PackageRead {
  const offset = offsetOf(framed);
  const pending: UpdatesRead['pending'] = [];
  /** The names listed: each package once (monitor.db keys pending updates by name). */
  const named = new Set<string>();
  let removals = 0;
  let phasing = false;
  let kernelPending: string | null = null;
  for (const line of framed.lines('apt')) {
    if (PHASING.test(line)) {
      phasing = true;
      continue;
    }
    if (phasing) {
      if (/^\s/.test(line)) {
        // A Set and the cap: a hostile server's list can't make this quadratic (security review).
        for (const name of line.trim().split(/\s+/))
          if (pending.length < MONITOR_PENDING_MAX && DPKG_PACKAGE_PATTERN.test(name) && !named.has(name)) {
            named.add(name);
            pending.push({ name, from: '', to: '', security: false, origin: '', phased: true });
          }
        continue;
      }
      phasing = false;
    }
    if (line.startsWith('Remv ')) removals++;
    const found = aptInst(line);
    if (!found) continue;
    const { name, to, origin } = found;
    const from = found.from ?? '';
    if (!DPKG_PACKAGE_PATTERN.test(name) || !isDpkgVersion(to) || (from !== '' && !isDpkgVersion(from)))
      continue;
    if (pending.length >= MONITOR_PENDING_MAX || named.has(name)) continue;
    named.add(name);
    pending.push({
      name,
      from,
      to,
      security: isSecurityOrigin(origin),
      origin: origin.slice(0, 256),
      phased: false,
    });
    const image = KERNEL_IMAGE.exec(name);
    if (image) kernelPending = image[1]!;
    else if (KERNEL_META.test(name) && kernelPending === null) kernelPending = to;
  }

  const installed: { abi: string; version: string }[] = [];
  for (const line of framed.lines('kpkg')) {
    const [name = '', version = '', status = ''] = line.split('\t');
    const abi = KERNEL_IMAGE.exec(name)?.[1];
    if (abi && status.startsWith('ii') && isDpkgVersion(version)) installed.push({ abi, version });
  }
  const running = framed.value('kernel') ?? '';
  const newest = installed.reduce<{ abi: string; version: string } | null>(
    (best, image) => (best === null || compareDpkgVersions(image.version, best.version) > 0 ? image : best),
    null,
  );
  const restart = needrestart(framed.lines('nr'));
  const stamps = new Map(framed.rows('mtime').map(([path = '', seconds = '']) => [path, seconds]));
  const periodic = framed.lines('periodic');
  const enabled = periodic.some((line) =>
    /^APT::Periodic::Unattended-Upgrade "(?!0")[^"]+";$/.test(line.trim()),
  );
  const installedUu = framed.value('uu') === 'install ok installed';
  const run = unattendedRun(framed.lines('uulog'), offset);
  return {
    family: 'apt',
    listsUpdatedAt:
      epochIso(stamps.get('/var/lib/apt/periodic/update-success-stamp')) ??
      epochIso(stamps.get('/var/lib/apt/lists')),
    pending,
    held: framed
      .lines('hold')
      .map((line) => line.trim())
      .filter((name) => DPKG_PACKAGE_PATTERN.test(name))
      .slice(0, MONITOR_HELD_MAX),
    removals,
    kernel: {
      running: KERNEL_RELEASE.test(running) ? running : '',
      newestInstalled: newest?.abi ?? null,
      pending: kernelPending,
      rebootRequired: framed.has('reboot') || restart.reboot,
      rebootPackages: framed
        .lines('rpkg')
        .map((line) => line.trim())
        .filter((name) => DPKG_PACKAGE_PATTERN.test(name))
        .slice(0, MONITOR_REBOOT_PACKAGES_MAX),
      livepatch: livepatch(framed.lines('lp')),
    },
    needsRestart: { checked: restart.checked, services: restart.services },
    unattended: {
      installed: installedUu,
      enabled: installedUu && enabled,
      lastRunAt: run.at,
      lastOutcome: run.outcome,
    },
  };
}

/** `name-[epoch:]version-release.arch` as its name and `[epoch:]version-release`. */
function nevra(text: string): { name: string; evr: string } | null {
  const found = /^(.{1,100})-((?:\d{1,10}:)?[^-:]{1,64}-[^-]{1,64})\.([a-z0-9_]{1,16})$/.exec(text);
  return found && RPM_PACKAGE_PATTERN.test(found[1]!) && isRpmVersion(found[2]!)
    ? { name: found[1]!, evr: found[2]! }
    : null;
}

/** dnf puts a name too long for its column on a line of its own, and its version and repository on the next. */
function unwrapped(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (/^\S+\s*$/.test(line) && next !== undefined && /^\s+\S/.test(next)) {
      out.push(`${line.trim()} ${next.trim()}`);
      i++;
    } else out.push(line);
  }
  return out;
}

function dnf(framed: Framed): PackageRead {
  const security = new Set<string>();
  for (const line of framed.lines('sec')) {
    const package_ = nevra(line.trim().split(/\s+/).at(-1) ?? '');
    if (package_) security.add(package_.name);
  }
  const pending: UpdatesRead['pending'] = [];
  const named = new Set<string>();
  let kernelPending: string | null = null;
  for (const line of unwrapped(framed.lines('dnf'))) {
    if (/^Obsoleting Packages/.test(line)) break;
    const [nameArch = '', evr = '', repo = ''] = line.trim().split(/\s+/);
    const name = nameArch.replace(/\.[a-z0-9_]{1,16}$/, '');
    if (name === nameArch || !RPM_PACKAGE_PATTERN.test(name) || !isRpmVersion(evr)) continue;
    // A multilib server lists `glibc.i686` and `glibc.x86_64`: one package by name (review: monitor.db keys by name).
    if (pending.length >= MONITOR_PENDING_MAX || named.has(name)) continue;
    named.add(name);
    pending.push({
      name,
      from: '',
      to: evr,
      security: security.has(name),
      origin: repo.slice(0, 256),
      phased: false,
    });
    if (name === 'kernel-core' || name === 'kernel') kernelPending ??= evr;
  }
  const running = framed.value('kernel') ?? '';
  const withoutArch = (release: string): string => release.replace(/\.[a-z0-9_]{1,16}$/, '');
  const installed = framed
    .lines('kpkg')
    .map((line) => line.trim())
    .filter((release) => KERNEL_RELEASE.test(release) && isRpmVersion(withoutArch(release)));
  const newest = installed.reduce<string | null>(
    (best, release) =>
      best === null || compareRpmVersions(withoutArch(release), withoutArch(best)) > 0 ? release : best,
    null,
  );
  const automatic = framed.rows('auto').map(([, state = '']) => state);
  const stamp = framed.rows('mtime').find(([path]) => path === '/var/cache/dnf')?.[1];
  return {
    family: 'dnf',
    listsUpdatedAt: epochIso(stamp),
    pending,
    held: [],
    removals: 0,
    kernel: {
      running: KERNEL_RELEASE.test(running) ? running : '',
      newestInstalled: newest,
      pending: kernelPending,
      // needs-restarting -r exits 1 when a reboot is needed, and says so: dnf also exits 1 without the plugin.
      rebootRequired:
        framed.value('nrr.status') === '1' &&
        framed.lines('nrr').some((line) => /reboot is required|updated since boot/i.test(line)),
      rebootPackages: framed
        .lines('nrr')
        .flatMap((line) => /^\s*\*\s+(\S{1,100})\s*$/.exec(line)?.[1] ?? [])
        .filter((name) => RPM_PACKAGE_PATTERN.test(name))
        .slice(0, MONITOR_REBOOT_PACKAGES_MAX),
      livepatch: null,
    },
    needsRestart: {
      checked: framed.has('nrs') || framed.value('nrr.status') !== null,
      services: framed
        .lines('nrs')
        .map((line) => line.trim())
        .map((name) => (name.includes('.') ? name : `${name}.service`))
        .filter((unit) => UNIT_PATTERN.test(unit))
        .slice(0, MONITOR_RESTART_SERVICES_MAX),
    },
    unattended: {
      installed: automatic.some((state) => state !== '' && state !== 'not-found'),
      enabled: automatic.includes('enabled'),
      lastRunAt: null,
      lastOutcome: null,
    },
  };
}

/**
 * The updates read, with its copy command; TOOL_FAILED when apt's simulation or dnf's check-update failed, so the
 * Server shows an error, never "up to date". check-update exits 100 when there are updates, 0 when there are none.
 */
export function parseUpdates(framed: Framed, family: 'apt' | 'dnf'): UpdatesRead {
  const status = framed.value(family === 'dnf' ? 'dnf.status' : 'apt.status');
  if (status !== '0' && !(family === 'dnf' && status === '100'))
    throw suiteError(
      'TOOL_FAILED',
      `Could not read the pending updates on the server (${family} exit ${status ?? 'none'}).`,
    );
  const read = family === 'dnf' ? dnf(framed) : apt(framed);
  return { ...read, copyCommand: copyCommand(read) };
}

/** The exact line the user runs to install the pending security updates (Phase 1 changes nothing), or null. */
export function copyCommand(read: Pick<PackageRead, 'family' | 'pending'>): string | null {
  const names = read.pending
    .filter((update) => update.security && !update.phased)
    .map((update) => update.name);
  if (names.length === 0) return null;
  const line =
    read.family === 'apt'
      ? `sudo apt-get install --only-upgrade ${names.join(' ')}`
      : `sudo dnf upgrade --security ${names.join(' ')}`;
  return line.length <= MONITOR_COPY_COMMAND_MAX ? line : null;
}
