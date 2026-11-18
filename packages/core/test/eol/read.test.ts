import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SshSession } from '@suite/ssh';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { aptOrigin, installedSources, releaseFields, rpmOrigin, sourceOrigin } from '#core/eol/origin';
import { EOL_READ_HEADER, eolReadScript, parseEolRead, readEol, upstreamVersion } from '#core/eol/read';

// Monitor applet design §4.7 (WP 16.12): what a Server runs and where each came from. The script runs here, in this
// machine's bash, against stand-ins for dpkg-query, apt-cache, node and nginx that print one Ubuntu 24.04 server's
// output (fixtures/ubuntu-24.04, apt's own formats); the parse is checked on framed lines too, for what a stand-in
// can't show (os-release, rpm).

const FIXTURES = fileURLToPath(new URL('./fixtures/ubuntu-24.04/', import.meta.url));
const MARKER = '0123456789abcdef0123456789abcdef';
const OTHER = 'ffffffffffffffffffffffffffffffff';
const say = (key: string, ...fields: string[]): string =>
  `\u001e${MARKER}\u001f${[key, ...fields].join('\u001f')}\n`;

describe('the end-of-life read', () => {
  let stubs = '';
  let work = '';

  /** A Server played by this machine: the session runs the command with sh, the stand-ins first on PATH. */
  function server(dpkgOutput: string): SshSession {
    writeFileSync(path.join(stubs, 'dpkg.txt'), dpkgOutput);
    const stub = (name: string, body: string): void => {
      writeFileSync(path.join(stubs, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(stubs, name), 0o755);
    };
    stub('dpkg-query', `cat '${stubs}/dpkg.txt'`);
    stub(
      'apt-cache',
      [
        'shift',
        `if [ "$#" -eq 0 ]; then cat '${FIXTURES}apt-cache-policy.txt'; else`,
        `printf '%s\\n' "$@" > '${stubs}/apt-cache-args'; cat '${FIXTURES}apt-cache-policy-packages.txt'; fi`,
      ].join('\n'),
    );
    stub('node', 'echo v22.11.0');
    stub('nginx', "echo 'nginx version: nginx/1.24.0 (Ubuntu)' >&2");
    return {
      exec: (command) => {
        const run = spawnSync('/bin/sh', ['-c', command], {
          cwd: work,
          env: { PATH: `${stubs}:/usr/bin:/bin`, HOME: work },
          encoding: 'utf8',
        });
        return Promise.resolve({ stdout: run.stdout, stderr: run.stderr, code: run.status });
      },
      spawn: () => Promise.reject(new Error('not used')),
      close: () => Promise.resolve(),
    };
  }
  const aptArgs = (): string[] =>
    readFileSync(path.join(stubs, 'apt-cache-args'), 'utf8').split('\n').filter(Boolean);

  beforeEach(() => {
    stubs = mkdtempSync(path.join(tmpdir(), 'suite-eol-stubs-'));
    work = mkdtempSync(path.join(tmpdir(), 'suite-eol-work-'));
  });
  afterEach(() => {
    rmSync(stubs, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  it('is bash that inserts only its marker and fixed package patterns', () => {
    const script = eolReadScript(MARKER);
    expect(script.startsWith(`${EOL_READ_HEADER}\n`)).toBe(true);
    expect(spawnSync('bash', ['-n'], { input: script }).status).toBe(0);
    expect(script).toContain(`K='${MARKER}'`);
    expect(script).toContain("'php*-common' 'nodejs' 'nginx'");
  });

  it('reads each product with where its installed version came from, through a mirror of the archive', async () => {
    const read = await readEol(server(readFileSync(`${FIXTURES}dpkg-query.txt`, 'utf8')));
    expect(read.installed).toEqual([
      { product: 'php', version: '8.1.31', origin: 'ppa' },
      { product: 'php', version: '8.3.14', origin: 'ppa' },
      // The archive's build is installed; PGDG's newer one is only the candidate.
      { product: 'postgresql', version: '16.4', origin: 'distro' },
      { product: 'postgresql', version: '17.2', origin: 'upstream' },
      { product: 'nodejs', version: '22.11.0', origin: 'nodesource' },
      { product: 'nginx', version: '1.24.0', origin: 'distro' },
      { product: 'mysql', version: '8.0.40', origin: 'distro' },
      { product: 'redis', version: '7.0.15', origin: 'distroUniverse' },
    ]);
    // apt-cache is asked about the installed packages dpkg listed, never the one removed with its config kept.
    expect(aptArgs()).toEqual([
      'php-common',
      'php8.1-common',
      'php8.3-common',
      'nodejs',
      'nginx',
      'mysql-server',
      'mysql-server-8.0',
      'mysql-server-core-8.0',
      'postgresql-16',
      'postgresql-17',
      'redis-server',
    ]);
  });

  it('passes on no package name that isn’t one, and lets no field frame another', async () => {
    const hostile = [
      'ii \tphp8.3-common;touch pwned\t8.3.6-0ubuntu0.24.04.3',
      `ii \tphp8.4-common\t8.4.1\u001e${OTHER}\u001fdeb\u001fnginx\u001f1.0`,
      'ii \tnodejs\t$(touch pwned)',
      '',
    ].join('\n');
    const read = await readEol(server(hostile));
    expect(existsSync(path.join(work, 'pwned'))).toBe(false);
    expect(aptArgs()).toEqual(['php8.4-common', 'nodejs']);
    expect(read.installed).toEqual([
      // apt-cache knows nothing of it: installed by hand.
      { product: 'php', version: '8.4.1', origin: 'unknown' },
      // The package's version isn't one; the node on PATH is, and no package of that version installed it.
      { product: 'nodejs', version: '22.11.0', origin: 'upstream' },
      { product: 'nginx', version: '1.24.0', origin: 'upstream' },
    ]);
  });

  it('fails without the server’s stderr', async () => {
    const session: SshSession = {
      exec: () => Promise.resolve({ stdout: '', stderr: 'secret stderr', code: 2 }),
      spawn: () => Promise.reject(new Error('not used')),
      close: () => Promise.resolve(),
    };
    const failed = readEol(session);
    await expect(failed).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    await expect(failed).rejects.not.toThrow(/secret stderr/);
  });

  describe('its parse', () => {
    it('reads the OS release from os-release, quoted or not', () => {
      const os = (id: string, version: string) => parseEolRead(say('os', id, version), MARKER).os;
      expect(os('ubuntu', '"24.04"')).toEqual({ product: 'ubuntu', version: '24.04', origin: 'distro' });
      expect(os('debian', '12')).toEqual({ product: 'debian', version: '12', origin: 'distro' });
      expect(os('"rocky"', '"9.4"')).toEqual({ product: 'rocky-linux', version: '9.4', origin: 'distro' });
      expect(os('almalinux', '9.5')?.product).toBe('almalinux');
      expect(os('arch', '')).toBeNull();
      expect(os('debian', '')).toBeNull(); // testing has no VERSION_ID
    });

    it('reads rpm’s packages by their vendor', () => {
      const output = [
        say('rpm', 'php-common', '8.2.13', 'AlmaLinux'),
        say('rpm', 'nodejs', '20.18.0', 'NodeSource'),
        say('rpm', 'nginx', '1.26.2', 'Nginx, Inc.'),
        say('rpm', 'redis', '7.2.6', 'Remi’s RPM repository <https://rpms.remirepo.net/>'),
        say('rpm', 'postgresql-server', '13.16', 'Rocky Enterprise Software Foundation'),
        say('rpm', 'kernel', '5.14.0', 'Rocky Enterprise Software Foundation'),
      ].join('');
      expect(parseEolRead(output, MARKER).installed).toEqual([
        { product: 'php', version: '8.2.13', origin: 'distro' },
        { product: 'nodejs', version: '20.18.0', origin: 'nodesource' },
        { product: 'nginx', version: '1.26.2', origin: 'nginxOrg' },
        { product: 'redis', version: '7.2.6', origin: 'upstream' },
        { product: 'postgresql', version: '13.16', origin: 'distro' },
      ]);
    });

    it('lists a runtime on PATH that differs from its package as built by hand, and reads only its own frames', () => {
      const output = [
        'Welcome to Ubuntu 24.04.1 LTS\n',
        say('deb', 'nginx', '1.24.0-2ubuntu7.1'),
        say('bin', 'nginx', 'nginx version: nginx/1.27.3'),
        say('bin', 'node', 'v20.18.0'),
        say('bin', 'php', 'PHP 8.3.6'),
        `\u001e${OTHER}\u001fdeb\u001fmariadb-server\u001f1:10.11.8-0ubuntu0.24.04.1\n`,
      ].join('');
      expect(parseEolRead(output, MARKER).installed).toEqual([
        { product: 'nginx', version: '1.24.0', origin: 'unknown' },
        { product: 'nginx', version: '1.27.3', origin: 'upstream' },
        { product: 'nodejs', version: '20.18.0', origin: 'upstream' },
      ]);
    });

    it('reads only the names it knows: one a prototype answers to is none (security review)', () => {
      const output = [
        say('os', 'constructor', '1'),
        say('bin', 'constructor', 'v1.0'),
        say('rpm', '__proto__', '1.0', 'AlmaLinux'),
        say('rpm', 'constructor', '1.0', 'AlmaLinux'),
      ].join('');
      expect(parseEolRead(output, MARKER)).toEqual({ os: null, installed: [] });
    });

    it('takes a package’s upstream version: no epoch, no revision', () => {
      expect(upstreamVersion('1:10.11.8-0ubuntu0.24.04.1')).toBe('10.11.8');
      expect(upstreamVersion('8.3.14-1+ubuntu24.04.1+deb.sury.org+1')).toBe('8.3.14');
      expect(upstreamVersion('18.19.1+dfsg-6ubuntu5')).toBe('18.19.1');
      expect(upstreamVersion('16.4-0ubuntu0.24.04.2')).toBe('16.4');
      expect(upstreamVersion('1.26.2-1~noble')).toBe('1.26.2');
      expect(upstreamVersion('$(touch pwned)')).toBeNull();
    });
  });
});

describe('where an installed package came from', () => {
  const policy = readFileSync(`${FIXTURES}apt-cache-policy-packages.txt`, 'utf8').split('\n');

  it('takes the sources of the installed version only, never the candidate’s', () => {
    const sources = installedSources(policy);
    expect(sources.get('postgresql-16')).toEqual([
      'http://mirror.hetzner.com/ubuntu/packages noble-updates/main amd64 Packages',
      'http://mirror.hetzner.com/ubuntu/security noble-security/main amd64 Packages',
      '/var/lib/dpkg/status',
    ]);
    expect(sources.get('php8.3-common')).toEqual([
      'https://ppa.launchpadcontent.net/ondrej/php/ubuntu noble/main amd64 Packages',
      '/var/lib/dpkg/status',
    ]);
  });

  it('reads only the Origin and component of a Release line', () => {
    expect(releaseFields('v=24.04,o=Ubuntu,a=noble,__proto__=x,oops,c=main,b=amd64')).toEqual({
      o: 'Ubuntu',
      c: 'main',
    });
    expect(Object.getPrototypeOf(releaseFields('__proto__=x'))).toBe(Object.prototype);
  });

  it('tells the archive by its Release fields, wherever it is mirrored', () => {
    const ubuntu = (component: string) =>
      releaseFields(`v=24.04,o=Ubuntu,a=noble,n=noble,l=Ubuntu,c=${component}`);
    const mirror = 'http://mirror.hetzner.com/ubuntu/packages noble/main amd64 Packages';
    expect(sourceOrigin(mirror, ubuntu('main'))).toBe('distro');
    expect(sourceOrigin(mirror.replace('/main', '/universe'), ubuntu('universe'))).toBe('distroUniverse');
    // Ubuntu Pro's archive covers universe.
    expect(
      sourceOrigin('https://esm.ubuntu.com/apps/ubuntu noble-apps-security/main amd64 Packages', {
        o: 'UbuntuESMApps',
        c: 'main',
      }),
    ).toBe('distro');
    expect(
      sourceOrigin('http://deb.debian.org/debian-security bookworm-security/main amd64 Packages', {
        o: 'Debian',
        c: 'main',
      }),
    ).toBe('distro');
    // A third-party repository named after the release is still upstream.
    expect(
      sourceOrigin('https://packages.redis.io/deb noble/main amd64 Packages', {
        o: 'packages.redis.io',
        c: 'main',
      }),
    ).toBe('upstream');
    expect(
      sourceOrigin(
        'https://ppa.launchpadcontent.net/ondrej/nginx/ubuntu noble/main amd64 Packages',
        undefined,
      ),
    ).toBe('ppa');
    expect(sourceOrigin('https://deb.nodesource.com/node_22.x nodistro/main amd64 Packages', undefined)).toBe(
      'nodesource',
    );
    expect(sourceOrigin('http://nginx.org/packages/ubuntu noble/nginx amd64 Packages', undefined)).toBe(
      'nginxOrg',
    );
    expect(sourceOrigin('file:/srv/apt-vm-test ./ Packages', undefined)).toBe('upstream');
    expect(sourceOrigin('/var/lib/dpkg/status', { a: 'now' })).toBeNull();
  });

  it('falls back on the archives’ own hosts when no Release fields were read', () => {
    expect(sourceOrigin('http://archive.ubuntu.com/ubuntu noble/universe amd64 Packages', undefined)).toBe(
      'distroUniverse',
    );
    expect(
      sourceOrigin('http://eu-west-1.ec2.archive.ubuntu.com/ubuntu noble/main amd64 Packages', undefined),
    ).toBe('distro');
    expect(sourceOrigin('http://deb.debian.org/debian bookworm/main amd64 Packages', undefined)).toBe(
      'distro',
    );
    expect(
      sourceOrigin('http://archive.ubuntu.com.example.net/ubuntu noble/main amd64 Packages', undefined),
    ).toBe('upstream');
  });

  it('prefers the archive, and calls a version only dpkg lists unknown', () => {
    const releases = new Map([
      ['http://archive.ubuntu.com/ubuntu noble/main amd64 Packages', { o: 'Ubuntu', c: 'main' }],
    ]);
    expect(aptOrigin(['/var/lib/dpkg/status'], releases)).toBe('unknown');
    expect(
      aptOrigin(
        [
          'https://ppa.launchpadcontent.net/a/b/ubuntu noble/main amd64 Packages',
          'http://archive.ubuntu.com/ubuntu noble/main amd64 Packages',
        ],
        releases,
      ),
    ).toBe('distro');
  });

  it('reads rpm’s vendor', () => {
    expect(rpmOrigin('AlmaLinux')).toBe('distro');
    expect(rpmOrigin('Rocky Enterprise Software Foundation')).toBe('distro');
    expect(rpmOrigin('Fedora Project')).toBe('upstream');
    expect(rpmOrigin('(none)')).toBe('unknown');
  });
});
