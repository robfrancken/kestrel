import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { auditScript } from '#core/servers/audit';
import { firewallReadScript } from '#core/servers/firewall-read';
import {
  helperBody,
  MONITOR_READ,
  MONITOR_READ_IDS_MAX,
  parseSources,
  sourcesBody,
} from '#core/servers/monitor-read';

// The monitor login's read helper (monitor applet design §4.8, MON-29, D25): the one program its sudoers line allows,
// with no arguments named there, so the helper itself refuses every argument that isn't exactly its subcommand's,
// before anything runs (exit 2, nothing on stdout). Run here with the system's bash (3.2 on macOS parses what the
// Servers' 5.x runs); the reads themselves run on the VMs (test/vm/monitor-access.vm.test.ts).

const run = (...args: string[]) => {
  const result = spawnSync('bash', ['-c', helperBody(), 'monitor-read', ...args], { encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout };
};

describe('the read helper', () => {
  it('parses as bash, and runs as bash -p with its values first', () => {
    expect(spawnSync('bash', ['-n'], { input: helperBody() }).status).toBe(0);
    expect(helperBody().split('\n')[0]).toBe('#!/bin/bash -p');
  });

  it('refuses any other subcommand, and any argument its subcommand doesn’t take', () => {
    const many = Array.from({ length: MONITOR_READ_IDS_MAX + 1 }, (_, n) => `id-${n}`);
    for (const args of [
      [],
      ['bash'],
      ['sshd', '-T'],
      ['ports', '--all'],
      ['supervisor', 'stop', 'all'],
      ['docker-ps', '--format', '{{.Env}}'],
      ['needrestart', '-r', 'a'],
      ['firewall', 'extra'],
      ['admins', 'root'],
      ['docker-logs', '--help', '0', '10'],
      ['docker-logs', 'redis', 'yesterday', '10'],
      ['docker-logs', 'redis', '0', '100000'],
      ['docker-logs', 'redis', '0'],
      ['stat'],
      ['stat', 'a b'],
      ['stat', '$(id)'],
      ['stat', ...many],
      ['log', '/var/log/auth.log', '1', '0'],
      ['log', '/var/log/auth.log', 'x', '0', '10'],
      ['log', '/var/log/auth.log', '1', '-1', '10'],
      ['log', '/var/log/auth.log', '1', '0', String(4 * 1024 * 1024 + 1)],
      ['log', '../etc/shadow;x', '1', '0', '10'],
    ]) {
      const { code, stdout } = run(...args);
      expect(code, args.join(' ')).toBe(2);
      expect(stdout, args.join(' ')).toBe('');
    }
  });

  it('reads no log its sources file doesn’t list', () => {
    // No sources file on this computer: every id is unlisted.
    expect(run('stat', '/var/log/auth.log', 'nginx:shop')).toEqual({
      code: 0,
      stdout: '/var/log/auth.log\tunlisted\nnginx:shop\tunlisted\n',
    });
    expect(run('log', '/var/log/auth.log', '1', '0', '10')).toEqual({ code: 3, stdout: '' });
  });

  it('writes and reads its sources file a line each, and leaves out what the contract refuses', () => {
    const sources = [
      { id: '/var/log/auth.log', path: '/var/log/auth.log' },
      { id: 'nginx:shop', path: '/var/log/nginx/shop.access.log' },
    ];
    const text = sourcesBody(sources);
    expect(text).toBe('/var/log/auth.log\t/var/log/auth.log\nnginx:shop\t/var/log/nginx/shop.access.log\n');
    expect(parseSources(`# header\n${text}x\t/etc/shadow\na\tb\tc\n`)).toEqual(sources);
    expect(() => sourcesBody([{ id: 'x', path: '/etc/shadow' }])).toThrow();
  });

  it('runs needrestart only at 3.8 or the release’s patched build, read on the server (CVE-2024-48990)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-read-'));
    const osRelease = path.join(dir, 'os-release');
    // dpkg-query and dpkg stood in for by functions: dpkg's order through sort -V, which agrees on these versions.
    const stubs = [
      'dpkg-query() { [ -n "$NR_VERSION" ] && printf %s "$NR_VERSION"; }',
      'dpkg() { [ "$1" = --compare-versions ] && [ "$3" = ge ] || return 2',
      '  [ "$2" = "$4" ] || [ "$(printf \'%s\\n%s\\n\' "$2" "$4" | sort -V | head -n 1)" = "$4" ]; }',
    ].join('\n');
    const helper = `${stubs}\n${helperBody().replaceAll('/etc/os-release', osRelease)}`;
    const code = (version: string, release: string) => {
      writeFileSync(osRelease, release);
      return spawnSync('bash', ['-s', 'needrestart'], { input: helper, env: { NR_VERSION: version } }).status;
    };
    try {
      const noble = 'ID=ubuntu\nVERSION_ID="24.04"\n';
      // Refused (2) or run (0; needrestart isn't here, so it prints nothing either way).
      expect(code('3.6-7ubuntu4.3', noble)).toBe(0);
      expect(code('3.8-1', 'ID=debian\nVERSION_ID="13"\n')).toBe(0);
      expect(code('1:3.9', 'ID=rocky\n')).toBe(0);
      expect(code('3.6-7ubuntu4.1', noble)).toBe(2);
      // Debian 12's build isn't patched on Ubuntu 24.04, nor a release the table doesn't name.
      expect(code('3.6-4+deb12u2', noble)).toBe(2);
      expect(code('3.6-4', 'ID=debian\nVERSION_ID="13"\n')).toBe(2);
      expect(code('', noble)).toBe(2);
      expect(code('3.9;id', noble)).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stands in for root in the shared audit and ufw reads, by its subcommands only', () => {
    const marker = '0123456789abcdef0123456789abcdef';
    const audit = auditScript(marker, 'helper', { updates: false });
    const ufw = firewallReadScript(marker, 'helper');
    for (const script of [audit, ufw]) expect(spawnSync('bash', ['-n'], { input: script }).status).toBe(0);
    for (const call of ['h sshd', 'h admins', 'h firewall', 'h ports']) expect(audit).toContain(call);
    expect(audit).toContain(`sudo -n -- '${MONITOR_READ.helper}' "$@"`);
    // Root's own argv never runs: no sudo but the helper's.
    expect(audit).not.toMatch(/sudo -n -l -U|rt \d+ (?:sshd|ss|nft|iptables-save)/);
    expect(ufw).toContain(`sudo -n -- '${MONITOR_READ.helper}' firewall`);
    expect(ufw).not.toContain('r head -c');
  });
});
