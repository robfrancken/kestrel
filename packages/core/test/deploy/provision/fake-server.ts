import type { SshSession } from '@suite/ssh';

import { READ_HEADER } from '#core/applets/deploy/changes/read';
import { LOGIN_KEYS_HEADER } from '#core/applets/deploy/provision/keys';
import { PROVISION_FACTS_HEADER } from '#core/applets/deploy/provision/facts';
import { PROBE_HEADER } from '#core/servers/probe';

// A fake Server for the provisioning tests: it answers the probe, the engine's file read, the provisioning facts and
// the login's keys by their header lines, from what the test sets, and records every script it ran.

export interface FakeHost {
  /** `<id> <version>`, as os-release says. */
  os: string;
  pretty: string;
  privilege: 'root' | 'sudo' | 'sudoPassword' | 'none';
  /** PHP versions with their FPM state, and the CLI's. */
  php: [string, 'active' | 'inactive'][];
  cli: string | null;
  systemd: boolean;
  apt: boolean;
  swapKb: number;
  rootFs: string;
  timezone: string;
  ntp: boolean;
  zones: Set<string>;
  connection: string;
  packages: Set<string>;
  /** Units and whether each is enabled and active. */
  units: Map<string, [boolean, boolean]>;
  /** Each user's uid, groups (its primary one first), NOPASSWD in sudo, and shell (/bin/bash when not set). */
  users: Map<string, { uid: number; groups: string; nopasswd: boolean; shell?: string }>;
  wwwOwner: string;
  wwwLink: boolean;
  match: boolean;
  sshd: Map<string, Map<string, string>>;
  /** Managed files by path: their whole text, header included. */
  files: Map<string, string>;
  /** The login's ~/.ssh/authorized_keys, or null without one. */
  loginKeys: string | null;
  scripts: string[];
}

export function freshHost(patch: Partial<FakeHost> = {}): FakeHost {
  return {
    os: 'ubuntu 24.04',
    pretty: 'Ubuntu 24.04.1 LTS',
    privilege: 'root',
    php: [],
    cli: null,
    systemd: true,
    apt: true,
    swapKb: 0,
    rootFs: 'ext4',
    timezone: 'Etc/UTC',
    ntp: true,
    zones: new Set(['UTC', 'Etc/UTC', 'Europe/Berlin']),
    connection: '192.168.4.7 51234 10.0.0.5 22',
    packages: new Set(['curl', 'git', 'ca-certificates', 'ufw', 'software-properties-common']),
    units: new Map(),
    users: new Map([['root', { uid: 0, groups: 'root', nopasswd: false }]]),
    wwwOwner: 'root',
    wwwLink: false,
    match: false,
    sshd: new Map(),
    files: new Map(),
    loginKeys: null,
    scripts: [],
    ...patch,
  };
}

/** `bash -c '<script>'` as the core sends it. */
const unwrap = (command: string): string =>
  command.startsWith("bash -c '") ? command.slice("bash -c '".length, -1).replace(/'\\''/g, "'") : command;

const calls = (script: string, fn: string): string[] =>
  [...script.matchAll(new RegExp(`^${fn} '([^']+)'$`, 'gm'))].map((match) => match[1] ?? '');

function answer(host: FakeHost, script: string): string {
  const marker = /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';
  const lines: string[] = [];
  const say = (...fields: (string | number)[]) =>
    lines.push(`\u001e${marker}\u001f${fields.join('\u001f')}\n`);
  const root = host.privilege === 'root' || host.privilege === 'sudo';
  if (script.startsWith(PROBE_HEADER)) {
    const [id = '', version = ''] = host.os.split(' ');
    say('os.id', id);
    say('os.version', version);
    say('os.pretty', host.pretty);
    say('memory', '2014000 1500000');
    say('disk', '40000000 30000000');
    say('uid', host.privilege === 'root' ? '0' : '1000');
    say('home', host.privilege === 'root' ? '/root' : '/home/ubuntu');
    say('groups', host.privilege === 'root' ? 'root' : 'ubuntu sudo');
    say('sudo.exit', host.privilege === 'sudo' ? '0' : '1');
    say('sudo.message', host.privilege === 'sudoPassword' ? 'sudo: a password is required' : '');
    for (const [v, fpm] of host.php) say('php', v, fpm);
    say('php.cli', host.cli === null ? '' : `/usr/bin/php${host.cli}`);
  } else if (script.startsWith(READ_HEADER)) {
    for (const path of calls(script, 'one')) {
      const text = host.files.get(path);
      say(
        'file',
        path,
        ...(text === undefined ? ['absent'] : ['file', Buffer.from(text).toString('base64')]),
      );
    }
  } else if (script.startsWith(PROVISION_FACTS_HEADER)) {
    if (host.systemd) say('systemd', 'yes');
    if (host.apt) say('apt', 'yes');
    say('swap', host.swapKb);
    say('rootfs', host.rootFs);
    say('tz', host.timezone);
    say('ntp', host.ntp ? 'yes' : 'no');
    const zone = /Z='([^']*)'/.exec(script)?.[1] ?? '';
    if (host.zones.has(zone)) say('zone', 'yes');
    say('conn', host.connection);
    for (const name of calls(script, 'pkg'))
      say('pkg', name, host.packages.has(name) ? 'install ok installed' : '');
    for (const name of calls(script, 'unit')) {
      const [enabled, active] = host.units.get(name) ?? [false, false];
      say('unit', name, enabled ? 'enabled' : 'disabled', active ? 'active' : 'inactive');
    }
    for (const name of calls(script, 'user')) {
      const user = host.users.get(name);
      if (user)
        say(
          'user',
          name,
          user.uid,
          user.groups.slice(0, 512),
          root && user.nopasswd ? 'yes' : '',
          user.groups.split(' ').some((group) => ['sudo', 'admin', 'wheel'].includes(group)) ? 'yes' : '',
          user.groups.split(' ')[0] ?? '',
          user.shell ?? '/bin/bash',
        );
    }
    // A user's own group is there with the user, as useradd --user-group makes it.
    for (const name of calls(script, 'grp')) if (host.users.has(name)) say('group', name);
    say('www', host.wwwOwner, host.wwwLink ? 'link' : '');
    if (root && host.match) say('match', 'yes');
    if (root)
      for (const login of calls(script, 'login'))
        for (const [keyword, value] of host.sshd.get(login) ?? []) say('sshd', login, keyword, value);
    say('node', '');
  } else if (script.startsWith(LOGIN_KEYS_HEADER)) {
    if (host.loginKeys !== null) say('keys', Buffer.from(host.loginKeys).toString('base64'));
  } else throw new Error(`The fake Server doesn’t know this script: ${script.split('\n')[0]}`);
  return lines.join('');
}

export function fakeSession(host: FakeHost): SshSession {
  return {
    exec: (command) =>
      // A script the fake doesn't know rejects, as an unknown command would fail.
      new Promise((resolve) => {
        const script = unwrap(command);
        host.scripts.push(script);
        resolve({ stdout: answer(host, script), stderr: '', code: 0 });
      }),
    spawn: () => Promise.reject(new Error('not used')),
    close: () => Promise.resolve(),
  };
}

/** The first line of each script the host ran. */
export const headers = (host: FakeHost): string[] =>
  host.scripts.map((script) => script.split('\n')[0] ?? '');
