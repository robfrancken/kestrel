import { brand } from '@suite/brand';
import type { MonitorAccessChangeRequest, Server, ServerProbe } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { keepLive } from '#core/applets/deploy/changes/areas/keep-live';
import {
  MONITOR_ACCESS_HEADER,
  monitorAccess,
  monitorAccessScript,
  parseMonitorAccess,
  type MonitorAccessFacts,
} from '#core/applets/deploy/changes/areas/monitor-access';
import { bodyHash, parseManaged, stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { checkOperations } from '#core/applets/deploy/changes/script';
import { isManagedPath, managedArea } from '#core/applets/deploy/changes/templates';
import { helperBody, sudoersBody } from '#core/servers/monitor-read';
import { asOperations } from '../provision/fixtures';

// The monitor login's area (monitor applet design §4.2 and §4.8, MON-29, D25; WP 16.14): `install` makes the key-only
// <exe>-monitor user in adm and systemd-journal only, its keys, the read helper, its sources and last its one sudoers
// line, checked by visudo; `apply` rewrites the sources alone; `remove` takes the sudoers line away first. A user of
// that name it didn't make is refused, and every command is one of the engine's fixed shapes.

const exe = brand.executableName;
const USER = `${exe}-monitor`;
const SUDOERS = `/etc/sudoers.d/${exe}-monitor`;
const HELPER = `/usr/local/lib/${exe}/monitor-read`;
const SOURCES = `/etc/${exe}/monitor-sources.conf`;
const KEYS = `/etc/ssh/${exe}-keys/${USER}`;
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILbSUuynPOmzFlTpLTR43DeKPIc8F00BIzTjYIjvpcRk you@laptop';
const AUTH = { id: '/var/log/auth.log', path: '/var/log/auth.log' };
const MARKER = '0123456789abcdef0123456789abcdef';

const server = { id: 'srv1', name: 'web-1', user: 'root', environment: 'production' } as Server;
const probe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04' },
  supported: true,
} as ServerProbe;
const INSTALL: Extract<MonitorAccessChangeRequest, { action: 'install' }> = {
  area: 'monitorAccess',
  action: 'install',
  keys: [KEY],
  sources: [],
};

const managed = (path: string, body: string): LiveFile => {
  const text = stampHeader(path, body, null);
  return { kind: 'file', text, hash: bodyHash(text) };
};
const fresh: MonitorAccessFacts = { user: null, rootKeys: true };

function plan(
  request: MonitorAccessChangeRequest,
  inspected: MonitorAccessFacts = fresh,
  live: Map<string, LiveFile> = new Map(),
) {
  const planned = monitorAccess.plan({
    request,
    server,
    probe,
    privilege: 'root',
    environment: null,
    appUser: null,
    live,
    inspected,
  });
  // Every operation passes the engine's own check where it meets bash.
  checkOperations(asOperations(planned.operations));
  return planned;
}
const argvs = (operations: readonly PlannedOperation[]) =>
  operations.flatMap((op) => (op.kind === 'command' ? [op.argv] : []));
const files = (operations: readonly PlannedOperation[]) =>
  operations.flatMap((op) =>
    op.kind === 'file' ? [[op.path, op.mode, op.body === null ? 'removed' : 'written']] : [],
  );

/** The four files as an install left them, with `sources`. */
function installed(sources = [AUTH]): Map<string, LiveFile> {
  const done = plan({ ...INSTALL, sources });
  return new Map(
    done.operations.flatMap((op) =>
      op.kind === 'file' && op.body !== null ? [[op.path, managed(op.path, op.body)]] : [],
    ),
  );
}

