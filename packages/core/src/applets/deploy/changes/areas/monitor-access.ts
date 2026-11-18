import { withBrand } from '@suite/brand';
import type { MonitorAccessChangeRequest, Server } from '@suite/contracts';

import { rootFunction } from '#core/servers/root-reads';
import { refusal } from '#core/applets/deploy/refusals';
import { helperBody, MONITOR_READ, parseSources, sourcesBody, sudoersBody } from '#core/servers/monitor-read';
import type { RootPrivilege } from '#core/servers/probe';
import { framedLines } from '#core/servers/frame';
import { newMarker, runRemote, withSignal } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import type { AreaModule, PlannedFile } from '../area';
import type { LiveFile } from '../read';
import { command, managedMode, rootFile } from '../templates';
import { managedBody, PROVISION_PATHS, type ProvisionModule, type ProvisionRead } from './provision/module';
import { keysBody, keysFile } from './provision/user';

// The `monitorAccess` area (monitor applet design §4.2 and §4.8, MON-29, D25; 2.60.0): the monitor applet's own login.
// `install` makes the key-only <exe>-monitor user (useradd --system, no password), in `adm` and `systemd-journal` and
// nothing else (never `docker`, and never more for the app's user, which this isn't), its keys in root's keys folder
// as the deploy user's are (sshd reads them there once provisioning's keys drop-in is in), the read helper, the list
// of root-only logs it may read, and last the one sudoers line that lets the login run the helper as root: sudo runs
// every later command of the job, so that file is fixed text, written after everything it names, and checked with
// `visudo -cf`. `apply` rewrites the list alone (the monitor applet's update). `remove` takes the sudoers line away
// first, then the helper, the list and the keys, then the user. A user of that name this area didn't make is never
// adopted (`monitorUserExists`). Each is a change set at provisioning's risk class; the provisioning module of the
// same name plans `install` when the profile turns it on.

const { user: USER, home: HOME, groups: GROUPS, folder: FOLDER, helper: HELPER } = MONITOR_READ;
const { sources: SOURCES, sudoers: SUDOERS } = MONITOR_READ;
const KEYS = keysFile(USER);
/** Root's keys file for the login, as sshd's AuthorizedKeysFile names it once provisioning's drop-in is in. */
const ROOT_KEYS = `${PROVISION_PATHS.keysDir}/%u`;
/** Every file the area writes, in the order `remove` takes them away: the sudoers line first. */
const PATHS = [SUDOERS, HELPER, SOURCES, KEYS];

/** What the area reads beyond its files: the user, if there is one, and where sshd reads its keys. */
export interface MonitorAccessFacts {
  user: { uid: number; groups: string[] } | null;
  /** sshd reads root's keys file for the login. */
  rootKeys: boolean;
}

/** The read's first line, so tests can tell it apart. */
export const MONITOR_ACCESS_HEADER = '# monitor access (read-only)';

