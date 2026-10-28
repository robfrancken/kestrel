import {
  AUDIT_FINDINGS_MAX,
  ServerAuditSchema,
  type ServerAuditFinding,
  type ServerDraft,
} from '@suite/contracts';
import type { SshExecResult, SshSession } from '@suite/ssh';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createServerAudits } from '#core/applets/deploy/audit/audit';
import { FIREWALL_READ_HEADER } from '#core/applets/deploy/changes/areas/firewall';
import { AUDIT_HEADER } from '#core/servers/audit';
import { PROBE_HEADER } from '#core/servers/probe';
import { createMemoryStore } from '#core/store/memory';
import { windowA } from '../../runtime/fakes';
import {
  fakeUfw,
  rulesFile,
  SSH4,
  SSH6,
  tuple,
  ufwSession,
  unwrap,
  type FakeUfw,
} from '../changes/firewall-fixtures';

// Deploy Phase 4 plan §3.3 (DEPLOY-40): deploy.audit.run and deploy.audit.last over a fake Server that answers the
// probe, the audit's script and the firewall area's reader with canned output. Each finding comes from that output,
// with the provisioning module that fixes it; without passwordless sudo the audit is partial and runs nothing as root;
// it runs only those three read-only scripts, and keeps the result as the Server's last audit.

const draft: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
};

const markerOf = (script: string): string => /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';
const ok = (stdout: string): SshExecResult => ({ stdout, stderr: '', code: 0 });

/** What the audit script prints on a provisioned Server: nothing to find. */
const CLEAN: string[][] = [
  ['sshd.read', 'yes'],
  ['sshd', 'port', '22'],
  ['sshd', 'permitrootlogin', 'no'],
  ['sshd', 'passwordauthentication', 'no'],
  ['sshd', 'kbdinteractiveauthentication', 'no'],
  ['sshd', 'usepam', 'yes'],
  ['uu', 'install ok installed'],
  ['periodic', 'APT::Periodic::Update-Package-Lists', '"1";'],
  ['periodic', 'APT::Periodic::Unattended-Upgrade', '"1";'],
  ['sudo', 'ubuntu', 'no'],
  ['fail2ban', 'active'],
  ['updates', '0'],
  ['foreign', '0'],
  ['ports.root', 'yes'],
  ['port', 'tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))'],
  ['port', 'tcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=2,fd=6))'],
  ['port', 'tcp LISTEN 0 511 0.0.0.0:443 0.0.0.0:* users:(("nginx",pid=2,fd=7))'],
  ['port', 'tcp LISTEN 0 151 127.0.0.1:3306 0.0.0.0:* users:(("mysqld",pid=3,fd=21))'],
];

/** The clean output with `patch`'s lines first: the parser keeps the first line of each kind. */
const withLines = (...patch: string[][]): string[][] => [...patch, ...CLEAN];

interface FakeAudit {
  ufw: FakeUfw;
  lines: string[][];
  /** Whether the login has passwordless sudo. */
  sudo: boolean;
}

