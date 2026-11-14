import { MONITOR_PENDING_MAX } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { parseHealth } from '../health';
import { parseServices } from '../services';
import { parseUpdates } from '../updates';
import { UNIT_PATTERN } from '../values';
import { APT_DISTROS, DISTROS, fixture, frame, framed, framedLines, type Distro } from './framing';

// Monitor applet design §4.4 and §6 "Unit (core, reads)": each read's parser against real command output per distro
// (packages/core/test/monitor/fixtures/<distro>, framed here as monitor.sh frames it): Ubuntu 22.04, 24.04 and 26.04,
// Debian 12 and 13, Rocky 9.

const lines = (key: string, distro: Distro, file: string): string[] =>
  framedLines(key, fixture(distro, file));
const text = (distro: Distro, file: string): string => fixture(distro, file) ?? '';

describe('health', () => {
  const health = (distro: Distro) =>
    parseHealth(
      framed([
        ...lines('cpu', distro, 'proc-stat.txt'),
        ...lines('load', distro, 'loadavg.txt'),
        frame('cores', text(distro, 'nproc.txt').trim()),
        ...lines('mem', distro, 'meminfo.txt'),
        ...lines('df', distro, 'df.txt'),
        ...lines('dfi', distro, 'df-i.txt'),
        ...lines('net', distro, 'net-dev.txt'),
        ...lines('io', distro, 'diskstats.txt'),
        ...lines('psi.cpu', distro, 'pressure-cpu.txt'),
        ...lines('psi.memory', distro, 'pressure-memory.txt'),
        ...lines('psi.io', distro, 'pressure-io.txt'),
        frame('uptime', text(distro, 'uptime.txt').trim()),
        frame('date', text(distro, 'date.txt').trim()),
        ...lines('ps', distro, 'ps.txt'),
        frame('kernel', text(distro, 'uname.txt').trim()),
        frame('virt', 'kvm'),
        frame('ntp', 'yes'),
      ]),
    );

  it('reads Ubuntu 24.04’s counters since boot, memory in bytes and the clock', () => {
    const read = health('ubuntu-24.04');
    expect(read).toMatchObject({
      serverTime: 1_794_647_700_000,
      offsetMinutes: 0,
      uptimeSeconds: 176_482,
      kernel: '6.8.0-101-generic',
      cores: 4,
      memoryBytes: 8_128_364 * 1024,
      memAvailableBytes: 4_812_532 * 1024,
      swapTotalBytes: 2_097_148 * 1024,
      swapFreeBytes: 1_835_004 * 1024,
      load1: 0.62,
      procs: 412,
      // user, nice, system, irq and softirq are busy; idle, iowait and steal apart; all eight the total.
      cpu: { busy: 5_076_945, iowait: 211_876, steal: 322_246, total: 70_592_800 },
      virtualization: 'kvm',
      timeSynced: true,
    });
    expect(read.pressure.cpu).not.toBeNull();
    expect(read.topProcesses).toHaveLength(5);
    expect(read.topProcesses.map((p) => p.name)).toContain('PM2 v5.4.2: God');
  });

  it.each(['ubuntu-24.04', 'ubuntu-26.04', 'rocky-9'] as const)(
    'reads every disk df lists on %s',
    (distro) => {
      const read = health(distro);
      const rows = text(distro, 'df.txt')
        .split('\n')
        .slice(1)
        .filter((line) => /\d+%/.test(line));
      expect(read.disks).toHaveLength(rows.length);
      expect(read.disks.find((disk) => disk.mount === '/')?.sizeBytes).toBeGreaterThan(0);
      // vfat has no inodes to count.
      expect(read.disks.find((disk) => disk.type === 'vfat')?.inodesPct).toBeNull();
      expect(read.net.length).toBeGreaterThan(0);
      expect(read.net.every((n) => !/^(?:lo|docker\d*|veth.*|br-.*)$/.test(n.name))).toBe(true);
      expect(read.io).not.toBeNull();
      expect(read.topProcesses.length).toBeLessThanOrEqual(5);
    },
  );

  it('reads the Server’s UTC offset (Rocky’s clock is on CET), and nothing it can’t parse', () => {
    expect(health('rocky-9')).toMatchObject({ serverTime: 1_794_647_705_000, offsetMinutes: 60 });
    const empty = parseHealth(
      framed([frame('cores', 'x'), frame('kernel', '6.8; id'), frame('virt', 'none')]),
      5,
    );
    expect(empty).toMatchObject({
      serverTime: 5,
      cores: null,
      kernel: null,
      cpu: null,
      virtualization: null,
      disks: [],
    });
  });
});

