import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { AUDIT_PORTS_MAX, AUDIT_SUDO_USERS_MAX, ServerAuditSchema } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterAll, describe, expect, it } from 'vitest';

import {
  AUDIT_HEADER,
  AUDIT_OUTPUT_MAX_BYTES,
  auditScript,
  parseAudit,
  readAudit,
  type AuditRead,
} from '#core/servers/audit';

// Deploy Phase 4 plan §3.3 (DEPLOY-40): the audit's read-only script and its parser. The script inserts nothing but a
// random marker, reads as root only through `sudo -n -- <argv>` (never a root shell), and frames every line it prints;
// its output is the Server's own, so the parser keeps only fields that match their format, and drops the rest.

const MARKER = '0123456789abcdef0123456789abcdef';
const OTHER = 'ffffffffffffffffffffffffffffffff';
const say = (key: string, ...fields: string[]): string =>
  `\u001e${MARKER}\u001f${[key, ...fields].join('\u001f')}\n`;

/** A provisioned Ubuntu 24.04, read as root. */
const HARDENED = [
  'Welcome to Ubuntu 24.04.1 LTS\n', // a login banner is never a field
  say('sshd.read', 'yes'),
  say('sshd', 'port', '22'),
  say('sshd', 'permitrootlogin', 'no'),
  say('sshd', 'passwordauthentication', 'no'),
  say('sshd', 'kbdinteractiveauthentication', 'no'),
  say('sshd', 'usepam', 'yes'),
  say('uu', 'install ok installed'),
  say('periodic', 'APT::Periodic::Update-Package-Lists', '"1";'),
  say('periodic', 'APT::Periodic::Unattended-Upgrade', '"1";'),
  say('sudo', 'ubuntu', 'yes'),
  say('sudo', 'deploy', 'no'),
  say('fail2ban', 'active'),
  say('updates', '0'),
  say('foreign', '0'),
  say('ports.root', 'yes'),
  say(
    'port',
    'tcp   LISTEN 0      4096         0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=812,fd=3))',
  ),
  say(
    'port',
    'tcp   LISTEN 0      511          0.0.0.0:443        0.0.0.0:*    users:(("nginx",pid=901,fd=7))',
  ),
  say(
    'port',
    'tcp   LISTEN 0      4096   127.0.0.53%lo:53         0.0.0.0:*    users:(("systemd-resolve",pid=500,fd=15))',
  ),
  say(
    'port',
    'tcp   LISTEN 0      4096            [::]:22            [::]:*    users:(("sshd",pid=812,fd=4))',
  ),
  say(
    'port',
    'udp   UNCONN 0      0          127.0.0.1:323        0.0.0.0:*    users:(("chronyd",pid=650,fd=5))',
  ),
].join('');

/** A Server set up by hand, read as root: passwords on, root login on, MySQL open, Docker's chains, waiting updates. */
const OPEN = [
  say('sshd.read', 'yes'),
  say('sshd', 'port', '2222'),
  say('sshd', 'port', '22'),
  say('sshd', 'permitrootlogin', 'yes'),
  say('sshd', 'passwordauthentication', 'yes'),
  say('sshd', 'kbdinteractiveauthentication', 'no'),
  say('sshd', 'usepam', 'yes'),
  say('uu', 'deinstall ok config-files'),
  say('periodic', 'APT::Periodic::Unattended-Upgrade', '"0";'),
  say('reboot', 'yes'),
  say('fail2ban', 'inactive'),
  say('updates', '7'),
  say('foreign', '12'),
  say('ports.root', 'yes'),
  say('port', 'tcp LISTEN 0 151 *:3306 *:* users:(("mysqld",pid=1200,fd=21))'),
].join('');

/** The same Server, read by a login without passwordless sudo. */
const NO_ROOT = [
  say('uu', 'install ok installed'),
  say('periodic', 'APT::Periodic::Update-Package-Lists', '"1";'),
  say('periodic', 'APT::Periodic::Unattended-Upgrade', '"1";'),
  say('sudo', 'ubuntu', ''),
  say('fail2ban', 'active'),
  say('updates', '2'),
  say('port', 'tcp LISTEN 0 151 0.0.0.0:3306 0.0.0.0:*'),
].join('');

