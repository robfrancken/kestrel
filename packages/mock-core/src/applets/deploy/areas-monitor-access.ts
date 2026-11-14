import { brand, withBrand } from '@suite/brand';
import type { MonitorAccessChangeRequest, MonitorAccessSource, Server } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { PROVISION_PATHS, hostOf } from './areas-provision';
import { command, fileOp, fileWarnings, writeFiles, type Planned } from './change-ops';
import type { FakeMachine } from './machine';
import { refusal } from './refusals';
import type { Rendered } from './templates';

// The `monitorAccess` area in the mock (monitor applet design §4.2, §4.8, MON-29; 2.60.0): `install` makes the
// key-only <exe>-monitor login in adm and systemd-journal, its keys in root's keys folder, one sudoers line for the
// read helper (checked with visudo before it counts), the helper and the list of root-only logs it may read; `apply`
// rewrites that list alone; `remove` takes it all away. A user of that name the area didn't make is refused. The
// helper's body here stands in for the core's (WP 16.14).

const exe = brand.executableName;

export const MONITOR_USER = `${exe}-monitor`;

export const MONITOR_ACCESS_PATHS = {
  sudoers: `/etc/sudoers.d/${exe}-monitor`,
  helper: `/usr/local/lib/${exe}/monitor-read`,
  sources: `/etc/${exe}/monitor-sources.conf`,
  keys: `${PROVISION_PATHS.keysDir}/${MONITOR_USER}`,
} as const;

const SUBCOMMANDS = [
  'sshd',
  'firewall',
  'ports',
  'admins',
  'supervisor',
  'docker-ps',
  'docker-logs <name> <since> <lines>',
  'needrestart',
  'livepatch',
  'log <sourceId> <inode> <offset> <bytes>',
];

const file = (path: string, body: string, mode: string): Rendered => ({
  path,
  body,
  area: 'monitorAccess',
  mode,
});

export const sourcesFile = (sources: readonly MonitorAccessSource[]): Rendered =>
  file(
    MONITOR_ACCESS_PATHS.sources,
    sources.map((source) => `${source.id}\t${source.path}\n`).join(''),
    '0644',
  );

/** The files `install` writes, in the order the job writes them. */
export const monitorAccessFiles = (
  keys: readonly string[],
  sources: readonly MonitorAccessSource[],
): Rendered[] => [
  file(MONITOR_ACCESS_PATHS.keys, `${keys.join('\n')}\n`, '0644'),
  file(
    MONITOR_ACCESS_PATHS.helper,
    `#!/bin/bash\n# ${exe} monitor read helper: ${SUBCOMMANDS.join(', ')}\n`,
    '0755',
  ),
  sourcesFile(sources),
  file(
    MONITOR_ACCESS_PATHS.sudoers,
    `${MONITOR_USER} ALL=(root) NOPASSWD: ${MONITOR_ACCESS_PATHS.helper}\n`,
    '0440',
  ),
];

/** One `monitorAccess` change set on the fake Server. */
export async function planMonitorAccess(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: MonitorAccessChangeRequest,
): Promise<Planned> {
  const host = hostOf(mock, server);
  const user = MONITOR_USER;
  const ours = host.monitorAccess !== null;
  if (request.action === 'install' && host.users.has(user) && !ours)
    throw refusal(
      'INVALID_INPUT',
      'monitorUserExists',
      withBrand(`A user named ${user} is on ${server.name} already, and {brand} didn’t make it`),
      `Remove ${user}, or look at what it is for, then plan again.`,
    );
  if (request.action !== 'install' && !ours)
    throw refusal('INVALID_INPUT', 'notManaged', `${server.name} has no monitor login to change`);

  const files =
    request.action === 'install'
      ? monitorAccessFiles(request.keys, request.sources)
      : request.action === 'apply'
        ? [sourcesFile(request.sources)]
        : Object.values(MONITOR_ACCESS_PATHS).map((path) => ({ path, remove: true as const }));
  const changed = files.filter((one) => !('body' in one) || machine.files.get(one.path)?.body !== one.body);
  const ops = await Promise.all(changed.map((one) => fileOp(machine, one, null)));
  const sudoers = changed.some((one) => one.path === MONITOR_ACCESS_PATHS.sudoers && 'body' in one);
  return {
    operations: [
      ...(request.action === 'install' && !host.users.has(user)
        ? [
            command(
              machine,
              'other',
              'useradd',
              '--system',
              '--create-home',
              '--home-dir',
              `/var/lib/${user}`,
              '--shell',
              '/bin/bash',
              '--',
              user,
            ),
          ]
        : []),
      ...(request.action === 'install'
        ? [command(machine, 'other', 'usermod', '--append', '--groups', 'adm,systemd-journal', '--', user)]
        : []),
      ...ops,
      ...(sudoers ? [command(machine, 'validate', 'visudo', '-cf', MONITOR_ACCESS_PATHS.sudoers)] : []),
      ...(request.action === 'remove' ? [command(machine, 'remove', 'userdel', '--remove', '--', user)] : []),
    ],
    riskClass: 'provision',
    warnings: fileWarnings(ops, machine, server).filter((warning) => warning !== 'appUserSudo'),
    serverReaches: [],
    effect: () => {
      writeFiles(machine, changed, null);
      if (request.action === 'install') {
        host.users.set(user, { uid: 998, sudo: false });
        host.monitorAccess = { keys: [...request.keys], sources: [...request.sources] };
      } else if (request.action === 'apply' && host.monitorAccess)
        host.monitorAccess = { ...host.monitorAccess, sources: [...request.sources] };
      else {
        host.users.delete(user);
        host.monitorAccess = null;
      }
    },
  };
}
