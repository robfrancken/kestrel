import {
  MONITOR_PLANNED_PACKAGES_MAX,
  ServerChangeRequestSchema,
  type Server,
  type ServerChangeRequest,
  type ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import type { AreaInput, ServerServes } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { reboot } from '#core/applets/deploy/changes/areas/reboot';
import { restart } from '#core/applets/deploy/changes/areas/restart';
import { updates } from '#core/applets/deploy/changes/areas/updates';
import {
  cancelReboot,
  REBOOT_CANCEL_HEADER,
  REBOOT_CHECK_HEADER,
  RESTART_CHECK_HEADER,
  UPDATES_REFRESH_HEADER,
  UPDATES_SIMULATE_HEADER,
  type RebootRead,
  type RestartRead,
  type UpdatesRead,
} from '#core/applets/deploy/changes/areas/upkeep-read';
import {
  checkOperations,
  PINS_PER_COMMAND,
  REBOOT_ARGV,
  UPGRADE_ARGV,
} from '#core/applets/deploy/changes/script';

// A server's upkeep through deploy's engine (monitor applet design §4.9, MON-32–MON-34; WP 16.18): updates planned
// from apt's own simulation and pinned to its versions, a reboot a minute out, and a restart of running services. The
// areas read the Server through their own scripts (upkeep-read.ts), here a fake session that answers by header.

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'production' } as Server;
const probe = { os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' } } as ServerProbe;

type Updates = Extract<ServerChangeRequest, { area: 'updates' }>;
type Restart = Extract<ServerChangeRequest, { area: 'restart' }>;

/** `bash -c '<script>'` as the core sends it. */
const unwrap = (command: string): string => command.slice("bash -c '".length, -1).replace(/'\\''/g, "'");

/** A Server that answers each upkeep script by its header with the framed lines (or exit code) the test gives. */
function fakeServer(answers: Record<string, { lines?: string[][]; code?: number }>) {
  const scripts: string[] = [];
  const session = {
    exec: (command: string) => {
      const script = unwrap(command);
      scripts.push(script);
      const marker = /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';
      const header = Object.keys(answers).find((key) => script.startsWith(key));
      const answer = header === undefined ? { code: 127 } : answers[header]!;
      const stdout = (answer.lines ?? [])
        .map((fields) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`)
        .join('');
      return Promise.resolve({ stdout: `a login banner\n${stdout}`, stderr: '', code: answer.code ?? 0 });
    },
  } as unknown as SshSession;
  return { session, scripts };
}

const inspect = <R extends ServerChangeRequest, F>(
  module: { inspect?: (input: never) => Promise<F> },
  request: R,
  session: SshSession,
  privilege: 'root' | 'sudo' = 'sudo',
) => (module.inspect as (input: unknown) => Promise<F>)({ session, server, probe, privilege, request });

const input = <R extends ServerChangeRequest, F>(
  request: R,
  inspected: F,
  serves?: ServerServes,
): AreaInput<R, F> => ({
  request,
  server,
  probe,
  privilege: 'sudo',
  environment: null,
  appUser: null,
  live: new Map(),
  inspected,
  ...(serves === undefined ? {} : { serves }),
});

const SECURITY = 'Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security';
const inst = (name: string, from: string | null, to: string, origin = SECURITY) =>
  `Inst ${name} ${from === null ? '' : `[${from}] `}(${to} ${origin} [amd64])`;

describe('the updates area', () => {
  const security: Updates = { area: 'updates', packages: 'security' };

  it('is the engine’s updates area, reads no file, and asks which environments the server serves', () => {
    expect(AREAS.updates).toBe(updates);
    expect(updates.reads(security, null)).toEqual({ paths: [], appUser: false, serves: true });
    // The contract checks each name; the area checks again before any goes into a script.
    expect(() => updates.reads({ area: 'updates', packages: ['-o', 'openssl'] }, null)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('refreshes apt’s lists as root, picks the security updates, and simulates installing them as the job will', async () => {
    const { session, scripts } = fakeServer({
      [UPDATES_REFRESH_HEADER]: {
        lines: [
          ['refreshed', '1794124800'],
          ['site', 'http://archive.ubuntu.com/ubuntu/'],
          ['site', 'http://security.ubuntu.com/ubuntu/'],
          ['site', 'file:/srv/apt-test'],
          ['apt', inst('openssl', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5')],
          ['apt', inst('curl', '8.5.0-2ubuntu10.4', '8.5.0-2ubuntu10.5', 'Ubuntu:24.04/noble-updates')],
          ['apt', inst('linux-image-6.8.0-50-generic', null, '6.8.0-50.51')],
          ['status', '0'],
        ],
      },
      [UPDATES_SIMULATE_HEADER]: {
        lines: [
          ['apt', inst('libssl3t64', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5')],
          ['apt', inst('openssl', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5')],
          ['status', '0'],
        ],
      },
    });
    const read = await inspect<Updates, UpdatesRead>(updates, security, session);
    expect(read).toEqual({
      refreshedAt: '2026-11-08T08:00:00.000Z',
      packages: [
        { name: 'libssl3t64', from: '3.0.13-0ubuntu3.4', to: '3.0.13-0ubuntu3.5', security: true },
        { name: 'openssl', from: '3.0.13-0ubuntu3.4', to: '3.0.13-0ubuntu3.5', security: true },
      ],
      removes: [],
      hosts: ['archive.ubuntu.com', 'security.ubuntu.com'],
    });
    const [refresh = '', simulate = ''] = scripts;
    expect(refresh).toContain('r() { sudo -n -- "$@"; }');
    expect(refresh).toContain(
      'r env DEBIAN_FRONTEND=noninteractive apt-get -q -o DPkg::Lock::Timeout=60 update',
    );
    expect(refresh).toContain('apt-get -s -o Debug::NoLocking=1 dist-upgrade');
    // Only the security update the full upgrade lists is simulated, as the SSH user: no root for a simulation.
    expect(simulate).toContain(
      "apt-get -s -o Debug::NoLocking=1 install --only-upgrade -o Dpkg::Options::=--force-confold 'openssl'",
    );
    expect(simulate).not.toContain('sudo');
    expect(simulate).not.toContain('curl');
  });

  it('takes every update for `all`, and only the packages named otherwise, with no full upgrade to pick from', async () => {
    const all = fakeServer({
      [UPDATES_REFRESH_HEADER]: {
        lines: [
          ['refreshed', '1794124800'],
          ['apt', inst('openssl', '1.0', '1.1')],
          ['apt', inst('curl', '8.5.0', '8.5.1', 'Ubuntu:24.04/noble-updates')],
          ['status', '0'],
        ],
      },
      [UPDATES_SIMULATE_HEADER]: { lines: [['status', '0']] },
    });
    await inspect<Updates, UpdatesRead>(updates, { area: 'updates', packages: 'all' }, all.session, 'root');
    expect(all.scripts[0]).toContain('r() { "$@"; }');
    expect(all.scripts[0]).not.toContain('sudo');
    expect(all.scripts[1]).toContain("'openssl' 'curl'");

    const named = fakeServer({
      [UPDATES_REFRESH_HEADER]: { lines: [['refreshed', '1794124800']] },
      [UPDATES_SIMULATE_HEADER]: { lines: [['status', '0']] },
    });
    await inspect<Updates, UpdatesRead>(updates, { area: 'updates', packages: ['nginx'] }, named.session);
    expect(named.scripts[0]).not.toContain('dist-upgrade');
    expect(named.scripts[1]).toContain("'nginx'");
  });

  it('simulates nothing when nothing is pending', async () => {
    const { session, scripts } = fakeServer({
      [UPDATES_REFRESH_HEADER]: {
        lines: [
          ['refreshed', '1794124800'],
          ['status', '0'],
        ],
      },
    });
    const read = await inspect<Updates, UpdatesRead>(updates, security, session);
    expect(read.packages).toEqual([]);
    expect(scripts).toHaveLength(1);
  });

  it.each([
    ['apt’s lists can’t be refreshed', [['refreshed', 'failed']], [['status', '0']]],
    ['the simulation fails', [['refreshed', '1794124800']], [['status', '100']]],
    [
      'apt lists a package it can’t pin',
      [['refreshed', '1794124800']],
      [
        ['apt', inst('libc6:i386', '2.39-0ubuntu8.3', '2.39-0ubuntu8.4')],
        ['status', '0'],
      ],
    ],
    [
      'apt lists a version it can’t pin',
      [['refreshed', '1794124800']],
      [
        ['apt', inst('openssl', '1.0', '1.1;rm')],
        ['status', '0'],
      ],
    ],
  ])('fails, naming nothing the server said, when %s', async (_, refresh, simulate) => {
    const { session } = fakeServer({
      [UPDATES_REFRESH_HEADER]: { lines: refresh },
      [UPDATES_SIMULATE_HEADER]: { lines: simulate },
    });
    const error = await inspect<Updates, UpdatesRead>(
      updates,
      { area: 'updates', packages: ['openssl'] },
      session,
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'TOOL_FAILED' });
    expect(String((error as Error).message)).not.toMatch(/i386|rm/);
  });

  const read = (packages: UpdatesRead['packages'], removes: string[] = []): UpdatesRead => ({
    refreshedAt: '2026-11-14T10:00:00.000Z',
    packages,
    removes,
    hosts: ['security.ubuntu.com'],
  });
  const pkg = (name: string, to = '1.1', from: string | null = '1.0', isSecurity = true) => ({
    name,
    from,
    to,
    security: isSecurity,
  });

  it('pins every package the simulation installs, new dependencies too, at the provision rung', () => {
    const planned = updates.plan(
      input(
        security,
        read([pkg('openssl', '3.0.13-0ubuntu3.5'), pkg('linux-image-6.8.0-50-generic', '6.8.0-50.51', null)]),
      ),
    );
    expect(planned).toEqual({
      riskClass: 'provision',
      operations: [
        {
          kind: 'command',
          argv: [...UPGRADE_ARGV, 'openssl=3.0.13-0ubuntu3.5', 'linux-image-6.8.0-50-generic=6.8.0-50.51'],
          why: 'install',
        },
      ],
      warnings: ['packagesStay', 'rebootAfter'],
      serverReaches: ['security.ubuntu.com'],
      detail: {
        area: 'updates',
        packages: [
          pkg('openssl', '3.0.13-0ubuntu3.5'),
          pkg('linux-image-6.8.0-50-generic', '6.8.0-50.51', null),
        ],
        refreshedAt: '2026-11-14T10:00:00.000Z',
      },
    });
    expect(updates.plan(input(security, read([pkg('libc6')]))).warnings).toContain('rebootAfter');
    expect(updates.plan(input(security, read([pkg('curl')]))).warnings).toEqual(['packagesStay']);
  });

  it('splits a long list into commands the engine allows', () => {
    const packages = Array.from({ length: PINS_PER_COMMAND * 2 + 1 }, (_, i) => pkg(`lib${i}x`));
    const { operations } = updates.plan(input(security, read(packages)));
    expect(
      operations.map((op) => (op.kind === 'command' ? op.argv.length - UPGRADE_ARGV.length : 0)),
    ).toEqual([PINS_PER_COMMAND, PINS_PER_COMMAND, 1]);
    expect(() =>
      checkOperations(
        operations.map((op) => ({ ...op, sudo: true }) as Parameters<typeof checkOperations>[0][0]),
      ),
    ).not.toThrow();
  });

  it('refuses updates that would remove a package, nothing to update, or more than a plan holds', () => {
    expect(() => updates.plan(input(security, read([pkg('openssl')], ['libfoo1'])))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'updatesWouldRemove' } }),
    );
    expect(() => updates.plan(input(security, read([])))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'noUpdates' } }),
    );
    const many = Array.from({ length: MONITOR_PLANNED_PACKAGES_MAX + 1 }, (_, i) => pkg(`lib${i}x`));
    expect(() => updates.plan(input(security, read(many)))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});

describe('the reboot area', () => {
  const request = { area: 'reboot' } as const;
  const serves: ServerServes = {
    environments: [{ projectId: 'p1', environmentKey: 'production' }],
    siblings: [{ serverId: 'srv2', name: 'web-2' }],
  };

  it('is the engine’s reboot area, and takes nothing but its area', () => {
    expect(AREAS.reboot).toBe(reboot);
    expect(reboot.reads(request, null)).toEqual({ paths: [], appUser: false, serves: true });
    expect(ServerChangeRequestSchema.safeParse({ area: 'reboot', at: 'now' }).success).toBe(false);
  });

  it('reads the kernel it should come back with and the services that will stop, without root', async () => {
    const { session, scripts } = fakeServer({
      [REBOOT_CHECK_HEADER]: {
        lines: [
          ['kernel', '6.8.0-50-generic'],
          ['unit', 'nginx.service'],
          ['unit', 'php8.3-fpm.service'],
          ['unit', 'not a unit'],
        ],
      },
    });
    expect(await inspect<typeof request, RebootRead>(reboot, request, session)).toEqual({
      kernel: '6.8.0-50-generic',
      stops: ['nginx.service', 'php8.3-fpm.service'],
    });
    expect(scripts[0]).toContain('sort -V');
    expect(scripts[0]).not.toContain('sudo');
  });

  it('schedules a reboot a minute out, and warns when other servers serve the same environment', () => {
    const inspected: RebootRead = { kernel: '6.8.0-50-generic', stops: ['nginx.service'] };
    expect(reboot.plan(input(request, inspected, serves))).toEqual({
      riskClass: 'provision',
      operations: [{ kind: 'command', argv: [...REBOOT_ARGV], why: 'other' }],
      warnings: ['rebootOneAtATime'],
      detail: { area: 'reboot', stops: ['nginx.service'], kernel: '6.8.0-50-generic', ...serves },
    });
    expect(reboot.plan(input(request, inspected, { ...serves, siblings: [] })).warnings).toEqual([]);
  });

  it('cancels a scheduled reboot as root, and refuses noRebootScheduled when none is', async () => {
    const scheduled = fakeServer({ [REBOOT_CANCEL_HEADER]: { code: 0 } });
    await cancelReboot(scheduled.session, 'sudo', server);
    expect(scheduled.scripts[0]).toContain('MODE=reboot');
    expect(scheduled.scripts[0]).toContain('r() { sudo -n -- "$@"; }');
    expect(scheduled.scripts[0]).toContain('r shutdown -c');

    const none = fakeServer({ [REBOOT_CANCEL_HEADER]: { code: 3 } });
    await expect(cancelReboot(none.session, 'root', server)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noRebootScheduled' },
    });
    const failed = fakeServer({ [REBOOT_CANCEL_HEADER]: { code: 1 } });
    await expect(cancelReboot(failed.session, 'root', server)).rejects.toMatchObject({ code: 'TOOL_FAILED' });
  });
});

describe('the restart area', () => {
  const request: Restart = { area: 'restart', units: ['nginx.service', 'php8.3-fpm.service'] };
  const running: RestartRead = new Map([
    ['nginx.service', { load: 'loaded', active: 'active' }],
    ['php8.3-fpm.service', { load: 'loaded', active: 'active' }],
  ]);

  it('is the engine’s restart area, and refuses a unit whose restart would end the session or the system', () => {
    expect(AREAS.restart).toBe(restart);
    expect(restart.reads(request, null)).toEqual({ paths: [], appUser: false, serves: true });
    for (const unit of ['ssh.service', 'dbus.service', 'systemd-logind.service', 'getty@tty1.service'])
      expect(() => restart.reads({ area: 'restart', units: [unit] }, null), unit).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unitNotRestartable' } }),
      );
  });

  it('reads whether each unit is a service there, and running', async () => {
    const { session, scripts } = fakeServer({
      [RESTART_CHECK_HEADER]: {
        lines: [
          ['unit', 'nginx.service', 'LoadState', 'loaded'],
          ['unit', 'nginx.service', 'ActiveState', 'active'],
          ['unit', 'php8.3-fpm.service', 'LoadState', 'not-found'],
          ['unit', 'php8.3-fpm.service', 'ActiveState', 'inactive'],
          ['unit', 'other.service', 'LoadState', 'loaded'],
        ],
      },
    });
    expect(await inspect<Restart, RestartRead>(restart, request, session)).toEqual(
      new Map([
        ['nginx.service', { load: 'loaded', active: 'active' }],
        ['php8.3-fpm.service', { load: 'not-found', active: 'inactive' }],
      ]),
    );
    expect(scripts[0]).toContain("U=('nginx.service' 'php8.3-fpm.service')");
    expect(scripts[0]).not.toContain('sudo');
  });

  it('restarts each running service, at the execute rung', () => {
    expect(restart.plan(input(request, running))).toEqual({
      riskClass: 'execute',
      operations: [
        { kind: 'command', argv: ['systemctl', 'restart', 'nginx.service'], why: 'restart' },
        { kind: 'command', argv: ['systemctl', 'restart', 'php8.3-fpm.service'], why: 'restart' },
      ],
      detail: { area: 'restart', units: ['nginx.service', 'php8.3-fpm.service'] },
    });
  });

  it.each([
    ['isn’t a service there', { load: 'not-found', active: 'inactive' }],
    ['isn’t running', { load: 'loaded', active: 'inactive' }],
  ])('refuses unitNotRestartable for a unit that %s', (_, state) => {
    const read: RestartRead = new Map([...running, ['php8.3-fpm.service', state]]);
    expect(() => restart.plan(input(request, read))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unitNotRestartable' } }),
    );
  });
});