describe('the audit script', () => {
  it('starts with its header and inserts only the marker, as an assignment', () => {
    const script = auditScript(MARKER, 'sudo');
    expect(script.split('\n')[0]).toBe(AUDIT_HEADER);
    expect(script).toContain(`K='${MARKER}'`);
    expect(() => auditScript('not a marker', 'sudo')).toThrow();
  });

  it('reads as root only through sudo -n -- <argv>, never with a password or a root shell', () => {
    const sudo = auditScript(MARKER, 'sudo');
    expect(sudo).toContain('r() { sudo -n -- "$@" </dev/null; }');
    // Every sudo asks nothing (-n); none runs a shell.
    for (const [line] of sudo.matchAll(/\bsudo\b.*$/gm)) expect(line).toMatch(/\bsudo -n\b/);
    expect(sudo).not.toMatch(/\br(?:t \d+)? (?:bash|sh|env)\b/);
    expect(auditScript(MARKER, 'root')).toContain('r() { "$@" </dev/null; }');
    expect(auditScript(MARKER, null)).toContain('r() { return 1; }');
  });

  it('changes nothing: no command that writes, installs or restarts', () => {
    const script = auditScript(MARKER, 'sudo');
    expect(script).not.toMatch(/\b(?:install|rm|mv|tee|chmod|chown|restart|reload|enable|disable)\b/);
    expect(script).not.toMatch(/apt-get (?!-s )/);
    expect(script).not.toMatch(/>\s*\/(?!dev\/null)/);
    // Security review of #402, item 4: the simulation writes no package cache, even when the login is root.
    expect(script).toContain('apt-get -s -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= ');
  });

  it('is a script bash parses, for each way of reading as root', () => {
    for (const root of ['sudo', 'root', null] as const) {
      const { status, stderr } = spawnSync('bash', ['-n', '-c', auditScript(MARKER, root)]);
      expect([root, status, stderr.toString()]).toEqual([root, 0, '']);
    }
  });

  it('leaves out the update simulation when asked: the monitor applet reads its updates on their own', () => {
    const script = auditScript(MARKER, 'sudo', { updates: false });
    expect(script).not.toContain('apt-get');
    expect(script).toContain('sshd -T');
    expect(spawnSync('bash', ['-n', '-c', script]).status).toBe(0);
  });
});

