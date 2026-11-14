import { spawnSync } from 'node:child_process';

import { ServerProbeSchema } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseProbe, PROBE_HEADER, PROBE_TIMEOUT_MS, probeScript, probeServer } from '#core/servers/probe';

// Deploy Phase 2 plan §2 choice 10 and §3.3: the read-only probe of a Server, parsed from the outputs Ubuntu 24.04,
// Debian 12 and Alpine (unsupported) give. Every line is framed with a random marker; a field the server controls is
// capped, and a line with another marker is ignored.

const MARKER = '0123456789abcdef0123456789abcdef';
const OTHER = 'ffffffffffffffffffffffffffffffff';
const AT = new Date('2026-10-23T09:00:00.000Z');
const say = (key: string, ...fields: string[]): string =>
  `\u001e${MARKER}\u001f${[key, ...fields].join('\u001f')}\n`;

const UBUNTU = [
  'Welcome to Ubuntu 24.04.1 LTS\n', // a login banner is never a field
  say('os.id', 'ubuntu'),
  say('os.version', '"24.04"'),
  say('os.pretty', '"Ubuntu 24.04.1 LTS"'),
  say('uptime', '86400.52'),
  say('load', '0.15 0.10 0.05'),
  say('memory', '4026532 3021000'),
  say('disk', '41152736 30123456'),
  say('uid', '1000'),
  say('home', '/home/deploy'),
  say('sudo.exit', '0'),
  say('sudo.message', ''),
  say('php', '8.2', 'inactive'),
  say('php', '8.3', 'active'),
  say('php.cli', '/usr/bin/php8.3'),
  say('service', 'mysql', 'install ok installed', 'active', '8.0.39-0ubuntu0.24.04.2'),
  say('service', 'mariadb', '', '', ''),
  say('service', 'postgresql', '', 'inactive', ''),
  say('service', 'redis', 'install ok installed', 'failed', '5:7.0.15-1build2'),
  say('tool', 'nginx', 'nginx version: nginx/1.24.0 (Ubuntu)'),
  say('tool', 'supervisor', '4.2.5'),
  say('tool', 'ufw', 'ufw 0.36.2'),
].join('');

const DEBIAN = [
  say('os.id', 'debian'),
  say('os.version', '"12"'),
  say('os.pretty', '"Debian GNU/Linux 12 (bookworm)"'),
  say('uptime', '120.00'),
  say('load', '1.50 0.75 0.20'),
  say('memory', '2014000 1500000'),
  say('disk', '20511356 15000000'),
  say('uid', '1001'),
  say('home', '/home/app'),
  say('groups', 'app sudo'),
  say('sudo.exit', '1'),
  say('sudo.message', 'sudo: a password is required'),
  say('php', '8.3', 'missing'),
  say('php.cli', ''),
].join('');

const ALPINE = [
  say('os.id', 'alpine'),
  say('os.version', '3.20.3'),
  say('os.pretty', '"Alpine Linux v3.20"'),
  say('uptime', '5.1'),
  say('load', '0.00 0.00 0.00'),
  say('memory', '1000000 900000'),
  say('disk', '1000 500'),
  say('uid', '0'),
  say('home', '/root'),
].join('');