function session(fake: FakeAudit): SshSession {
  const base = ufwSession(fake.ufw, (script) => {
    if (!script.startsWith(AUDIT_HEADER)) return null;
    const marker = markerOf(script);
    return ok(fake.lines.map((fields) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`).join(''));
  });
  return {
    ...base,
    exec(command, options) {
      const script = unwrap(command);
      if (!fake.sudo && script.startsWith(PROBE_HEADER)) {
        fake.ufw.scripts.push(script);
        const say = (...fields: string[]) => `\u001e${markerOf(script)}\u001f${fields.join('\u001f')}\n`;
        return Promise.resolve(
          ok(
            [
              say('uid', '1000'),
              say('home', '/home/deploy'),
              say('groups', 'deploy'),
              say('sudo.exit', '1'),
              say('sudo.message', 'sudo: a password is required'),
              say('tool', 'ufw', 'ufw 0.36.2'),
            ].join(''),
          ),
        );
      }
      return base.exec(command, options);
    },
  };
}

function setup(patch: Partial<FakeAudit> = {}) {
  const fake: FakeAudit = { ufw: fakeUfw(), lines: CLEAN, sudo: true, ...patch };
  const store = createMemoryStore();
  const server = store.servers.insert(draft);
  const audits = createServerAudits({
    store,
    open: () => Promise.resolve(session(fake)),
    now: () => new Date('2026-10-28T10:00:00.000Z'),
  });
  return { fake, store, serverId: server.id, audits, run: () => audits.run(server.id, windowA) };
}

const ids = (findings: readonly ServerAuditFinding[]) => findings.map((finding) => finding.id);
const found = async (patch: Partial<FakeAudit>) => (await setup(patch).run()).findings;

describe('the audit’s findings', () => {
  it('finds nothing on a provisioned Server, and lists its ports and sudo users', async () => {
    const audit = await setup().run();
    expect(ServerAuditSchema.safeParse(audit).success).toBe(true);
    expect(audit).toMatchObject({ partial: false, needsSudo: [], findings: [], securityUpdates: 0 });
    expect(audit.sudoUsers).toEqual([{ name: 'ubuntu', unprompted: false }]);
    expect(audit.ports.map((port) => `${port.address}:${port.port} ${port.process}`)).toEqual([
      '0.0.0.0:22 sshd',
      '0.0.0.0:80 nginx',
      '0.0.0.0:443 nginx',
      '127.0.0.1:3306 mysqld',
    ]);
  });

  it('finds password login, through PAM’s keyboard-interactive too, fixed by the ssh module', async () => {
    expect(await found({ lines: withLines(['sshd', 'passwordauthentication', 'yes']) })).toEqual([
      { id: 'passwordLogin', severity: 'high', subject: null, fix: 'ssh' },
    ]);
    expect(ids(await found({ lines: withLines(['sshd', 'kbdinteractiveauthentication', 'yes']) }))).toEqual([
      'passwordLogin',
    ]);
  });

  it('finds root login: high with a password, low with keys only', async () => {
    expect(await found({ lines: withLines(['sshd', 'permitrootlogin', 'yes']) })).toEqual([
      { id: 'rootLogin', severity: 'high', subject: null, fix: 'ssh' },
    ]);
    expect(await found({ lines: withLines(['sshd', 'permitrootlogin', 'prohibit-password']) })).toEqual([
      { id: 'rootLogin', severity: 'low', subject: null, fix: 'ssh' },
    ]);
  });

  it('finds the firewall off, or not installed, fixed by the firewall module', async () => {
    expect(await found({ ufw: fakeUfw({ enabled: false }) })).toContainEqual({
      id: 'firewallOff',
      severity: 'high',
      subject: null,
      fix: 'firewall',
    });
    expect(ids(await found({ ufw: fakeUfw({ installed: false }) }))).toContain('firewallOff');
  });

  it('finds a port open to every address that the firewall lets through, but not SSH’s, HTTP’s or HTTPS’s', async () => {
    const mysql = ['port', 'tcp LISTEN 0 151 0.0.0.0:3306 0.0.0.0:* users:(("mysqld",pid=3,fd=21))'];
    const v6 = ['port', 'tcp LISTEN 0 151 [::]:3306 [::]:* users:(("mysqld",pid=3,fd=22))'];
    const ssh = ['port', 'tcp LISTEN 0 4096 0.0.0.0:2222 0.0.0.0:* users:(("sshd",pid=1,fd=4))'];
    const sshdPort = ['sshd', 'port', '2222'];
    // ufw on, incoming denied, and no rule for 3306: closed.
    expect(await found({ lines: withLines(mysql) })).toEqual([]);
    // ufw off: open, once per port and protocol.
    expect(
      (await found({ lines: withLines(mysql, v6), ufw: fakeUfw({ enabled: false }) })).filter(
        (finding) => finding.id === 'openPort',
      ),
    ).toEqual([{ id: 'openPort', severity: 'high', subject: '0.0.0.0:3306/tcp', fix: 'firewall' }]);
    // A rule from anywhere lets it through: open, as the user chose.
    const allowed = fakeUfw({
      v4: rulesFile(SSH4, tuple('allow tcp 3306 0.0.0.0/0 any 0.0.0.0/0 in', 'db')),
      v6: rulesFile(SSH6, tuple('allow tcp 3306 ::/0 any ::/0 in', 'db')),
    });
    expect(await found({ lines: withLines(mysql), ufw: allowed })).toEqual([
      { id: 'openPort', severity: 'medium', subject: '0.0.0.0:3306/tcp', fix: 'firewall' },
    ]);
    // A rule from one network only: closed to everyone else.
    const office = fakeUfw({
      v4: rulesFile(SSH4, tuple('allow tcp 3306 0.0.0.0/0 any 203.0.113.0/24 in', 'db')),
    });
    expect(await found({ lines: withLines(mysql), ufw: office })).toEqual([]);
    // Incoming allowed by default: open.
    expect(ids(await found({ lines: withLines(mysql), ufw: fakeUfw({ input: '"ACCEPT"' }) }))).toEqual([
      'openPort',
    ]);
    // sshd's own port, whatever it is, is never one.
    expect(
      ids(await found({ lines: withLines(ssh, sshdPort), ufw: fakeUfw({ enabled: false }) })).filter(
        (id) => id === 'openPort',
      ),
    ).toEqual([]);
  });

  it('finds unattended upgrades off, and security updates waiting, fixed by the unattendedUpgrades module', async () => {
    expect(await found({ lines: withLines(['uu', 'deinstall ok config-files'], ['updates', '7']) })).toEqual([
      { id: 'noUnattendedUpgrades', severity: 'medium', subject: null, fix: 'unattendedUpgrades' },
      { id: 'securityUpdates', severity: 'medium', subject: '7', fix: 'unattendedUpgrades' },
    ]);
    // With unattended upgrades on, they install themselves: nothing to provision.
    expect(await found({ lines: withLines(['updates', '2']) })).toEqual([
      { id: 'securityUpdates', severity: 'medium', subject: '2', fix: null },
    ]);
  });

  it('finds each user sudo asks nothing, by name only, with nothing to provision', async () => {
    expect(await found({ lines: withLines(['sudo', 'ubuntu', 'yes'], ['sudo', 'root', 'yes']) })).toEqual([
      { id: 'sudoNoPassword', severity: 'medium', subject: 'ubuntu', fix: null },
    ]);
  });

  // Security review of #402, item 5: the Server's own login needs passwordless sudo for every change.
  it('never finds the login {applet.deploy} uses, whose passwordless sudo provisioning needs', async () => {
    expect(await found({ lines: withLines(['sudo', 'deploy', 'yes']) })).toEqual([]);
  });

  it('finds a reboot waiting, fail2ban off and rules another firewall keeps', async () => {
    expect(
      await found({ lines: withLines(['reboot', 'yes'], ['fail2ban', 'inactive'], ['foreign', '12']) }),
    ).toEqual([
      { id: 'foreignFirewall', severity: 'medium', subject: '12', fix: null },
      { id: 'rebootRequired', severity: 'low', subject: null, fix: null },
      { id: 'noFail2ban', severity: 'low', subject: null, fix: 'fail2ban' },
    ]);
  });

  it('orders findings by severity, and keeps at most the contract’s number', async () => {
    const ports = Array.from({ length: 150 }, (_, n) => [
      'port',
      `tcp LISTEN 0 1 0.0.0.0:${10_000 + n} 0.0.0.0:*`,
    ]);
    const audit = await setup({
      lines: withLines(['fail2ban', 'inactive'], ['sshd', 'passwordauthentication', 'yes'], ...ports),
      ufw: fakeUfw({ enabled: false }),
    }).run();
    expect(audit.findings).toHaveLength(AUDIT_FINDINGS_MAX);
    expect(ids(audit.findings).slice(0, 3)).toEqual(['passwordLogin', 'firewallOff', 'openPort']);
    expect(ServerAuditSchema.safeParse(audit).success).toBe(true);
  });
});

// Security review of #402, item 1: with sudo, a `sshd -T` that still fails leaves out the two most serious checks.
describe('the audit with sudo that can’t read sshd', () => {
  it('is partial and names sshd, rather than finding nothing', async () => {
    const audit = await setup({
      lines: CLEAN.filter(([key]) => key !== 'sshd.read' && key !== 'sshd'),
    }).run();
    expect(audit).toMatchObject({ partial: true, needsSudo: ['sshd'], findings: [] });
  });
});

// Security review of #402, item 2: the firewall reader has no deadline of its own.
describe('a firewall read that never answers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives up with TIMEOUT, as the probe and the audit script do', async () => {
    vi.useFakeTimers();
    const fake: FakeAudit = { ufw: fakeUfw(), lines: CLEAN, sudo: true };
    const base = session(fake);
    const hanging: SshSession = {
      ...base,
      exec(command, options) {
        if (!unwrap(command).startsWith(FIREWALL_READ_HEADER)) return base.exec(command, options);
        return new Promise((_resolve, reject) =>
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      },
    };
    const store = createMemoryStore();
    const server = store.servers.insert(draft);
    const audits = createServerAudits({ store, open: () => Promise.resolve(hanging) });
    const settled = expect(audits.run(server.id, windowA)).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(30_001);
    await settled;
    expect(store.serverAudits.get(server.id)).toBeNull();
  });
});

describe('the audit without passwordless sudo', () => {
  it('is partial, names what needed root, and runs nothing as root', async () => {
    const { fake, run } = setup({
      sudo: false,
      lines: [
        ['uu', 'install ok installed'],
        ['periodic', 'APT::Periodic::Update-Package-Lists', '"1";'],
        ['periodic', 'APT::Periodic::Unattended-Upgrade', '"1";'],
        ['sudo', 'ubuntu', ''],
        ['fail2ban', 'active'],
        ['updates', '0'],
        ['port', 'tcp LISTEN 0 151 0.0.0.0:3306 0.0.0.0:*'],
      ],
    });
    const audit = await run();
    expect(audit).toMatchObject({
      partial: true,
      needsSudo: ['sshd', 'firewall', 'sudoUsers', 'ports'],
      findings: [],
      sudoUsers: [{ name: 'ubuntu', unprompted: null }],
      ports: [{ protocol: 'tcp', address: '0.0.0.0', port: 3306, process: null, public: true }],
    });
    // The audit script reads nothing as root, and ufw's root-only files aren't read.
    const script = fake.ufw.scripts.find((text) => text.startsWith(AUDIT_HEADER)) ?? '';
    expect(script).toContain('r() { return 1; }');
    expect(fake.ufw.scripts.some((text) => text.startsWith(FIREWALL_READ_HEADER))).toBe(false);
  });
});

describe('deploy.audit.run and deploy.audit.last', () => {
  it('runs only the probe, the audit and the firewall reader: it changes nothing', async () => {
    const { fake, run } = setup();
    await run();
    expect(fake.ufw.scripts.map((script) => script.split('\n')[0])).toEqual([
      PROBE_HEADER,
      AUDIT_HEADER,
      FIREWALL_READ_HEADER,
    ]);
  });

  it('keeps the last audit per Server, with its time, and only that', async () => {
    const { audits, serverId, store, run } = setup();
    expect(audits.last(serverId)).toBeNull();
    const audit = await run();
    expect(audit.serverId).toBe(serverId);
    expect(audit.auditedAt).toBe('2026-10-28T10:00:00.000Z');
    expect(audits.last(serverId)).toEqual(audit);
    expect(store.serverAudits.get(serverId)).toEqual(audit);
  });

  it('answers NOT_FOUND for a Server that isn’t saved', async () => {
    const { audits } = setup();
    await expect(audits.run('no-such-server', windowA)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(() => audits.last('no-such-server')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});