/** The read-only script: the login's uid and groups, and the AuthorizedKeysFile sshd gives it (as root). */
export function monitorAccessScript(marker: string, privilege: RootPrivilege): string {
  return [
    MONITOR_ACCESS_HEADER,
    `K=${shellQuote(marker)}; U=${shellQuote(USER)}`,
    'export LC_ALL=C',
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    `line() { head -c 1024 | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    rootFunction(privilege, 'closed'),
    'if e=$(getent passwd -- "$U" 2>/dev/null); then',
    `  say user "$(printf '%s' "$e" | cut -d: -f3 | line)" "$(id -nG -- "$U" 2>/dev/null | line)"`,
    'fi',
    `say keys "$(r sshd -T -C "user=$U,host=localhost,addr=127.0.0.1" 2>/dev/null | sed -n 's/^authorizedkeysfile //p' | line)"`,
    'true',
  ].join('\n');
}

export function parseMonitorAccess(output: string, marker: string): MonitorAccessFacts {
  let user: MonitorAccessFacts['user'] = null;
  let rootKeys = false;
  for (const [key, first = '', second = ''] of framedLines(output, marker)) {
    if (key === 'user' && /^\d{1,10}$/.test(first))
      user = { uid: Number(first), groups: second.split(' ').filter(Boolean) };
    if (key === 'keys') rootKeys = first.split(' ').includes(ROOT_KEYS);
  }
  return { user, rootKeys };
}

/** What a provisioning plan read, as the area reads it: sshd reads root's keys once the run's `user` step is done. */
export function monitorAccessFacts(read: ProvisionRead): MonitorAccessFacts {
  const found = read.users.get(USER);
  return { user: found === undefined ? null : { uid: found.uid, groups: found.groups }, rootKeys: true };
}

/** A file of root's, in its own mode (templates.ts managedMode): the sudoers file 0440, the helper 0755. */
const file = (path: string, body: string | null): PlannedFile => ({
  ...rootFile(path, body),
  mode: managedMode(path),
});

/** The files `install` writes, in order: the keys, the helper, its sources, and the sudoers line last. */
const installFiles = (keys: readonly string[], sources: Parameters<typeof sourcesBody>[0]): PlannedFile[] => [
  file(KEYS, keysBody(keys)),
  file(HELPER, helperBody()),
  file(SOURCES, sourcesBody(sources)),
  file(SUDOERS, sudoersBody()),
];

/** Whether the area made the login: one of its files is there under {brand}'s header. */
const ours = (live: ReadonlyMap<string, LiveFile>): boolean =>
  PATHS.some((path) => managedBody(live, path) !== null);

const notOurs = (server: Server) =>
  refusal(
    'INVALID_INPUT',
    'monitorUserExists',
    withBrand(`A user named ${USER} is on ${server.name} already, and {brand} didn’t make it`),
    `Look at what ${USER} is for, and remove it if nothing needs it, then plan again.`,
  );

export const monitorAccess: AreaModule<MonitorAccessChangeRequest, MonitorAccessFacts> = {
  reads: () => ({ paths: PATHS, appUser: false }),

  async inspect({ session, privilege, signal }) {
    const marker = newMarker();
    const output = await runRemote(
      session,
      monitorAccessScript(marker, privilege),
      'read the monitor login',
      {
        ...withSignal(signal),
        maxOutputBytes: 64 * 1024,
      },
    );
    return parseMonitorAccess(output, marker);
  },

  plan({ request, server, live, inspected }) {
    if (inspected === undefined)
      throw new Error('A monitorAccess change set is planned from what inspect read');
    const { user } = inspected;
    const made = ours(live);
    if (user !== null && !made) throw notOurs(server);
    if (request.action !== 'install' && !made)
      throw refusal('INVALID_INPUT', 'notManaged', `${server.name} has no monitor login to change`);

    if (request.action === 'remove') {
      const files = PATHS.filter((path) => live.get(path)?.kind === 'file').map((path) => file(path, null));
      return {
        riskClass: 'provision',
        operations: [
          ...files,
          // Its sessions keep running until they end, as a uid with no name and no sudoers line.
          ...(user === null ? [] : [command('remove', 'userdel', '--force', '--remove', '--', USER)]),
        ],
      };
    }

    const wanted =
      request.action === 'install'
        ? installFiles(request.keys, request.sources)
        : [file(SOURCES, sourcesBody(request.sources))];
    const files = wanted.filter((one) => managedBody(live, one.path) !== one.body);
    if (request.action === 'install' && !inspected.rootKeys)
      throw refusal(
        'INVALID_INPUT',
        'sshdOverridden',
        `sshd on ${server.name} doesn’t read ${USER}’s keys from ${PROVISION_PATHS.keysDir}`,
        'Provision the server first: its deploy user’s step points sshd at that folder. Or look at sshd -T -C user=<user>.',
      );
    const missingGroups = GROUPS.filter((group) => !(user?.groups ?? []).includes(group));
    const folders = [PROVISION_PATHS.keysDir, FOLDER, SOURCES.slice(0, SOURCES.lastIndexOf('/'))];
    return {
      riskClass: 'provision',
      operations: [
        ...(request.action !== 'install'
          ? []
          : user === null
            ? [
                command(
                  'other',
                  'useradd',
                  '--system',
                  '--create-home',
                  '--home-dir',
                  HOME,
                  '--shell',
                  '/bin/bash',
                  '--groups',
                  GROUPS.join(','),
                  '--',
                  USER,
                ),
              ]
            : missingGroups.length === 0
              ? []
              : [command('other', 'usermod', '--append', '--groups', GROUPS.join(','), '--', USER)]),
        // The folders an install's files go in; an update's is there already.
        ...(request.action !== 'install' || files.length === 0
          ? []
          : folders.map((folder) => command('other', 'install', '-d', '-m', '0755', '--', folder))),
        ...files,
        ...(files.some((one) => one.path === SUDOERS) ? [command('validate', 'visudo', '-cf', SUDOERS)] : []),
      ],
    };
  },
};

/** The provisioning module (deploy Phase 3 plan §3.4): on when the profile turns it on, as the area's `install`. */
export const monitorAccessModule: ProvisionModule = {
  paths: () => PATHS,
  check({ profile, facts, live }) {
    if (profile.monitorAccess !== true) return null;
    const found = facts.users.get(USER);
    // The logs the helper may read stay as they are: the monitor applet changes them with `apply`.
    const sources = parseSources(managedBody(live, SOURCES) ?? '');
    const wanted = installFiles(profile.authorizedKeys, sources);
    return {
      found: found === undefined ? `No ${USER} login` : `${USER} exists`,
      done:
        found !== undefined &&
        GROUPS.every((group) => found.groups.includes(group)) &&
        wanted.every((one) => managedBody(live, one.path) === one.body),
      requests: [{ area: 'monitorAccess', action: 'install', keys: profile.authorizedKeys, sources }],
    };
  },
};