describe('the monitor login', () => {
  it('is an area of its own, writing only its managed files', () => {
    expect(AREAS.monitorAccess).toBe(monitorAccess);
    for (const path of [SUDOERS, HELPER, SOURCES, KEYS]) expect(isManagedPath(path), path).toBe(true);
    expect([SUDOERS, HELPER, SOURCES].map(managedArea)).toEqual([
      'monitorAccess',
      'monitorAccess',
      'monitorAccess',
    ]);
  });

  it('installs the user in adm and systemd-journal only, then its files, the sudoers line last and checked', () => {
    const { operations, riskClass, guard } = plan({ ...INSTALL, sources: [AUTH] });
    expect(riskClass).toBe('provision');
    expect(guard).toBeUndefined();
    expect(argvs(operations)).toEqual([
      [
        'useradd',
        '--system',
        '--create-home',
        '--home-dir',
        `/var/lib/${USER}`,
        '--shell',
        '/bin/bash',
        '--groups',
        'adm,systemd-journal',
        '--',
        USER,
      ],
      ['install', '-d', '-m', '0755', '--', `/etc/ssh/${exe}-keys`],
      ['install', '-d', '-m', '0755', '--', `/usr/local/lib/${exe}`],
      ['install', '-d', '-m', '0755', '--', `/etc/${exe}`],
      ['visudo', '-cf', SUDOERS],
    ]);
    expect(files(operations)).toEqual([
      [KEYS, '0644', 'written'],
      [HELPER, '0755', 'written'],
      [SOURCES, '0644', 'written'],
      [SUDOERS, '0440', 'written'],
    ]);
    const body = (path: string) => operations.find((op) => op.kind === 'file' && op.path === path);
    const sudoers = body(SUDOERS);
    // One line: the helper alone, as root, with no argument and no wildcard.
    expect(sudoers?.kind === 'file' ? sudoers.body : null).toBe(`${USER} ALL=(root) NOPASSWD: ${HELPER}\n`);
    const sources = body(SOURCES);
    expect(sources?.kind === 'file' ? sources.body : null).toBe('/var/log/auth.log\t/var/log/auth.log\n');
    expect(JSON.stringify(operations)).not.toMatch(/\bdocker\b.*--groups|--groups[^"]*docker/);
  });

  it('keeps the helper’s #! line first, so sudo can run it, with the managed header after it', () => {
    const text = stampHeader(HELPER, helperBody(), null);
    expect(text.split('\n')[0]).toBe('#!/bin/bash -p');
    expect(text.split('\n')[1]).toMatch(new RegExp(`^# ${exe}-managed v1 sha256:[0-9a-f]{64}`));
    expect(parseManaged(text)).toMatchObject({ hash: bodyHash(helperBody()), body: helperBody() });
    expect(helperBody()).toContain(`MONITOR_READ_SOURCES='${SOURCES}'`);
    expect(sudoersBody().split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('changes nothing once it is in place, and adds only the groups a user it made lost', () => {
    const live = installed();
    const user = { uid: 998, groups: [USER, 'adm', 'systemd-journal'] };
    expect(plan({ ...INSTALL, sources: [AUTH] }, { user, rootKeys: true }, live).operations).toEqual([]);
    expect(
      argvs(
        plan({ ...INSTALL, sources: [AUTH] }, { user: { uid: 998, groups: [USER] }, rootKeys: true }, live)
          .operations,
      ),
    ).toEqual([['usermod', '--append', '--groups', 'adm,systemd-journal', '--', USER]]);
  });

  it('updates the sources alone, with nothing to run', () => {
    const user = { uid: 998, groups: [USER, 'adm', 'systemd-journal'] };
    const { operations } = plan(
      { area: 'monitorAccess', action: 'apply', sources: [] },
      { user, rootKeys: true },
      installed(),
    );
    expect(files(operations)).toEqual([[SOURCES, '0644', 'written']]);
    expect(argvs(operations)).toEqual([]);
  });

  it('removes the sudoers line first, then the helper, its sources and the keys, then the user', () => {
    const user = { uid: 998, groups: [USER] };
    const { operations } = plan(
      { area: 'monitorAccess', action: 'remove' },
      { user, rootKeys: true },
      installed(),
    );
    expect(files(operations)).toEqual([
      [SUDOERS, '0440', 'removed'],
      [HELPER, '0755', 'removed'],
      [SOURCES, '0644', 'removed'],
      [KEYS, '0644', 'removed'],
    ]);
    expect(argvs(operations)).toEqual([['userdel', '--force', '--remove', '--', USER]]);
  });

  it('refuses a user it didn’t make, a change before an install, and sshd that doesn’t read root’s keys', () => {
    const someone = { user: { uid: 1001, groups: [USER] }, rootKeys: true };
    for (const request of [INSTALL, { area: 'monitorAccess', action: 'remove' } as const])
      expect(() => plan(request, someone)).toThrow(
        expect.objectContaining({ data: { reason: 'monitorUserExists' } }),
      );
    const changes: MonitorAccessChangeRequest[] = [
      { area: 'monitorAccess', action: 'apply', sources: [] },
      { area: 'monitorAccess', action: 'remove' },
    ];
    for (const request of changes)
      expect(() => plan(request)).toThrow(expect.objectContaining({ data: { reason: 'notManaged' } }));
    expect(() => plan(INSTALL, { user: null, rootKeys: false })).toThrow(
      expect.objectContaining({ data: { reason: 'sshdOverridden' } }),
    );
  });

  it('never keeps a hand edit to what root may run or read', () => {
    for (const path of [SUDOERS, HELPER, SOURCES])
      expect(() => keepLive.reads({ area: 'keepLive', path }, null)).toThrow(
        expect.objectContaining({ data: { reason: 'notManaged' } }),
      );
  });

  it('reads the user and where sshd reads its keys, as root, read-only', () => {
    const script = monitorAccessScript(MARKER, 'sudo');
    expect(script.startsWith(MONITOR_ACCESS_HEADER)).toBe(true);
    expect(script).toContain(`U='${USER}'`);
    expect(script).toContain('r sshd -T -C');
    const frame = (...fields: string[]) => `\u001e${MARKER}\u001f${fields.join('\u001f')}`;
    expect(
      parseMonitorAccess(
        [
          frame('user', '998', `${USER} adm systemd-journal`),
          frame('keys', `.ssh/authorized_keys /etc/ssh/${exe}-keys/%u`),
        ].join('\n'),
        MARKER,
      ),
    ).toEqual({ user: { uid: 998, groups: [USER, 'adm', 'systemd-journal'] }, rootKeys: true });
    expect(parseMonitorAccess(frame('keys', '.ssh/authorized_keys'), MARKER)).toEqual({
      user: null,
      rootKeys: false,
    });
  });
});
