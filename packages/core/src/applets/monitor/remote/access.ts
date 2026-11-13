import {
  MONITOR_AFFECTS_MAX,
  type MonitorAccess,
  type MonitorAccessGap,
  type ServerProbe,
} from '@suite/contracts';

import type { Framed } from './frame';
import type { AccessRead, DiscoveryRead } from './types';

// Access (monitor applet design §4.2, §4.4 "Access", MON-18): the login, its groups, the tools there and the kernel's
// hard link protection, with the shared probe's privilege. With discovery's files and apps it gives MonitorAccess:
// every gap names the log sources and checks it affects, and its fix is on the page. The app's own user is flagged
// (`appUser`): giving it `adm` would let a bug in the app read every log on the Server.

/** Logs Debian and Ubuntu give the `adm` group to read. */
const ADM_LOGS =
  /^\/var\/log\/(?:nginx\/|auth\.log|mysql\/|postgresql\/|redis\/|unattended-upgrades\/|syslog)/;

export function parseAccess(framed: Framed, probe: ServerProbe): AccessRead {
  const groups = new Set((framed.value('groups') ?? '').split(' '));
  const tools = new Set(framed.rows('tool').map(([tool = '']) => tool));
  const login = framed.value('login') ?? '';
  const dnfVersion = framed.value('dnf.version') ?? '';
  const hardlinks = framed.value('hardlinks');
  return {
    probe,
    login: /^[a-z_][a-z0-9_.-]{0,31}\$?$/i.test(login) ? login : '',
    privilege: probe.privilege,
    groups: { adm: groups.has('adm'), systemdJournal: groups.has('systemd-journal') },
    tools: {
      journalctl: tools.has('journalctl'),
      docker: tools.has('docker'),
      supervisorctl: tools.has('supervisorctl'),
      needrestart: tools.has('needrestart'),
      livepatch: tools.has('canonical-livepatch'),
    },
    family: tools.has('apt-get') ? 'apt' : tools.has('dnf') ? 'dnf' : null,
    dnf5: /^dnf5\b|^5\./.test(dnfVersion.trim()),
    protectedHardlinks: hardlinks === '1' ? true : hardlinks === '0' ? false : null,
  };
}

/** What the login can't read, each gap with the sources and checks it affects. */
export function monitorAccess(access: AccessRead, discovery: DiscoveryRead): MonitorAccess {
  const root = access.privilege === 'root' || access.privilege === 'sudo';
  const gaps: MonitorAccess['gaps'] = [];
  const gap = (name: MonitorAccessGap, affects: string[]) => {
    // An id longer than the contract's 256 characters is left out rather than cut into another's.
    const ids = [...new Set(affects)].filter((id) => id.length <= 256).slice(0, MONITOR_AFFECTS_MAX);
    if (ids.length > 0) gaps.push({ gap: name, affects: ids });
  };
  const closed = discovery.files.filter((file) => file.exists && !file.readable && !file.unusual);
  const isRoot = access.privilege === 'root';
  if (!isRoot && !access.groups.adm)
    gap(
      'admGroup',
      closed.filter((file) => ADM_LOGS.test(file.path)).map((f) => f.path),
    );
  if (!isRoot && !access.groups.adm && !access.groups.systemdJournal && access.tools.journalctl)
    gap('journalGroup', ['journal', 'kernel']);
  if (!root)
    gap(
      'sudo',
      closed.filter((file) => file.rootReadable && !ADM_LOGS.test(file.path)).map((f) => f.path),
    );
  if (!root && access.tools.docker) gap('docker', ['docker']);
  if (!root && access.tools.supervisorctl) gap('supervisor', ['supervisor']);
  const appLogs = (app: DiscoveryRead['apps'][number]) =>
    discovery.files.filter((file) => file.path.startsWith(`${app.livePath}/storage/logs/`));
  gap(
    'appFiles',
    discovery.apps.flatMap((app) =>
      appLogs(app)
        .filter((file) => file.exists && !file.readable)
        .map((f) => f.path),
    ),
  );
  gap(
    'envUnreadable',
    discovery.apps
      .filter((app) => app.envFile !== null && !app.envReadable)
      .flatMap((app) => appLogs(app).map((file) => file.path)),
  );
  return {
    login: access.login,
    privilege: access.privilege,
    groups: access.groups,
    helper: false,
    gaps,
    appUser: access.login !== '' && discovery.apps.some((app) => app.owner === access.login),
  };
}