describe('services', () => {
  const services = (distro: Distro) =>
    parseServices(
      framed([
        ...lines('unit', distro, 'systemctl-units.txt'),
        ...lines('show', distro, 'systemctl-show.txt'),
        ...lines('timer', distro, 'systemctl-timers.txt'),
        ...(distro === 'ubuntu-24.04'
          ? [...lines('sup', distro, 'supervisorctl-status.txt'), ...lines('docker', distro, 'docker-ps.txt')]
          : []),
      ]),
      0,
    );

  it.each(DISTROS)(
    'lists %s’s installed units, the failed backup failed, nginx running since it started',
    (distro) => {
      const read = services(distro);
      const listed = text(distro, 'systemctl-units.txt')
        .split('\n')
        .filter((line) => /\S/.test(line) && !/\snot-found\s/.test(line));
      expect(read.filter((s) => s.kind === 'systemd' || s.kind === 'timer')).toHaveLength(listed.length);
      expect(
        read.every((s) => s.kind === 'supervisor' || s.kind === 'docker' || UNIT_PATTERN.test(s.id)),
      ).toBe(true);
      expect(read.find((s) => s.id === 'suite-backup-shop.service')?.state).toBe('failed');
      expect(read.find((s) => s.id === 'suite-backup-shop.timer')?.lastResult).toBe('failed');
      const nginx = read.find((s) => s.id === 'nginx.service');
      expect(nginx).toMatchObject({ kind: 'systemd', name: 'nginx', state: 'running' });
      expect(nginx?.since).toMatch(/^2026-\d\d-\d\dT/);
      expect(nginx?.restarts).not.toBeNull();
    },
  );

  it('reads Supervisor’s and Docker’s states as root', () => {
    const read = services('ubuntu-24.04');
    const supervisor = read.filter((s) => s.kind === 'supervisor');
    expect(new Set(supervisor.map((s) => s.state))).toEqual(
      new Set(['running', 'restarting', 'failed', 'stopped']),
    );
    expect(supervisor.every((s) => s.id === `supervisor:${s.name}`)).toBe(true);
    const docker = read.filter((s) => s.kind === 'docker');
    expect(docker.length).toBeGreaterThan(0);
    expect(docker.every((s) => s.id === `docker:${s.name}`)).toBe(true);
  });

  it('reads a pin systemd didn’t list from its details', () => {
    const read = parseServices(
      framed([
        frame('unit', 'nginx.service loaded active running A high performance web server'),
        frame('show', 'Id=docker.socket'),
        frame('show', 'ActiveState=active'),
        frame('show', 'SubState=listening'),
        frame('show', 'NRestarts=0'),
        frame('show', 'ActiveEnterTimestamp=Thu 2026-11-12 08:14:03 UTC'),
        frame('show', ''),
        frame('show', 'Id=nginx.service'),
        frame('show', 'ActiveState=active'),
      ]),
      0,
    );
    expect(read.map((s) => s.id)).toEqual(['nginx.service', 'docker.socket']);
    expect(read[1]).toMatchObject({
      kind: 'systemd',
      name: 'docker',
      state: 'running',
      since: '2026-11-12T08:14:03.000Z',
      restarts: 0,
    });
  });

  it('reads the known services one by one where systemd has no list (a container’s shim)', () => {
    const read = parseServices(
      framed([
        frame('units', 'none'),
        frame('active', 'nginx', 'active'),
        frame('active', 'mysql', 'unknown'),
      ]),
      0,
    );
    expect(read).toEqual([
      {
        id: 'nginx.service',
        kind: 'systemd',
        name: 'nginx',
        state: 'running',
        since: null,
        restarts: null,
        memoryBytes: null,
        lastResult: null,
      },
    ]);
  });
});

