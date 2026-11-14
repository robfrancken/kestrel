import {
  MONITOR_AFFECTS_MAX,
  type MonitorAccess,
  type MonitorAccessGap,
  type ServerProbe,
} from '@suite/contracts';

import { parseSources } from '#core/servers/monitor-read';
import { rootOf } from '#core/servers/probe';
import type { AccessRead } from '../seams';
import { isDpkgVersion } from '../versions/dpkg';
import { ADM_LOGS } from './discover';
import type { Framed } from '#core/servers/frame';
import { needrestartSafe } from './needrestart';
import type { Discovery, LoginRead } from './types';

// Access (monitor applet design §4.2, §4.4 "Access", MON-18): the login, its groups, the tools there and the kernel's
// hard link protection (monitor.sh's mon_access), with the shared probe's privilege and OS, and discovery's files and
// apps: every gap names the log sources and checks it affects, and its fix is on the page. The app's own user is
// flagged (`appUser`): giving it `adm` would let a bug in the app read every log on the Server. The monitor login's
// read helper (WP 16.14) stands in for sudo: what it covers is no gap, and a root-only log it doesn't list is.

export function parseLogin(framed: Framed): LoginRead {
  const groups = new Set((framed.value('groups') ?? '').split(' '));
  const tools = new Set(framed.rows('tool').map(([tool = '']) => tool));
  const login = framed.value('login') ?? '';
  const hardlinks = framed.value('hardlinks');
  return {
    login: /^[a-z_][a-z0-9_.-]{0,31}\$?$/i.test(login) ? login : '',
    groups: { adm: groups.has('adm'), systemdJournal: groups.has('systemd-journal') },
    tools: {
      journalctl: tools.has('journalctl'),
      docker: tools.has('docker'),
      supervisorctl: tools.has('supervisorctl'),
      needrestart: tools.has('needrestart'),
      livepatch: tools.has('canonical-livepatch'),
      aptGet: tools.has('apt-get'),
      dnf: tools.has('dnf'),
    },
    dnf5: /^dnf5\b|^5\./.test((framed.value('dnf.version') ?? '').trim()),
    needrestartVersion: isDpkgVersion(framed.value('needrestart.version') ?? '')
      ? (framed.value('needrestart.version') ?? null)
      : null,
    protectedHardlinks: hardlinks === '1' ? true : hardlinks === '0' ? false : null,
    helper:
      framed.value('helper') === '1' ? { sources: parseSources(framed.lines('hsrc').join('\n')) } : null,
  };
}

/** What the login can't read, each gap with the sources and checks it affects. */
export function accessGaps(
  privilege: ServerProbe['privilege'],
  login: LoginRead,
  discovery: Discovery,
  os: ServerProbe['os'] = null,
): MonitorAccess['gaps'] {
  const sudo = rootOf(privilege) !== null;
  // Without sudo of its own, the read helper reads as root what its sources file lists.
  const listed = new Set(sudo ? [] : (login.helper?.sources.map((source) => source.path) ?? []));
  const root = sudo || login.helper !== null;
  const gaps: MonitorAccess['gaps'] = [];
  const gap = (name: MonitorAccessGap, affects: string[]) => {
    // An id longer than the contract's 256 characters is left out rather than cut into another's.
    const ids = [...new Set(affects)].filter((id) => id.length <= 256).slice(0, MONITOR_AFFECTS_MAX);
    if (ids.length > 0) gaps.push({ gap: name, affects: ids });
  };
  const closed = discovery.files.filter((file) => file.exists && !file.readable && !file.unusual);
  const isRoot = privilege === 'root';
  if (!isRoot && !login.groups.adm)
    gap(
      'admGroup',
      closed.filter((file) => ADM_LOGS.test(file.path)).map((file) => file.path),
    );
  if (!isRoot && !login.groups.adm && !login.groups.systemdJournal && login.tools.journalctl)
    gap('journalGroup', ['journal']);
  if (!sudo)
    gap(
      'sudo',
      closed
        .filter((file) => file.rootReadable && !ADM_LOGS.test(file.path) && !listed.has(file.path))
        .map((file) => file.path),
    );
  if (!root && login.tools.docker) gap('docker', ['docker']);
  if (!root && login.tools.supervisorctl) gap('supervisor', ['supervisor']);
  const appLogs = (app: Discovery['apps'][number]) =>
    discovery.files.filter((file) => file.path.startsWith(`${app.livePath}/storage/logs/`));
  gap(
    'appFiles',
    discovery.apps.flatMap((app) =>
      appLogs(app)
        .filter((file) => file.exists && !file.readable)
        .map((file) => file.path),
    ),
  );
  gap(
    'envUnreadable',
    discovery.apps
      .filter((app) => app.envFile !== null && !app.envReadable)
      .flatMap((app) => appLogs(app).map((file) => file.path)),
  );
  // apt's servers run needrestart with the updates; one too old to run safely isn't run at all.
  if (login.tools.aptGet && login.tools.needrestart && !needrestartSafe(login.needrestartVersion, os))
    gap('needrestartOld', ['updates']);
  return gaps;
}

export function accessRead(probe: ServerProbe, login: LoginRead, discovery: Discovery): AccessRead {
  return {
    login: login.login,
    privilege: probe.privilege,
    groups: login.groups,
    helper: login.helper,
    gaps: accessGaps(probe.privilege, login, discovery, probe.os),
    appUser: login.login !== '' && discovery.apps.some((app) => app.owner === login.login),
    family: login.tools.aptGet ? 'apt' : login.tools.dnf ? 'dnf' : 'unknown',
    os: probe.os,
    tools: {
      journalctl: login.tools.journalctl,
      docker: login.tools.docker,
      supervisorctl: login.tools.supervisorctl,
      needrestart: login.tools.needrestart && needrestartSafe(login.needrestartVersion, probe.os),
    },
  };
}
