import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { cycleScript } from '#core/applets/monitor/remote/script';
import { planCycle } from '#core/applets/monitor/remote/plan';
import { parseSites } from '#core/applets/monitor/remote/sites';
import { Framed } from '#core/servers/frame';

// Site checks on the server (server observability, WP 16.22): monitor.sh's mon_sites_start and mon_sites_end, run here
// with this machine's bash and a stand-in for curl. Each site is asked on the Server itself, all at once, its name,
// path and port checked again in bash; the answers come back framed by the index the core asked them at.

const LIBRARY = readFileSync(
  fileURLToPath(new URL('../../src/applets/monitor/remote/monitor.sh', import.meta.url)),
  'utf8',
);
const MARKER = '0123456789abcdef0123456789abcdef';

describe.runIf(process.platform !== 'win32')('site checks on the server', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-sites-read-'));
    mkdirSync(path.join(dir, 'bin'));
    // curl: its argv, one line each call; an answer by the host it was asked for.
    writeFileSync(
      path.join(dir, 'bin', 'curl'),
      [
        '#!/bin/sh',
        'printf "%s\\n" "$*" >>"$LOG"',
        'for a in "$@"; do case "$a" in',
        '  https://shop.example.com:443/health) printf "503 0.040"; exit 0 ;;',
        '  https://shop.example.com:443/) printf "200 0.085"; exit 0 ;;',
        '  http://slow.example.com:80/) printf "000 10.001"; exit 28 ;;',
        'esac; done',
      ].join('\n'),
    );
    chmodSync(path.join(dir, 'bin', 'curl'), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(assignments: string[]) {
    const result = spawnSync('bash', ['-s'], {
      input: [
        `MON_MARKER=${MARKER}`,
        'MON_TIMEOUT=10',
        ...assignments,
        LIBRARY,
        'mon_sites_start',
        'mon_sites_end',
      ].join('\n'),
      env: { PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin`, LOG: path.join(dir, 'curl.log') },
      encoding: 'utf8',
    });
    const log = path.join(dir, 'curl.log');
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return { framed: new Framed(result.stdout, MARKER), calls };
  }

  it('asks each site on the server itself, and gives each answer by its index', () => {
    const sites = [
      { name: 'shop.example.com', path: '/health', tls: true, port: 443, expect: 204, projectId: 'p1' },
      { name: 'shop.example.com', path: '/', tls: true, port: 443, expect: null, projectId: null },
      { name: 'slow.example.com', path: '/', tls: false, port: 80, expect: null, projectId: null },
    ];
    const script = cycleScript(MARKER, {
      plan: planCycle([], false),
      access: {
        privilege: 'none',
        tools: { journalctl: false, docker: false, supervisorctl: false, needrestart: false },
        helper: null,
      },
      budgetBytes: 1024,
      sites,
    });
    const assignments = script.split('\n').filter((line) => /^MON_SITE_(?:NAME|PATH|TLS|PORT)=/.test(line));
    expect(assignments).toEqual([
      "MON_SITE_NAME=('shop.example.com' 'shop.example.com' 'slow.example.com')",
      "MON_SITE_PATH=('/health' '/' '/')",
      "MON_SITE_TLS=('1' '1' '0')",
      "MON_SITE_PORT=('443' '443' '80')",
    ]);
    const { framed, calls } = run(assignments);
    expect(parseSites(framed, sites)).toEqual([
      { name: 'shop.example.com', path: '/health', status: 503, ms: 40 },
      { name: 'shop.example.com', path: '/', status: 200, ms: 85 },
      { name: 'slow.example.com', path: '/', status: 0, ms: 10001 },
    ]);
    expect(calls).toContain(
      '-s -o /dev/null -w %{http_code} %{time_total} --max-time 10 --proto =http,https --max-redirs 0 ' +
        '--resolve shop.example.com:443:127.0.0.1 -- https://shop.example.com:443/health',
    );
  });

  it('asks nothing for a name, path or port that fails its pattern in bash, whatever the core sent', () => {
    const { framed, calls } = run([
      "MON_SITE_NAME=('shop.example.com;id' 'shop.example.com' 'shop.example.com' '-x.example.com')",
      "MON_SITE_PATH=('/' '/a/../etc' '/' '/')",
      "MON_SITE_TLS=('1' '1' '1' '1')",
      "MON_SITE_PORT=('443' '443' '443;id' '443')",
    ]);
    expect(calls).toEqual([]);
    expect(framed.rows('site')).toEqual([]);
  });
});