describe('updates', () => {
  const apt = (distro: Distro) =>
    parseUpdates(
      framed([
        frame('date', '1794647700+0000'),
        ...lines('apt', distro, 'apt-simulate.txt'),
        frame('apt.status', 0),
        ...lines('hold', distro, 'apt-mark-showhold.txt'),
        frame('mtime', '/var/lib/apt/periodic/update-success-stamp', 1_794_600_000),
        ...lines('kpkg', distro, 'dpkg-kernels.txt'),
        frame('kernel', text(distro, 'uname.txt').trim()),
        ...(fixture(distro, 'reboot-required.pkgs.txt') ? [frame('reboot', 1)] : []),
        ...lines('rpkg', distro, 'reboot-required.pkgs.txt'),
        ...lines('nr', distro, 'needrestart-b.txt'),
        frame('uu', 'install ok installed'),
        ...lines('periodic', distro, 'apt-config-periodic.txt'),
        ...lines('uulog', distro, 'unattended-upgrades.log.txt'),
        ...lines('lp', distro, 'livepatch-status.json'),
      ]),
      'apt',
    );
  const KERNELS: Record<Exclude<Distro, 'rocky-9'>, { newest: string; pending: string; reboot: boolean }> = {
    'ubuntu-22.04': { newest: '5.15.0-163-generic', pending: '5.15.0-164-generic', reboot: false },
    'ubuntu-24.04': { newest: '6.8.0-104-generic', pending: '6.8.0-106-generic', reboot: true },
    'ubuntu-26.04': { newest: '7.0.0-22-generic', pending: '7.0.0-24-generic', reboot: false },
    'debian-12': { newest: '6.1.0-41-amd64', pending: '6.1.0-43-amd64', reboot: true },
    'debian-13': { newest: '6.12.57+deb13-amd64', pending: '6.12.63+deb13-amd64', reboot: false },
  };

  it.each(APT_DISTROS)(
    'reads %s’s simulation: every Inst line, its security ones, and the kernels',
    (distro) => {
      const read = apt(distro);
      const inst = text(distro, 'apt-simulate.txt')
        .split('\n')
        .filter((line) => line.startsWith('Inst '));
      expect(read.pending.filter((p) => !p.phased)).toHaveLength(inst.length);
      expect(read.pending.filter((p) => p.security)).toHaveLength(
        inst.filter((l) => /-security/i.test(l)).length,
      );
      expect(read.removals).toBe(
        text(distro, 'apt-simulate.txt')
          .split('\n')
          .filter((l) => l.startsWith('Remv ')).length,
      );
      const kernel = KERNELS[distro];
      expect(read.kernel).toMatchObject({
        running: text(distro, 'uname.txt').trim(),
        newestInstalled: kernel.newest,
        pending: kernel.pending,
        rebootRequired: kernel.reboot,
      });
      expect(read.copyCommand?.startsWith('sudo apt-get install --only-upgrade ')).toBe(true);
    },
  );

  it('reads Ubuntu 24.04’s phasing, holds, needrestart, Livepatch and unattended-upgrades', () => {
    const read = apt('ubuntu-24.04');
    expect(read.pending.filter((p) => p.phased).map((p) => p.name)).toEqual([
      'python3-distupgrade',
      'ubuntu-release-upgrader-core',
    ]);
    expect(read.pending).toContainEqual(
      expect.objectContaining({ name: 'suite-dummy', from: '1.0', to: '1.1', security: true }),
    );
    expect(read.held).toEqual(['docker-ce']);
    expect(read.needsRestart).toEqual({
      checked: true,
      services: [
        'mysql.service',
        'nginx.service',
        'php8.3-fpm.service',
        'redis-server.service',
        'ssh.service',
      ],
    });
    expect(read.kernel.livepatch).toBe('active');
    expect(read.kernel.rebootPackages.length).toBeGreaterThan(0);
    expect(read.unattended).toEqual({
      installed: true,
      enabled: true,
      lastRunAt: '2026-11-14T06:24:11.000Z',
      lastOutcome: 'ok',
    });
    expect(read.listsUpdatedAt).toBe(new Date(1_794_600_000_000).toISOString());
  });

  it('reads Debian 12’s failed unattended run and Debian 13’s automatic updates turned off', () => {
    expect(apt('debian-12').unattended.lastOutcome).toBe('failed');
    expect(apt('debian-12').held).toEqual(['containerd.io']);
    expect(apt('debian-13').unattended.enabled).toBe(false);
  });

  it('fails when the simulation failed, rather than say nothing is pending', () => {
    expect(() => parseUpdates(framed([frame('apt.status', 100)]), 'apt')).toThrow(/pending updates/);
    expect(() => parseUpdates(framed([]), 'dnf')).toThrow(/pending updates/);
  });

  it('reads Rocky 9’s dnf: wrapped names, security from updateinfo, the kernels and needs-restarting', () => {
    const read = parseUpdates(
      framed([
        ...lines('dnf', 'rocky-9', 'dnf-check-update.txt'),
        frame('dnf.status', 100),
        ...lines('sec', 'rocky-9', 'dnf-updateinfo-security.txt'),
        frame('mtime', '/var/cache/dnf', 1_794_600_000),
        ...lines('kpkg', 'rocky-9', 'rpm-kernel.txt'),
        frame('kernel', text('rocky-9', 'uname.txt').trim()),
        ...lines('nrr', 'rocky-9', 'needs-restarting-r.txt'),
        frame('nrr.status', 1),
        ...lines('nrs', 'rocky-9', 'needs-restarting-s.txt'),
        frame('auto', 'dnf-automatic.timer', 'disabled'),
        frame('auto', 'dnf-automatic-install.timer', ''),
      ]),
      'dnf',
    );
    const before = text('rocky-9', 'dnf-check-update.txt').split('Obsoleting Packages')[0]!;
    const packages = before.split('\n').filter((line) => /^\S+\.(?:x86_64|noarch|i686|aarch64)\b/.test(line));
    expect(read.pending).toHaveLength(packages.length);
    expect(read.pending).toContainEqual(
      expect.objectContaining({ name: 'python3-dnf-plugin-post-transaction-actions', to: '4.3.0-24.el9_7' }),
    );
    expect(read.pending.find((p) => p.name === 'glibc')?.security).toBe(true);
    expect(read.pending.find((p) => p.name === 'supervisor')?.security).toBe(true);
    expect(read.kernel).toMatchObject({
      running: '5.14.0-611.5.1.el9_7.x86_64',
      newestInstalled: '5.14.0-611.13.1.el9_7.x86_64',
      pending: '5.14.0-611.16.1.el9_7',
      rebootRequired: true,
      rebootPackages: ['kernel', 'linux-firmware'],
    });
    expect(read.needsRestart.checked).toBe(true);
    expect(read.unattended).toMatchObject({ installed: true, enabled: false });
    expect(read.copyCommand?.startsWith('sudo dnf upgrade --security ')).toBe(true);
    // dnf exits 1 without the needs-restarting plugin too: no reboot without its own words.
    const noPlugin = parseUpdates(framed([frame('dnf.status', 0), frame('nrr.status', 1)]), 'dnf');
    expect(noPlugin.kernel.rebootRequired).toBe(false);
  });

  it('lists a multilib package once, and no name that starts with a dash (security review)', () => {
    const read = parseUpdates(
      framed([
        frame('dnf', 'glibc.i686                 2.34-125.el9_5.8          baseos'),
        frame('dnf', 'glibc.x86_64               2.34-125.el9_5.8          baseos'),
        frame('dnf', '--nogpgcheck.noarch        1.0-1                     evil'),
        frame('dnf.status', 100),
        frame('sec', 'RLSA-2026:1 Important/Sec. --nogpgcheck-1.0-1.noarch'),
      ]),
      'dnf',
    );
    expect(read.pending.map((p) => p.name)).toEqual(['glibc']);
    expect(read.copyCommand ?? '').not.toContain('--nogpgcheck');
  });

  it('keeps apt’s phased list to the cap, each name once, linear in a hostile list (security review)', () => {
    const names = Array.from({ length: 20_000 }, (_, i) => `p${i}`);
    const started = performance.now();
    const read = parseUpdates(
      framed([
        frame('apt', 'The following upgrades have been deferred due to phasing:'),
        frame('apt', `  ${names.join(' ')} p0 p1`),
        frame('apt.status', 0),
      ]),
      'apt',
    );
    expect(performance.now() - started).toBeLessThan(1000);
    expect(read.pending.length).toBe(MONITOR_PENDING_MAX);
    expect(new Set(read.pending.map((p) => p.name)).size).toBe(MONITOR_PENDING_MAX);
  });
});
