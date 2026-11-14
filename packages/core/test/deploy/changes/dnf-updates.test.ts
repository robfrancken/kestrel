import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Server, ServerOperation, ServerProbe } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AreaInput } from '#core/applets/deploy/changes/area';
import { updates } from '#core/applets/deploy/changes/areas/updates';
import { dnfUpdatesScript } from '#core/applets/deploy/changes/areas/updates-dnf';
import type { UpdatesRead } from '#core/applets/deploy/changes/areas/upkeep-read';
import {
  buildJobScript,
  checkOperations,
  DNF_PINS_PER_COMMAND,
  DNF_UPGRADE_ARGV,
} from '#core/applets/deploy/changes/script';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';
import { CHECK_UPDATE_AWK, packageManagerOf } from '#core/servers/dnf';
import { framedLines } from '#core/servers/frame';

// Updates on the RHEL family (server observability, item 6): dnf's metadata refreshed, each update `check-update`
// offers pinned to its NEVRA, and the job checking that dnf still offers each before it installs. The read and the
// job's check run here with this machine's bash and stand-ins for dnf and rpm.

const MARKER = '0123456789abcdef0123456789abcdef';
const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'production' } as Server;
const rocky = { os: { id: 'rocky', version: '9.4', pretty: 'Rocky Linux 9.4 (Blue Onyx)' } } as ServerProbe;
const ubuntu = { os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' } } as ServerProbe;

/** check-update's own text: a header line, a row dnf wrapped, an epoch, and the obsoletes part it ends with. */
const CHECK_UPDATE = [
  '',
  'httpd.x86_64                     2.4.57-11.el9_4.1                 appstream',
  'httpd-tools.x86_64               2.4.57-11.el9_4.1                 appstream',
  'python3-perf-debuginfo-common.x86_64',
  '                                 5.14.0-427.13.1.el9_4             baseos',
  'openssl.x86_64                   1:3.0.7-27.el9                    baseos',
  'tzdata.noarch                    2024a-1.el9                       baseos',
  'Obsoleting Packages',
  'grub2-tools.x86_64               1:2.06-77.el9                     baseos',
  '    grub2-tools.x86_64           1:2.06-70.el9                     @baseos',
].join('\n');
const SECURITY = [
  'httpd.x86_64  2.4.57-11.el9_4.1  appstream',
  'openssl.x86_64  1:3.0.7-27.el9  baseos',
].join('\n');
const INSTALLED = [
  'httpd.x86_64 0:2.4.57-11.el9_4',
  'httpd-tools.x86_64 0:2.4.57-11.el9_4',
  'openssl.x86_64 1:3.0.7-25.el9',
  'tzdata.noarch 0:2023c-1.el9',
].join('\n');

describe.runIf(process.platform !== 'win32')('dnf updates on the RHEL family', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-dnf-'));
    mkdirSync(path.join(dir, 'bin'));
    writeFileSync(path.join(dir, 'check-update'), `${CHECK_UPDATE}\n`);
    writeFileSync(path.join(dir, 'security'), `${SECURITY}\n`);
    writeFileSync(path.join(dir, 'installed'), `${INSTALLED}\n`);
    // dnf: its argv logged, check-update's text and exit 100 (updates offered); --security gives the security list.
    writeFileSync(
      path.join(dir, 'bin', 'dnf'),
      [
        '#!/bin/sh',
        'printf "%s\\n" "$*" >>"$DIR/dnf.log"',
        'case "$*" in',
        '  *check-update*--security*) cat "$DIR/security"; exit 100 ;;',
        '  *check-update*) cat "$DIR/check-update"; exit "${CHECK_STATUS:-100}" ;;',
        '  *repoinfo*) printf "Repo-baseurl : https://dl.rockylinux.org/pub/rocky/9/BaseOS/x86_64/os/\\n" ;;',
        'esac',
      ].join('\n'),
    );
    writeFileSync(path.join(dir, 'bin', 'rpm'), '#!/bin/sh\ncat "$DIR/installed"\n');
    chmodSync(path.join(dir, 'bin', 'dnf'), 0o755);
    chmodSync(path.join(dir, 'bin', 'rpm'), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const bash = (script: string, env: Record<string, string> = {}) =>
    spawnSync('bash', ['-s'], {
      input: script,
      env: { PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin`, DIR: dir, ...env },
      encoding: 'utf8',
    });

  /** A Server that runs here what the core sends it, `bash -c '<script>'`. */
  const session = {
    exec: (command: string) => {
      const result = bash(command.slice("bash -c '".length, -1).replace(/'\\''/g, "'"));
      return Promise.resolve({ stdout: result.stdout, stderr: '', code: result.status ?? 1 });
    },
  } as unknown as SshSession;
  const read = () => bash(dnfUpdatesScript(MARKER, 'root'));
  const inspect = (packages: 'security' | 'all' | string[]) =>
    (updates.inspect as (input: unknown) => Promise<UpdatesRead>)({
      session,
      server,
      probe: rocky,
      privilege: 'root',
      request: { area: 'updates', packages },
    });

  it('reads every update and every security update, a wrapped row joined, the obsoletes left out', () => {
    expect(packageManagerOf(rocky.os)).toBe('dnf');
    expect(packageManagerOf(ubuntu.os)).toBe('apt');
    const rows = framedLines(read().stdout, MARKER);
    expect(rows.filter(([key]) => key === 'all').map(([, p, v]) => `${p} ${v}`)).toEqual([
      'httpd.x86_64 2.4.57-11.el9_4.1',
      'httpd-tools.x86_64 2.4.57-11.el9_4.1',
      'python3-perf-debuginfo-common.x86_64 5.14.0-427.13.1.el9_4',
      'openssl.x86_64 1:3.0.7-27.el9',
      'tzdata.noarch 2024a-1.el9',
    ]);
    expect(rows.find(([key]) => key === 'all-status')?.[1]).toBe('100');
    expect(readFileSync(path.join(dir, 'dnf.log'), 'utf8')).toContain('-q check-update --security');
  });

  it('pins each security update to its NEVRA, with the version installed now and dnf’s hosts', async () => {
    const inspected = await inspect('security');
    expect(inspected.packages).toEqual([
      { name: 'httpd', arch: 'x86_64', from: '2.4.57-11.el9_4', to: '2.4.57-11.el9_4.1', security: true },
      { name: 'openssl', arch: 'x86_64', from: '1:3.0.7-25.el9', to: '1:3.0.7-27.el9', security: true },
    ]);
    expect(inspected.hosts).toEqual(['dl.rockylinux.org']);
    const plan = updates.plan({
      request: { area: 'updates', packages: 'security' },
      server,
      probe: rocky,
      inspected,
    } as AreaInput<never, UpdatesRead>);
    expect(plan.operations).toEqual([
      {
        kind: 'command',
        argv: [
          'dnf',
          'upgrade',
          '-y',
          '--setopt=install_weak_deps=False',
          'httpd-2.4.57-11.el9_4.1.x86_64',
          'openssl-1:3.0.7-27.el9.x86_64',
        ],
        why: 'install',
      },
    ]);
    expect(plan.riskClass).toBe('provision');
    expect(plan.warnings).toEqual(['packagesStay']);
  });

  it('takes packages by RPM’s names on dnf, apt’s only on apt, and plans the named ones', async () => {
    const named = await inspect(['httpd-tools', 'tzdata', 'NetworkManager']);
    expect(named.packages.map((pkg) => [pkg.name, pkg.security])).toEqual([
      ['httpd-tools', false],
      ['tzdata', false],
    ]);
    const onApt = (updates.inspect as (input: unknown) => Promise<UpdatesRead>)({
      session,
      server,
      probe: ubuntu,
      privilege: 'root',
      request: { area: 'updates', packages: ['NetworkManager'] },
    });
    await expect(onApt).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('is TOOL_FAILED when dnf can’t check, or lists a version that can’t be pinned', async () => {
    writeFileSync(path.join(dir, 'check-update'), 'httpd.x86_64  2.4.57;id  appstream\n');
    await expect(inspect('all')).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    writeFileSync(path.join(dir, 'bin', 'dnf'), '#!/bin/sh\nexit 1\n');
    await expect(inspect('all')).rejects.toMatchObject({ code: 'TOOL_FAILED' });
  });

  describe('the job', () => {
    const upgrade = (...pins: string[]): Extract<ServerOperation, { kind: 'command' }> => ({
      kind: 'command',
      argv: [...DNF_UPGRADE_ARGV, ...pins],
      sudo: true,
      why: 'install',
    });
    const build = (operations: ServerOperation[]) => {
      const runDir = jobRunDir('/home/deploy', 'job_1');
      return buildJobScript({
        jobId: 'job_1',
        marker: MARKER,
        files: jobFiles(runDir),
        lockDir: '/run/lock/x-server',
        by: 'Ada',
        privilege: 'sudo',
        operations,
      });
    };

    it('allows dnf upgrade only with NEVRAs, as an upgrade of its own', () => {
      expect(DNF_PINS_PER_COMMAND).toBe(64 - DNF_UPGRADE_ARGV.length);
      expect(
        checkOperations([upgrade('httpd-2.4.57-11.el9_4.1.x86_64', 'openssl-1:3.0.7-27.el9.x86_64')]),
      ).toEqual(['before']);
      for (const argv of [
        [...DNF_UPGRADE_ARGV],
        [...DNF_UPGRADE_ARGV, 'httpd'],
        [...DNF_UPGRADE_ARGV, 'httpd-2.4;id-1.x86_64'],
        [...DNF_UPGRADE_ARGV, '--allowerasing', 'httpd-2.4.57-11.el9_4.1.x86_64'],
        ['dnf', 'remove', '-y', 'httpd-2.4.57-11.el9_4.1.x86_64'],
        [...DNF_UPGRADE_ARGV, 'httpd-2.4.57-11.el9_4.1.x86_64', 'httpd-2.4.57-11.el9_4.1.x86_64'],
      ])
        expect(() => checkOperations([{ ...upgrade(), argv }]), argv.join(' ')).toThrow();
      expect(() =>
        checkOperations([
          upgrade('httpd-2.4.57-11.el9_4.1.x86_64'),
          {
            kind: 'command',
            argv: [
              'apt-get',
              'install',
              '--only-upgrade',
              '-y',
              '-o',
              'Dpkg::Options::=--force-confold',
              'curl=8.5.0',
            ],
            sudo: true,
            why: 'install',
          },
        ]),
      ).toThrow();
    });

    it('checks that dnf still offers each pinned build before it installs, through dnf', () => {
      const { text, steps } = build([
        upgrade('httpd-2.4.57-11.el9_4.1.x86_64', 'openssl-1:3.0.7-27.el9.x86_64'),
      ]);
      expect(steps).toEqual(['lock', 'verify', 'commands', 'unlock']);
      expect(text).toContain(
        "JOB_DNF_PINS=('httpd-2.4.57-11.el9_4.1.x86_64' 'openssl-1:3.0.7-27.el9.x86_64')",
      );
      expect(text).toContain('job_dnf_check');
      expect(text).toContain('job_upgrade 0');
    });

    /** apply.sh's job_dnf_check, run on its own with the job's helpers stood in for. */
    const check = (pins: string[], env: Record<string, string> = {}) => {
      const apply = readFileSync(
        fileURLToPath(new URL('../../../src/applets/deploy/changes/apply.sh', import.meta.url)),
        'utf8',
      );
      const fn = /^job_dnf_check\(\) \{[\s\S]*?^\}$/m.exec(apply)?.[0] ?? '';
      expect(fn).not.toBe('');
      return bash(
        [
          'set -Eeuo pipefail',
          'job_root() { "$@"; }',
          'job_say() { printf "say %s\\n" "$1"; }',
          'job_refuse() { printf "refuse %s %s\\n" "$1" "$2"; exit 75; }',
          `JOB_DNF_AWK='${CHECK_UPDATE_AWK.replace(/'/g, "'\\''")}'`,
          `JOB_DNF_PINS=(${pins.map((pin) => `'${pin}'`).join(' ')})`,
          fn,
          'job_dnf_check',
        ].join('\n'),
        env,
      );
    };

    it('goes on when dnf offers each pinned build still, and stops before installing otherwise', () => {
      const ok = check([
        'httpd-2.4.57-11.el9_4.1.x86_64',
        'openssl-1:3.0.7-27.el9.x86_64',
        'tzdata-2024a-1.el9.noarch',
      ]);
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain('say dnf still offers exactly the 3 planned versions.');
      const changed = check(['httpd-2.4.57-11.el9_4.2.x86_64']);
      expect(changed.status).toBe(75);
      expect(changed.stdout).toContain('refuse changedSincePlan');
      // A build only the obsoletes part names was never offered.
      expect(check(['grub2-tools-1:2.06-77.el9.x86_64']).status).toBe(75);
      expect(check(['httpd-2.4.57-11.el9_4.1.x86_64'], { CHECK_STATUS: '1' }).status).toBe(75);
    });
  });
});
