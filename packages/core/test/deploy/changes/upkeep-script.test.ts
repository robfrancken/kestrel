import { brand } from '@suite/brand';
import type { ServerOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildJobScript,
  checkOperations,
  isRestartable,
  PINS_PER_COMMAND,
  REBOOT_ARGV,
  UPGRADE_ARGV,
} from '#core/applets/deploy/changes/script';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';

// A server's upkeep where it meets bash (monitor applet design §4.9, WP 16.18): updates pinned to the versions the plan
// found, with local config files kept; a reboot a minute out; a restart of named services. Each argv is allowed only
// in its exact shape, and an upgrade or a reboot is a change set of its own.

const exe = brand.executableName;

const command = (argv: readonly string[], why: 'install' | 'restart' | 'other' | 'stop' = 'install') =>
  ({ kind: 'command', argv: [...argv], sudo: true, why }) as ServerOperation;
const upgrade = (...pins: string[]) => command([...UPGRADE_ARGV, ...pins]);
const RESTART = (unit: string) => command(['systemctl', 'restart', unit], 'restart');

function build(operations: ServerOperation[]) {
  const runDir = jobRunDir('/home/deploy', 'job_1');
  return buildJobScript({
    jobId: 'job_1',
    marker: '0123456789abcdef0123456789abcdef',
    files: jobFiles(runDir),
    lockDir: '/run/lock/x-server',
    by: 'Ada',
    privilege: 'sudo',
    operations,
  });
}

describe('updates', () => {
  it('upgrades only installed packages, each pinned to a version, with local config files kept', () => {
    expect(UPGRADE_ARGV).toEqual([
      'apt-get',
      'install',
      '--only-upgrade',
      '-y',
      '-o',
      'Dpkg::Options::=--force-confold',
    ]);
    expect(PINS_PER_COMMAND).toBe(64 - UPGRADE_ARGV.length);
    expect(checkOperations([upgrade('openssl=3.0.13-0ubuntu3.5', 'libssl3t64=3.0.13-0ubuntu3.5')])).toEqual([
      'before',
    ]);
    expect(checkOperations([upgrade('linux-image-generic=1:6.8.0.50.50~24.04')])).toEqual(['before']);
  });

  it.each([
    ['an unpinned package', [...UPGRADE_ARGV, 'openssl']],
    ['a version a shell could read', [...UPGRADE_ARGV, 'openssl=1.0;rm']],
    ['a name that reads as an option', [...UPGRADE_ARGV, '-openssl=1.0']],
    ['an option of its own', [...UPGRADE_ARGV, '-o', 'APT::Get::AllowUnauthenticated=true', 'openssl=1.0']],
    ['no package', [...UPGRADE_ARGV]],
    ['no --only-upgrade or kept config', ['apt-get', 'install', '-y', 'openssl=1.0']],
    ['a removal', ['apt-get', 'remove', '-y', 'openssl']],
    ['the same package twice', [...UPGRADE_ARGV, 'openssl=1.0', 'openssl=1.1']],
  ])('refuses %s', (_, argv) => {
    expect(() => checkOperations([command(argv)])).toThrow();
  });

  it('is a change set of its own: install commands only, each package in one of them', () => {
    expect(checkOperations([upgrade('openssl=1.0'), upgrade('curl=8.5.0')])).toEqual(['before', 'before']);
    expect(() => checkOperations([upgrade('openssl=1.0'), RESTART('nginx.service')])).toThrow();
    expect(() => checkOperations([command([...UPGRADE_ARGV, 'openssl=1.0'], 'other')])).toThrow();
    expect(() => checkOperations([upgrade('openssl=1.0'), upgrade('openssl=1.0')])).toThrow();
  });

  it('simulates the updates again before installing, then installs each command through apt’s own options', () => {
    const { text, steps } = build([upgrade('openssl=3.0.13-0ubuntu3.5'), upgrade('curl=8.5.0-2ubuntu10.5')]);
    expect(steps).toEqual(['lock', 'verify', 'commands', 'unlock']);
    expect(text).toContain("JOB_PINS=('openssl=3.0.13-0ubuntu3.5' 'curl=8.5.0-2ubuntu10.5')");
    expect(
      text.endsWith(
        [
          'job_lock',
          'job_verify',
          'job_begin commands',
          'job_upgrade 0',
          'job_upgrade 1',
          'job_upgrade_marks',
          'job_end commands',
          'JOB_DONE=true',
          '',
        ].join('\n'),
      ),
    ).toBe(true);
    // Another change set pins nothing, so its verify step simulates nothing.
    expect(build([RESTART('nginx.service')]).text).toContain('JOB_PINS=()');
  });
});

describe('a reboot', () => {
  it('is scheduled a minute out, with a fixed message, and nothing else runs with it', () => {
    expect(REBOOT_ARGV.slice(0, 3)).toEqual(['shutdown', '-r', '+1']);
    expect(checkOperations([command(REBOOT_ARGV, 'other')])).toEqual(['before']);
    expect(build([command(REBOOT_ARGV, 'other')]).steps).toEqual(['lock', 'commands', 'unlock']);
    for (const argv of [
      ['shutdown', '-r', 'now'],
      ['shutdown', '-h', '+1', REBOOT_ARGV[3]!],
      ['shutdown', '-r', '+1', 'another message'],
      ['shutdown', '-c'],
      ['reboot'],
    ])
      expect(() => checkOperations([command(argv, 'other')]), argv.join(' ')).toThrow();
    expect(() => checkOperations([command(REBOOT_ARGV, 'other'), RESTART('nginx.service')])).toThrow();
  });
});

describe('a restart', () => {
  it('restarts a service by its unit name', () => {
    for (const unit of ['nginx.service', 'php8.3-fpm.service', 'redis-server.service', 'cron.service']) {
      expect(isRestartable(unit), unit).toBe(true);
      expect(checkOperations([RESTART(unit)])).toEqual(['before']);
    }
  });

  it('never restarts what would end the session or the system’s own plumbing, or a name that isn’t a service', () => {
    for (const unit of [
      'ssh.service',
      'sshd.service',
      'ssh@0-10.0.0.1:22-10.0.0.2:5555.service',
      'dbus.service',
      'dbus-broker.service',
      'systemd-logind.service',
      'systemd-journald.service',
      'getty@tty1.service',
      'serial-getty@ttyS0.service',
      'user@1000.service',
      'user-runtime-dir@1000.service',
      'networking.service',
      'NetworkManager.service',
      '-x.service',
      'nginx',
      'a b.service',
      'nginx.timer',
      // {brand}'s own units are their areas' alone.
      `${exe}-heartbeat-app.service`,
      `${exe}-backup-nightly.service`,
    ]) {
      expect(isRestartable(unit), unit).toBe(false);
      // The services area restarts nginx by its short name, as before.
      if (unit !== 'nginx') expect(() => checkOperations([RESTART(unit)]), unit).toThrow();
    }
    // Only a restart takes any service: stopping one is still the services area's own.
    expect(() => checkOperations([command(['systemctl', 'stop', 'cron.service'], 'stop')])).toThrow();
  });
});