describe('the server probe', () => {
  it('reads with one script that inserts only the marker, as an assignment', async () => {
    const script = probeScript(MARKER);
    expect(script.split('\n')[0]).toBe(PROBE_HEADER);
    expect(script).toContain(`K='${MARKER}'`);
    // Read-only and without a password: sudo runs only `true`, never asks (-n), and reads nothing from stdin.
    expect([...script.matchAll(/sudo -.*$/gm)].map(([line]) => line)).toEqual([
      'sudo -n true 2>&1 </dev/null); c=$?',
    ]);
    // Commands that can hang (a slow DNS lookup in sudo, systemd, a tool's start-up) run under `timeout`.
    expect(script).toContain(
      't() { if command -v timeout >/dev/null 2>&1; then timeout 5 "$@"; else "$@"; fi; }',
    );
    expect(script).toContain('m=$(t sudo -n true');
    expect(script.match(/systemctl/g)).toHaveLength(script.match(/t systemctl/g)?.length ?? -1);
    expect(script).toContain('"$(t "$2" "$3" 2>&1 </dev/null | first)"');
    await expect(script).toMatchFileSnapshot('golden/probe.sh.golden');
  });

  it.skipIf(process.platform === 'win32')('is a script bash parses', () => {
    const checked = spawnSync('bash', ['-n', '-c', probeScript(MARKER)], { encoding: 'utf8' });
    expect(checked.stderr).toBe('');
    expect(checked.status).toBe(0);
  });

  it('parses Ubuntu 24.04 with passwordless sudo', () => {
    const probe = parseProbe(UBUNTU, MARKER, AT);
    expect(ServerProbeSchema.parse(probe)).toEqual({
      os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
      supported: true,
      uptimeSeconds: 86400,
      load: [0.15, 0.1, 0.05],
      memory: { totalKb: 4026532, availableKb: 3021000 },
      disk: { totalKb: 41152736, freeKb: 30123456 },
      privilege: 'sudo',
      home: '/home/deploy',
      php: [
        { version: '8.2', fpm: 'inactive', cliDefault: false },
        { version: '8.3', fpm: 'active', cliDefault: true },
      ],
      services: [
        { id: 'mysql', installed: true, active: true, version: '8.0.39-0ubuntu0.24.04.2' },
        { id: 'mariadb', installed: false, active: false, version: null },
        { id: 'postgresql', installed: false, active: false, version: null },
        { id: 'redis', installed: true, active: false, version: '5:7.0.15-1build2' },
      ],
      tools: { nginx: '1.24.0', supervisor: '4.2.5', certbot: null, ufw: '0.36.2' },
      probedAt: AT.toISOString(),
    });
  });

  it('reads sudoPassword from sudo -n’s message, and lists PHP without its FPM', () => {
    const probe = parseProbe(DEBIAN, MARKER, AT);
    expect(probe).toMatchObject({
      os: { id: 'debian', version: '12' },
      supported: true,
      privilege: 'sudoPassword',
      home: '/home/app',
      php: [{ version: '8.3', fpm: 'missing', cliDefault: false }],
      tools: { nginx: null, supervisor: null, certbot: null, ufw: null },
    });
    expect(probe.services.every((s) => !s.installed && !s.active && s.version === null)).toBe(true);
  });

  it('says none when sudo asks for a password but the user isn’t in an admin group', () => {
    const groups = (names: string) => DEBIAN.replace(say('groups', 'app sudo'), say('groups', names));
    expect(parseProbe(groups('app www-data'), MARKER, AT).privilege).toBe('none');
    for (const group of ['admin', 'wheel'])
      expect(parseProbe(groups(`app ${group}`), MARKER, AT).privilege).toBe('sudoPassword');
  });

  it('says none without sudo, or when sudo refuses for another reason', () => {
    const without = DEBIAN.split('\n')
      .filter((line) => !line.includes('sudo.'))
      .join('\n');
    expect(parseProbe(without, MARKER, AT).privilege).toBe('none');
    const refused = DEBIAN.replace(
      'sudo: a password is required',
      'sudo: sorry, you must have a tty to run sudo',
    );
    expect(parseProbe(refused, MARKER, AT).privilege).toBe('none');
  });

  it('supports Ubuntu 24.04 and 26.04 and Debian 12, but not Ubuntu 22.04 (deploy Phase 3 plan §1.2 item 14)', () => {
    const release = (version: string) =>
      UBUNTU.replace(say('os.version', '"24.04"'), say('os.version', `"${version}"`));
    expect(parseProbe(release('26.04'), MARKER, AT).supported).toBe(true);
    expect(parseProbe(release('24.04'), MARKER, AT).supported).toBe(true);
    expect(parseProbe(release('22.04'), MARKER, AT).supported).toBe(false);
    expect(parseProbe(release('25.10'), MARKER, AT).supported).toBe(false); // an interim release
    expect(parseProbe(DEBIAN, MARKER, AT).supported).toBe(true);
  });

  it('marks Alpine unsupported and root as root', () => {
    const probe = parseProbe(ALPINE, MARKER, AT);
    expect(ServerProbeSchema.parse(probe)).toMatchObject({
      os: { id: 'alpine', version: '3.20.3', pretty: 'Alpine Linux v3.20' },
      supported: false,
      privilege: 'root',
      home: '/root',
      php: [],
    });
    expect(parseProbe(ALPINE.replace(say('os.id', 'alpine'), ''), MARKER, AT).os).toBeNull();
  });

  it('caps every field the server controls', () => {
    const long = 'x'.repeat(5000);
    const probe = parseProbe(
      [
        say('os.id', long),
        say('os.version', long),
        say('os.pretty', long),
        say('uptime', '9'.repeat(400)),
        say('load', `${'9'.repeat(400)} -1 nope`),
        say('memory', `${long} 12`),
        say('disk', '1 2'),
        say('uid', '1000'),
        say('home', '/home/deploy'),
        ...Array.from({ length: 40 }, (_, i) => say('php', `${i % 99}.${i}`, 'active')),
        say('service', 'redis', 'install ok installed', 'active', long),
        say('tool', 'nginx', long),
        say('tool', 'certbot', 'certbot 2.9.0'),
        say('tool', 'certbot', 'certbot 9.9.9'), // the first of a field counts
      ].join(''),
      MARKER,
      AT,
    );
    expect(ServerProbeSchema.safeParse(probe).success).toBe(true);
    expect(probe.os?.id).toHaveLength(64);
    expect(probe.os?.pretty).toHaveLength(256);
    expect(Number.isSafeInteger(probe.uptimeSeconds)).toBe(true);
    expect(probe.load.every((n) => Number.isFinite(n) && n >= 0)).toBe(true);
    expect(probe.memory).toEqual({ totalKb: 0, availableKb: 12 });
    expect(probe.php).toHaveLength(16);
    expect(probe.services.find((s) => s.id === 'redis')?.version).toHaveLength(64);
    expect(probe.tools.nginx).toHaveLength(64);
    expect(probe.tools.certbot).toBe('2.9.0');
  });

  it('ignores lines framed with another marker, and fields that aren’t what they claim', () => {
    const forged = `\u001e${OTHER}\u001fuid\u001f0\n\u001e${OTHER}\u001fsudo.exit\u001f0\n`;
    const probe = parseProbe(forged + DEBIAN, MARKER, AT);
    expect(probe.privilege).toBe('sudoPassword');
    expect(
      parseProbe(
        DEBIAN.replace(say('php', '8.3', 'missing'), say('php', '8.3; rm -rf /', 'active')),
        MARKER,
        AT,
      ).php,
    ).toEqual([]);
  });

  it('refuses a home folder that isn’t a plain absolute path, without echoing it', () => {
    for (const home of ['relative/home', '/home/a b', '/home/../etc', ''])
      expect(() =>
        parseProbe(DEBIAN.replace(say('home', '/home/app'), say('home', home)), MARKER, AT),
      ).toThrow(
        expect.objectContaining({
          code: 'TOOL_FAILED',
          message: expect.not.stringContaining(home || '\0') as unknown,
        }),
      );
  });

  it('runs the script over the session with bash, and fails without the server’s stderr', async () => {
    const commands: string[] = [];
    const session = (code = 0): SshSession => ({
      exec: (command) => {
        commands.push(command);
        // The marker is random per probe: the recorded output, framed with this probe's.
        const marker = /K='\\''([0-9a-f]{32})/.exec(command)?.[1] ?? '';
        return Promise.resolve({ stdout: UBUNTU.replaceAll(MARKER, marker), stderr: 'secret stderr', code });
      },
      spawn: () => Promise.reject(new Error('not used')),
      close: () => Promise.resolve(),
    });
    const probe = await probeServer(session());
    expect(probe.privilege).toBe('sudo');
    expect(Date.parse(probe.probedAt)).not.toBeNaN();
    expect(commands[0]?.startsWith(`bash -c '${PROBE_HEADER}`)).toBe(true);
    await probeServer(session());
    const markers = commands.map((command) => /K='\\''([0-9a-f]{32})/.exec(command)?.[1]);
    expect(markers[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(markers[1]).not.toBe(markers[0]);
    const failed = probeServer(session(127));
    await expect(failed).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    await expect(failed).rejects.not.toThrow(/secret stderr/);
  });

  describe('its deadline', () => {
    afterEach(() => vi.useRealTimers());

    /** A session whose probe never answers: it ends only when its signal aborts, as @suite/ssh's exec does. */
    const silent = (seen: (AbortSignal | undefined)[]): SshSession => ({
      exec: (_command, options) =>
        new Promise((_resolve, reject) => {
          seen.push(options?.signal);
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      spawn: () => Promise.reject(new Error('not used')),
      close: () => Promise.resolve(),
    });

    it('gives up with TIMEOUT when the server doesn’t answer in time', async () => {
      vi.useFakeTimers();
      const seen: (AbortSignal | undefined)[] = [];
      const probing = probeServer(silent(seen));
      const settled = expect(probing).rejects.toMatchObject({ code: 'TIMEOUT' });
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1);
      await settled;
      expect(seen[0]?.aborted).toBe(true);
    });

    it('stops when the caller cancels', async () => {
      const seen: (AbortSignal | undefined)[] = [];
      const cancel = new AbortController();
      const probing = probeServer(silent(seen), cancel.signal);
      cancel.abort();
      await expect(probing).rejects.toMatchObject({ code: 'CANCELLED' });
      expect(seen[0]?.aborted).toBe(true);
    });
  });
});