describe('the audit parser', () => {
  it('reads a provisioned Server as root', () => {
    expect(parseAudit(HARDENED, MARKER)).toEqual<AuditRead>({
      sshd: {
        passwordAuthentication: false,
        kbdInteractiveAuthentication: false,
        usePam: true,
        permitRootLogin: 'no',
        ports: [22],
      },
      unattendedUpgrades: true,
      sudoUsers: [
        { name: 'ubuntu', unprompted: true },
        { name: 'deploy', unprompted: false },
      ],
      ports: [
        { protocol: 'tcp', address: '0.0.0.0', port: 22, process: 'sshd', public: true },
        { protocol: 'tcp', address: '[::]', port: 22, process: 'sshd', public: true },
        { protocol: 'tcp', address: '127.0.0.53%lo', port: 53, process: 'systemd-resolve', public: false },
        { protocol: 'udp', address: '127.0.0.1', port: 323, process: 'chronyd', public: false },
        { protocol: 'tcp', address: '0.0.0.0', port: 443, process: 'nginx', public: true },
      ],
      rebootRequired: false,
      fail2ban: true,
      securityUpdates: 0,
      foreignRules: 0,
    });
  });

  it('reads what a Server set up by hand gives away', () => {
    const read = parseAudit(OPEN, MARKER);
    expect(read.sshd).toEqual({
      passwordAuthentication: true,
      kbdInteractiveAuthentication: false,
      usePam: true,
      permitRootLogin: 'yes',
      ports: [2222, 22],
    });
    expect(read).toMatchObject({
      unattendedUpgrades: false,
      sudoUsers: [],
      ports: [{ protocol: 'tcp', address: '*', port: 3306, process: 'mysqld', public: true }],
      rebootRequired: true,
      fail2ban: false,
      securityUpdates: 7,
      foreignRules: 12,
    });
  });

  it('leaves out what needs root without it: sshd, NOPASSWD, process names and other firewalls', () => {
    expect(parseAudit(NO_ROOT, MARKER)).toEqual<AuditRead>({
      sshd: null,
      unattendedUpgrades: true,
      sudoUsers: [{ name: 'ubuntu', unprompted: null }],
      ports: [{ protocol: 'tcp', address: '0.0.0.0', port: 3306, process: null, public: true }],
      rebootRequired: false,
      fail2ban: true,
      securityUpdates: 2,
      foreignRules: null,
    });
  });

  it('needs both periodic switches on, and the package installed, for unattended upgrades', () => {
    const uu = (status: string, lists: string, upgrade: string) =>
      parseAudit(
        [
          say('uu', status),
          say('periodic', 'APT::Periodic::Update-Package-Lists', lists),
          say('periodic', 'APT::Periodic::Unattended-Upgrade', upgrade),
        ].join(''),
        MARKER,
      ).unattendedUpgrades;
    expect(uu('install ok installed', '"1";', '"1";')).toBe(true);
    expect(uu('install ok installed', '"1d";', '"always";')).toBe(true);
    expect(uu('install ok installed', '"1";', '"0";')).toBe(false);
    expect(uu('install ok installed', '"0";', '"1";')).toBe(false);
    expect(uu('install ok installed', '"";', '"1";')).toBe(false);
    expect(uu('deinstall ok config-files', '"1";', '"1";')).toBe(false);
    expect(parseAudit(say('uu', 'install ok installed'), MARKER).unattendedUpgrades).toBe(false);
  });

  it('reads only its own lines, each field checked: the rest of the output is the Server’s and is dropped', () => {
    const read = parseAudit(
      [
        `\u001e${OTHER}\u001f${['sshd.read', 'yes'].join('\u001f')}\n`, // another marker: a profile's echo
        say('sudo', 'root;rm -rf /', 'yes'),
        say('sudo', '-x', 'yes'),
        say('sudo', 'deploy', 'maybe'),
        say('sudo', 'deploy', 'yes'), // a name twice keeps its first line
        say('updates', '12abc'),
        say('foreign', '-1'),
        say('reboot', 'no'),
        say('fail2ban', 'active\u001b[31m'),
        say('port', 'tcp LISTEN 0 1 0.0.0.0:99999 0.0.0.0:*'),
        say('port', 'tcp LISTEN 0 1 0.0.0.0:* 0.0.0.0:*'),
        say('port', 'raw UNCONN 0 0 0.0.0.0:255 0.0.0.0:*'),
        say('port', 'tcp LISTEN 0 1 <script>:80 0.0.0.0:*'),
        say('port', 'tcp LISTEN 0 1 0.0.0.0:8080 0.0.0.0:* users:(("a b<i>",pid=1,fd=3))'),
        say('port', 'tcp LISTEN 0 1 0.0.0.0:8080 0.0.0.0:*'), // the same socket twice
        say('port', 'garbage'),
      ].join(''),
      MARKER,
    );
    expect(read.sshd).toBeNull();
    expect(read.sudoUsers).toEqual([{ name: 'deploy', unprompted: null }]);
    expect(read.securityUpdates).toBeNull();
    expect(read.foreignRules).toBeNull();
    expect(read.rebootRequired).toBe(false);
    expect(read.fail2ban).toBe(false);
    // No `ports.root` line: process names are dropped, as a login without root can't have read them.
    expect(read.ports).toEqual([
      { protocol: 'tcp', address: '0.0.0.0', port: 8080, process: null, public: true },
    ]);
  });

  it('keeps a process name only when it is a plain one', () => {
    const read = parseAudit(
      [
        say('ports.root', 'yes'),
        say('port', 'tcp LISTEN 0 1 0.0.0.0:8080 0.0.0.0:* users:(("a b<i>",pid=1,fd=3))'),
        say('port', 'tcp LISTEN 0 1 0.0.0.0:9000 0.0.0.0:* users:(("php-fpm8.3",pid=2,fd=3))'),
      ].join(''),
      MARKER,
    );
    expect(read.ports.map((port) => port.process)).toEqual([null, 'php-fpm8.3']);
  });

  it('caps every list at the contract’s limits, and ignores sshd values that aren’t plain', () => {
    const many = [
      say('sshd.read', 'yes'),
      say('sshd', 'permitrootlogin', 'yes\u0007'),
      say('sshd', 'port', '70000'),
      ...Array.from({ length: 300 }, (_, n) => say('port', `tcp LISTEN 0 1 0.0.0.0:${1000 + n} 0.0.0.0:*`)),
      ...Array.from({ length: 80 }, (_, n) => say('sudo', `user${n}`, 'no')),
    ].join('');
    const read = parseAudit(many, MARKER);
    expect(read.ports).toHaveLength(AUDIT_PORTS_MAX);
    expect(read.sudoUsers).toHaveLength(AUDIT_SUDO_USERS_MAX);
    expect(read.sshd).toEqual({
      passwordAuthentication: false,
      kbdInteractiveAuthentication: false,
      usePam: false,
      permitRootLogin: null,
      ports: [],
    });
  });

  it('gives values a ServerAudit can hold', () => {
    const read = parseAudit(HARDENED + OPEN, MARKER);
    const audit = {
      serverId: 's1',
      auditedAt: '2026-10-28T10:00:00.000Z',
      partial: false,
      needsSudo: [],
      findings: [],
      ports: read.ports,
      sudoUsers: read.sudoUsers,
      securityUpdates: read.securityUpdates,
    };
    expect(ServerAuditSchema.safeParse(audit).success).toBe(true);
  });
});

describe('reading the audit', () => {
  it('runs the script with bash, its output capped, and parses it', async () => {
    let sent = '';
    let options: { maxOutputBytes?: number } | undefined;
    const session: SshSession = {
      exec: (command, opts) => {
        [sent, options] = [command, opts];
        const marker = /K=\W*([0-9a-f]{32})/.exec(command)?.[1] ?? '';
        return Promise.resolve({ stdout: HARDENED.replaceAll(MARKER, marker), stderr: '', code: 0 });
      },
      spawn: () => Promise.reject(new Error('no')),
      close: () => Promise.resolve(),
    };
    const read = await readAudit(session, 'sudo');
    expect(sent.startsWith("bash -c '# server audit (read-only)")).toBe(true);
    expect(options?.maxOutputBytes).toBe(AUDIT_OUTPUT_MAX_BYTES);
    expect(AUDIT_OUTPUT_MAX_BYTES).toBe(64 * 1024);
    expect(read.fail2ban).toBe(true);
  });

  // Security review of #402, item 3: the 64 KiB cap can cut the last line, and `0.0.0.0:3306` cut to `0.0.0.0:33`
  // would read as port 33. The session says it cut the output; the audit reads its whole lines.
  it('reads the whole lines of an output the cap cut, and drops the last one it cut short', async () => {
    const cut = `${say('fail2ban', 'active')}${say('port', 'tcp LISTEN 0 151 0.0.0.0:3306 0.0.0.0:*').slice(0, -13)}`;
    expect(cut.endsWith('0.0.0.0:33')).toBe(true);
    const session: SshSession = {
      exec: (command) => {
        const marker = /K=\W*([0-9a-f]{32})/.exec(command)?.[1] ?? '';
        return Promise.resolve({
          stdout: cut.replaceAll(MARKER, marker),
          stderr: '',
          code: 0,
          truncated: true,
        });
      },
      spawn: () => Promise.reject(new Error('no')),
      close: () => Promise.resolve(),
    };
    const read = await readAudit(session, 'sudo');
    expect(read.ports).toEqual([]);
    expect(read.fail2ban).toBe(true);
  });

  it('fails with TOOL_FAILED, never the Server’s stderr, and CANCELLED when its caller stops', async () => {
    const failing: SshSession = {
      exec: () => Promise.resolve({ stdout: '', stderr: 'secret=hunter2', code: 1 }),
      spawn: () => Promise.reject(new Error('no')),
      close: () => Promise.resolve(),
    };
    const error = await readAudit(failing, null).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'TOOL_FAILED' });
    expect(JSON.stringify(error)).not.toContain('hunter2');

    const stop = new AbortController();
    const hanging: SshSession = {
      exec: (_command, opts) =>
        new Promise((_resolve, reject) =>
          opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
      spawn: () => Promise.reject(new Error('no')),
      close: () => Promise.resolve(),
    };
    const pending = readAudit(hanging, null, stop.signal);
    stop.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

// The script run by the local shell, with the Server's tools as stubs first on the PATH: what it counts on the Server
// (other firewalls' rules, security updates) and what it asks sudo, end to end.
// macOS scans each new executable on its first run, so the first run can take seconds.
describe.skipIf(process.platform === 'win32')('the audit script on a shell', { timeout: 30_000 }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-audit-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const stub = (name: string, body: string) =>
    writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  stub(
    'sudo',
    [
      'log="$(dirname "$0")/sudo.log"; printf "%s\\n" "$*" >> "$log"',
      '[ "$1" = -n ] || exit 1; shift',
      // As root, `sudo -n -l -U <user>` lists what that user may run.
      'if [ "$1" = -l ]; then case "$3" in ubuntu) echo "    (ALL : ALL) NOPASSWD: ALL" ;; *) echo "    (ALL : ALL) ALL" ;; esac; exit 0; fi',
      '[ "$1" = -- ] || exit 1; shift; exec "$@"',
    ].join('\n'),
  );
  stub(
    'sshd',
    'printf "port 22\\npermitrootlogin without-password\\npasswordauthentication yes\\nusepam yes\\nciphers x\\n"',
  );
  stub(
    'ss',
    'case "$1" in *p*) echo "tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:((\\"sshd\\",pid=1,fd=3))" ;; ' +
      '*) echo "tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*" ;; esac',
  );
  stub(
    'getent',
    '[ "$1" = group ] || exit 2; case "$3" in sudo) echo "sudo:x:27:ubuntu,deploy,bad;name" ;; *) exit 2 ;; esac',
  );
  stub('dpkg-query', 'printf "install ok installed"');
  stub(
    'apt-config',
    'printf \'APT::Periodic::Update-Package-Lists "1";\\nAPT::Periodic::Unattended-Upgrade "1";\\nAPT::Other "x";\\n\'',
  );
  stub('systemctl', 'echo inactive; exit 3');
  stub(
    'apt-get',
    [
      'echo "NOTE: This is only a simulation!"',
      'echo "Inst libssl3t64 [3.0.13-0ubuntu3.1] (3.0.13-0ubuntu3.4 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [amd64])"',
      'echo "Inst openssh-server [1:9.6p1-3ubuntu13.4] (1:9.6p1-3ubuntu13.5 Ubuntu:24.04/noble-security [amd64])"',
      'echo "Inst vim [2:9.1.0016-1ubuntu7.2] (2:9.1.0016-1ubuntu7.3 Ubuntu:24.04/noble-updates [amd64])"',
      'echo "Conf vim (2:9.1.0016-1ubuntu7.3 Ubuntu:24.04/noble-security [amd64])"',
    ].join('\n'),
  );
  stub(
    'iptables-save',
    [
      'echo "*filter"',
      'echo ":INPUT DROP [0:0]"',
      'echo "-A INPUT -j ufw-before-logging-input"',
      'echo "-A ufw-user-input -p tcp -m tcp --dport 22 -j ACCEPT"',
      'echo "-A INPUT -p tcp -m multiport --dports 22 -j f2b-sshd"',
      'echo "-A f2b-sshd -j RETURN"',
      'echo "-A FORWARD -j DOCKER-USER"',
      'echo "-A DOCKER -d 172.17.0.2/32 -p tcp -m tcp --dport 3306 -j ACCEPT"',
      'echo "COMMIT"',
    ].join('\n'),
  );
  stub('ip6tables-save', 'echo "-A ufw6-user-input -p tcp --dport 22 -j ACCEPT"');
  // `nft list ruleset`, tab-indented: iptables-nft's own table (ufw's rules), fail2ban's, firewalld's with two rules,
  // and an empty `inet filter`, as Debian's default nftables.conf leaves it (security review of #402).
  stub(
    'nft',
    [
      '[ "$1 $2" = "list ruleset" ] || exit 1',
      "printf 'table ip filter {\\n\\tchain ufw-user-input {\\n\\t\\ttcp dport 22 accept\\n\\t}\\n}\\n'",
      "printf 'table inet f2b-table {\\n\\tchain f2b-chain {\\n\\t\\ttype filter hook input priority filter - 1; policy accept;\\n\\t\\tip saddr @addr-set-sshd reject\\n\\t}\\n}\\n'",
      "printf 'table inet firewalld {\\n\\tset blocked {\\n\\t\\ttype ipv4_addr\\n\\t\\telements = { 192.0.2.1 }\\n\\t}\\n'",
      "printf '\\tchain filter_INPUT {\\n\\t\\ttype filter hook input priority filter + 10; policy accept;\\n'",
      "printf '\\t\\tct state established,related accept\\n\\t\\ttcp dport { 80, 443 } accept\\n\\t}\\n}\\n'",
      "printf 'table inet filter {\\n\\tchain input {\\n\\t\\ttype filter hook input priority filter; policy accept;\\n\\t}\\n}\\n'",
    ].join('\n'),
  );

  const run = (root: 'sudo' | 'root' | null) => {
    rmSync(path.join(dir, 'sudo.log'), { force: true });
    const result = spawnSync('bash', ['-c', auditScript(MARKER, root)], {
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    return parseAudit(result.stdout, MARKER);
  };

  it('counts other firewalls’ rules and the security updates waiting, and reads as root through sudo', () => {
    const read = run('sudo');
    // DOCKER-USER's jump and DOCKER's rule, and firewalld's two rules: not ufw's, not fail2ban's. An empty table, and
    // a set's elements, count for nothing.
    expect(read.foreignRules).toBe(4);
    expect(read.securityUpdates).toBe(2);
    expect(read.sshd).toEqual({
      passwordAuthentication: true,
      kbdInteractiveAuthentication: false,
      usePam: true,
      permitRootLogin: 'without-password',
      ports: [22],
    });
    expect(read.sudoUsers).toEqual([
      { name: 'deploy', unprompted: false },
      { name: 'ubuntu', unprompted: true },
    ]);
    expect(read.ports).toEqual([
      { protocol: 'tcp', address: '0.0.0.0', port: 22, process: 'sshd', public: true },
    ]);
    expect(read.unattendedUpgrades).toBe(true);
    expect(read.fail2ban).toBe(false);
  });

  it('reads nothing as root without sudo, and is partial', () => {
    const read = run(null);
    expect(spawnSync('test', ['-e', path.join(dir, 'sudo.log')]).status).not.toBe(0);
    expect(read.sshd).toBeNull();
    expect(read.foreignRules).toBeNull();
    expect(read.sudoUsers).toEqual([
      { name: 'deploy', unprompted: null },
      { name: 'ubuntu', unprompted: null },
    ]);
    expect(read.ports).toEqual([
      { protocol: 'tcp', address: '0.0.0.0', port: 22, process: null, public: true },
    ]);
    expect(read.securityUpdates).toBe(2);
  });
});
