import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ServerChangeRequest, ServerOperation, ServerProbe } from '@suite/contracts';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { AreaPlan } from '#core/applets/deploy/changes/area';
import {
  COMMAND_SECONDS,
  emptyFirewallRead,
  firewall,
  GUARD_SECONDS,
} from '#core/applets/deploy/changes/areas/firewall';
import { parseSshConnection } from '#core/servers/addresses';
import { buildJobScript, type JobGuard } from '#core/applets/deploy/changes/script';
import { confirmScript } from '#core/applets/deploy/jobs/guard';
import { jobFiles, jobRunDir, parseJobOutcome, type JobOutcome } from '#core/applets/deploy/jobs/protocol';
import { createMemoryStore } from '#core/store/memory';
import {
  fakeUfw,
  rule,
  rulesFile,
  sha,
  SSH4,
  SSH6,
  tuple,
  ufwSession,
  type FakeUfw,
} from './firewall-fixtures';

// The firewall area (deploy Phase 2 plan §3.5, §4.2; DEPLOY-28): ufw's rules read from its own files, a desired list
// diffed into `ufw` argv (deletes from the highest number down, then adds in order), the guard before any change set
// exists, and the job script that arms the timed revert before its first ufw argv. The job runs here with this
// machine's bash: a fake `sudo` runs its argv as this user with /etc/ moved into the test's folder, a fake `ufw` logs
// each call and appends it to user.rules (so a revert is visible), and a fake `setsid -f` starts the revert in a
// session of its own. The test plays the core's fresh connection with jobs/guard.ts's confirm script.

const exe = brand.executableName;
const store = createMemoryStore();
const server = store.servers.insert({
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
});

const probe = (installed = true): ServerProbe => ({
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04 LTS' },
  supported: true,
  uptimeSeconds: 1,
  load: [0, 0, 0],
  memory: { totalKb: 1, availableKb: 1 },
  disk: { totalKb: 1, freeKb: 1 },
  privilege: 'sudo',
  home: '/home/deploy',
  php: [],
  services: [],
  tools: { nginx: null, supervisor: null, certbot: null, ufw: installed ? '0.36.2' : null },
  probedAt: '2026-10-24T09:00:00.000Z',
});

type FirewallRequest = Extract<ServerChangeRequest, { area: 'firewall' }>;

/** inspect over a session to the fake, then plan, as the engine does. */
async function planFor(request: FirewallRequest, fake: FakeUfw = fakeUfw()): Promise<AreaPlan> {
  const context = { server, probe: probe(fake.installed), privilege: 'sudo' } as const;
  const inspected = await firewall.inspect?.({
    ...context,
    request,
    environment: null,
    session: ufwSession(fake),
  });
  return firewall.plan({ ...context, request, environment: null, appUser: null, live: new Map(), inspected });
}

const argvOf = (plan: AreaPlan) => plan.operations.map((op) => (op.kind === 'command' ? op.argv : op.kind));
const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('ufw’s rules as the Server page shows them', () => {
  it('reads both files, an IPv4 and an IPv6 half as one rule', async () => {
    const fake = fakeUfw({
      v4: rulesFile(
        SSH4,
        tuple('limit tcp 2222 0.0.0.0/0 any 192.168.4.0/24 in'),
        tuple('deny udp 8000:8100 0.0.0.0/0 any 0.0.0.0/0 in', 'games (old)'),
      ),
      v6: rulesFile(
        SSH6,
        tuple('allow tcp 443 ::/0 any 2001:db8::/32 in'),
        tuple('deny udp 8000:8100 ::/0 any ::/0 in', 'games (old)'),
      ),
      input: '"REJECT"',
    });
    const state = await firewall.state?.({ session: ufwSession(fake), root: 'sudo', probe: probe() });
    expect(state?.firewall).toEqual({
      active: true,
      defaultIncoming: 'reject',
      rules: [
        rule(),
        rule({ action: 'limit', port: 2222, from: '192.168.4.0/24', comment: '' }),
        rule({ port: 443, from: '2001:db8::/32', comment: '' }),
        rule({ action: 'deny', proto: 'udp', port: 8000, toPort: 8100, comment: 'games _old_' }),
      ],
    });
    // Read as root, with nothing changed.
    expect(fake.scripts.at(-1)).toContain('r() { sudo -n -- "$@"; }');
    expect(fake.scripts.at(-1)).not.toMatch(/ufw (allow|deny|delete|enable|disable|reload)/);
  });

  it('keeps a half whose twin is gone as that family only', async () => {
    const state = await firewall.state?.({
      session: ufwSession(fakeUfw({ v6: rulesFile(tuple('allow tcp 80 ::/0 any ::/0 in')) })),
      root: 'root',
      probe: probe(),
    });
    expect(state?.firewall?.rules).toEqual([
      rule({ from: '0.0.0.0/0' }),
      rule({ port: 80, from: '::/0', comment: '' }),
    ]);
    const off = await firewall.state?.({
      session: ufwSession(fakeUfw({ ipv6: 'no', v6: rulesFile() })),
      root: 'root',
      probe: probe(),
    });
    expect(off?.firewall?.rules).toEqual([rule()]);
  });

  it('shows no firewall without root, without ufw, or with a rule it can’t hold', async () => {
    expect(await firewall.state?.({ session: ufwSession(fakeUfw()), root: null, probe: probe() })).toEqual({
      firewall: null,
    });
    expect(
      await firewall.state?.({ session: ufwSession(fakeUfw()), root: 'sudo', probe: probe(false) }),
    ).toEqual({ firewall: null });
    for (const fields of [
      'allow any any 0.0.0.0/0 any 10.0.0.0/8 in', // every port
      'allow tcp 80,443 0.0.0.0/0 any 0.0.0.0/0 in', // several ports
      'allow tcp 80,443 0.0.0.0/0 any 0.0.0.0/0 Nginx%20Full - in',
      // An app profile, even with one port: ufw numbers a profile once however many tuples it has (review of #294).
      'allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 OpenSSH - in',
      'reject tcp 25 0.0.0.0/0 any 0.0.0.0/0 in',
      'allow_log tcp 25 0.0.0.0/0 any 0.0.0.0/0 in',
      'allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in_eth0',
      'allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 out',
      'allow tcp 22 10.0.0.5 any 0.0.0.0/0 in', // to one address
      'allow tcp 22 0.0.0.0/0 1024 0.0.0.0/0 in', // from one port
      'route:allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in',
    ]) {
      const fake = fakeUfw({ v4: rulesFile(SSH4, tuple(fields)) });
      const state = await firewall.state?.({ session: ufwSession(fake), root: 'sudo', probe: probe() });
      expect(state, fields).toEqual({ firewall: null });
      const refused = await rejection(planFor({ area: 'firewall', action: 'apply', rules: [rule()] }, fake));
      expect(refused, fields).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } });
    }
  });

  it('shows no firewall with an app profile of two protocols, which ufw numbers once (review of #294, B2)', async () => {
    const fake = fakeUfw({
      v4: rulesFile(
        SSH4,
        tuple('allow tcp 22000 0.0.0.0/0 any 0.0.0.0/0 Syncthing - in'),
        tuple('allow udp 21027 0.0.0.0/0 any 0.0.0.0/0 Syncthing - in'),
        tuple('allow tcp 8080 0.0.0.0/0 any 0.0.0.0/0 in'),
      ),
    });
    expect(await firewall.state?.({ session: ufwSession(fake), root: 'sudo', probe: probe() })).toEqual({
      firewall: null,
    });
    expect(
      await rejection(planFor({ area: 'firewall', action: 'apply', rules: [rule()] }, fake)),
    ).toMatchObject({ data: { reason: 'notManaged' } });
  });

  it('reads no IPv6 rules while ufw’s IPv6 is off: ufw doesn’t read user6.rules then', async () => {
    const fake = fakeUfw({
      ipv6: 'no',
      v4: rulesFile(SSH4, tuple('allow tcp 80 0.0.0.0/0 any 0.0.0.0/0 in', 'http')),
      v6: rulesFile(SSH6, tuple('allow tcp 80 ::/0 any ::/0 in', 'http')),
    });
    expect(
      (await firewall.state?.({ session: ufwSession(fake), root: 'sudo', probe: probe() }))?.firewall?.rules,
    ).toEqual([rule(), rule({ port: 80, comment: 'http' })]);
    const plan = await planFor(
      { area: 'firewall', action: 'apply', rules: [rule(), rule({ port: 443, comment: 'https' })] },
      fake,
    );
    expect(argvOf(plan)).toEqual([
      ['ufw', '--force', 'delete', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '80'],
      ['ufw', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '443', 'comment', 'https'],
    ]);
  });

  it('shows no firewall when IPv4 and IPv6 list the same rules in different orders', async () => {
    const http4 = tuple('allow tcp 80 0.0.0.0/0 any 0.0.0.0/0 in');
    const http6 = tuple('allow tcp 80 ::/0 any ::/0 in');
    const fake = fakeUfw({ v4: rulesFile(SSH4, http4), v6: rulesFile(http6, SSH6) });
    expect(await firewall.state?.({ session: ufwSession(fake), root: 'sudo', probe: probe() })).toEqual({
      firewall: null,
    });
  });
});

describe('a firewall change set', () => {
  const http = rule({ port: 80, comment: 'http' });
  const https = rule({ port: 443, comment: 'https' });
  const mysql = rule({ port: 3306, from: '10.0.0.0/8', comment: '' });

  it('keeps what both lists share, deletes the rest by what they are, then adds in order', async () => {
    const fake = fakeUfw({
      v4: rulesFile(
        SSH4,
        tuple('allow tcp 80 0.0.0.0/0 any 0.0.0.0/0 in', 'http'),
        tuple('allow tcp 443 0.0.0.0/0 any 0.0.0.0/0 in', 'https'),
      ),
      v6: rulesFile(
        SSH6,
        tuple('allow tcp 80 ::/0 any ::/0 in', 'http'),
        tuple('allow tcp 443 ::/0 any ::/0 in', 'https'),
      ),
    });
    const plan = await planFor({ area: 'firewall', action: 'apply', rules: [rule(), https, mysql] }, fake);
    // Each delete names the rule it removes (review of #294), so the change set shows it, and no number can be off.
    expect(argvOf(plan)).toEqual([
      ['ufw', '--force', 'delete', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '443'],
      ['ufw', '--force', 'delete', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '80'],
      ['ufw', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '443', 'comment', 'https'],
      ['ufw', 'allow', 'proto', 'tcp', 'from', '10.0.0.0/8', 'to', 'any', 'port', '3306'],
    ]);
    expect(plan.operations.every((op) => op.kind === 'command' && op.why === 'firewall')).toBe(true);
    expect(plan.riskClass).toBe('provision');
    expect(plan.warnings ?? []).toEqual([]);
    expect(plan.guard?.job).toEqual({
      hashes: { v4: sha(fake.v4), v6: sha(fake.v6) },
      seconds: GUARD_SECONDS + COMMAND_SECONDS * 4,
    });
  });

  it('writes ranges, `limit`, udp and every protocol as ufw takes them', async () => {
    const plan = await planFor({
      area: 'firewall',
      action: 'apply',
      rules: [
        rule(),
        rule({ action: 'limit', port: 2222, comment: '' }),
        rule({
          action: 'deny',
          proto: 'udp',
          port: 8000,
          toPort: 8100,
          from: '2001:db8::/32',
          comment: 'games',
        }),
        rule({ proto: 'any', port: 53, comment: '' }),
      ],
    });
    expect(argvOf(plan)).toEqual([
      ['ufw', 'limit', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '2222'],
      [
        'ufw',
        'deny',
        'proto',
        'udp',
        'from',
        '2001:db8::/32',
        'to',
        'any',
        'port',
        '8000:8100',
        'comment',
        'games',
      ],
      ['ufw', 'allow', 'from', 'any', 'to', 'any', 'port', '53'],
    ]);
  });

  it('adds only the missing half of a rule kept in one family', async () => {
    const plan = await planFor(
      { area: 'firewall', action: 'apply', rules: [rule(), http] },
      fakeUfw({ v6: rulesFile() }),
    );
    expect(argvOf(plan)).toEqual([
      ['ufw', 'allow', 'proto', 'tcp', 'from', '::/0', 'to', 'any', 'port', '22', 'comment', 'ssh'],
      ['ufw', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '80', 'comment', 'http'],
    ]);
  });

  it('deletes one family’s half of a rule from anywhere when the other half stays', async () => {
    const fake = fakeUfw({
      v4: rulesFile(SSH4, tuple('allow tcp 80 0.0.0.0/0 any 0.0.0.0/0 in', 'http')),
      v6: rulesFile(SSH6, tuple('allow tcp 80 ::/0 any ::/0 in', 'http')),
    });
    const plan = await planFor(
      {
        area: 'firewall',
        action: 'apply',
        rules: [rule(), rule({ port: 80, from: '::/0', comment: 'http' })],
      },
      fake,
    );
    expect(argvOf(plan)).toEqual([
      ['ufw', '--force', 'delete', 'allow', 'proto', 'tcp', 'from', '0.0.0.0/0', 'to', 'any', 'port', '80'],
    ]);
  });

  it('compares sources as networks, so a rule written another way is kept', async () => {
    const fake = fakeUfw({
      v4: rulesFile(SSH4, tuple('allow tcp 3306 0.0.0.0/0 any 10.0.0.0/8 in')),
    });
    const plan = await planFor(
      { area: 'firewall', action: 'apply', rules: [rule(), { ...mysql, from: '10.0.0.1/8' }] },
      fake,
    );
    expect(plan.operations).toEqual([]);
    expect(plan.guard).toBeUndefined();
  });

  it('enables ufw after checking its live rules, and disables it with nothing to check', async () => {
    const off = fakeUfw({ enabled: false });
    expect(argvOf(await planFor({ area: 'firewall', action: 'enable' }, off))).toEqual([
      ['ufw', '--force', 'enable'],
    ]);
    expect(argvOf(await planFor({ area: 'firewall', action: 'enable' }))).toEqual([]);
    const noSsh = fakeUfw({
      enabled: false,
      v4: rulesFile(tuple('allow tcp 80 0.0.0.0/0 any 0.0.0.0/0 in')),
      v6: rulesFile(),
    });
    expect(await rejection(planFor({ area: 'firewall', action: 'enable' }, noSsh))).toMatchObject({
      data: { reason: 'firewallLockout', address: '192.168.4.7', port: 22 },
    });
    const disable = await planFor(
      { area: 'firewall', action: 'disable' },
      fakeUfw({ v4: rulesFile(), v6: rulesFile() }),
    );
    expect(argvOf(disable)).toEqual([['ufw', 'disable']]);
    expect(disable.guard?.job.seconds).toBe(GUARD_SECONDS + COMMAND_SECONDS);
  });

  it('refuses a rule set that would drop this machine’s session, before any change set exists', async () => {
    const fake = fakeUfw();
    const refused = await rejection(
      planFor({ area: 'firewall', action: 'apply', rules: [rule({ from: '10.0.0.0/8' })] }, fake),
    );
    expect(refused).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'firewallLockout', address: '192.168.4.7', port: 22 },
    });
    expect(fake.scripts).toHaveLength(1);
  });

  it('warns when SSH is allowed only from some sources, and when ufw is off', async () => {
    const plan = await planFor(
      { area: 'firewall', action: 'apply', rules: [rule({ from: '192.168.4.0/24' })] },
      fakeUfw({ enabled: false }),
    );
    expect(plan.warnings).toEqual(['sshRestricted', 'firewallInactive']);
  });

  // Deploy Phase 3 plan §1.2 item 11: on a fresh server, the rules and ufw's switch are one guarded change set.
  it('turns ufw on after the rules when asked, under the same guard', async () => {
    const http = rule({ port: 80, comment: 'http' });
    const off = () => fakeUfw({ enabled: false, v4: rulesFile(), v6: rulesFile() });
    const plan = await planFor(
      { area: 'firewall', action: 'apply', rules: [rule(), http], enable: true },
      off(),
    );
    expect(argvOf(plan).at(-1)).toEqual(['ufw', '--force', 'enable']);
    expect(
      argvOf(plan)
        .slice(0, -1)
        .every((argv) => Array.isArray(argv) && argv.includes('allow')),
    ).toBe(true);
    expect(plan.warnings).toEqual([]);
    expect(plan.guard?.job.seconds).toBe(GUARD_SECONDS + COMMAND_SECONDS * plan.operations.length);
    // The guard checks the rules ufw turns on with: without SSH, refused before any change set exists.
    expect(
      await rejection(planFor({ area: 'firewall', action: 'apply', rules: [http], enable: true }, off())),
    ).toMatchObject({ data: { reason: 'firewallLockout', port: 22 } });
    // Already on: the switch is harmless, and still last.
    const on = await planFor({ area: 'firewall', action: 'apply', rules: [rule(), http], enable: true });
    expect(argvOf(on).at(-1)).toEqual(['ufw', '--force', 'enable']);
    expect(
      argvOf(await planFor({ area: 'firewall', action: 'apply', rules: [rule(), http] }, off())),
    ).not.toContainEqual(['ufw', '--force', 'enable']);
  });

  it('plans from an empty, inactive ufw exactly as from a fresh install of it', async () => {
    const request: FirewallRequest = {
      area: 'firewall',
      action: 'apply',
      rules: [rule(), rule({ port: 80, comment: 'http' }), rule({ port: 443, comment: 'https' })],
      enable: true,
    };
    const fresh = await planFor(request, fakeUfw({ enabled: false, v4: rulesFile(), v6: rulesFile() }));
    const client = parseSshConnection(fakeUfw().ssh)!;
    const context = { server, probe: probe(false), privilege: 'sudo' } as const;
    const empty = firewall.plan({
      ...context,
      request,
      environment: null,
      appUser: null,
      live: new Map(),
      inspected: emptyFirewallRead(client),
    });
    expect(empty.operations).toEqual(fresh.operations);
    expect(empty.warnings).toEqual(fresh.warnings);
  });

  it('refuses values ufw can’t take, naming the field', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ comment: '-x' }, 'firewall.rules.1.comment'],
      [{ comment: 'a#b' }, 'firewall.rules.1.comment'],
      [{ comment: ' lead' }, 'firewall.rules.1.comment'],
      [{ port: 0 }, 'firewall.rules.1.port'],
      [{ port: 1.5 }, 'firewall.rules.1.port'],
      [{ toPort: 10 }, 'firewall.rules.1.toPort'],
      [{ proto: 'any', toPort: 100 }, 'firewall.rules.1.toPort'],
      [{ from: 'example.com' }, 'firewall.rules.1.from'],
      [{ action: 'reject' }, 'firewall.rules.1.action'],
      [{ proto: 'icmp' }, 'firewall.rules.1.proto'],
    ];
    for (const [patch, field] of cases) {
      const bad = { ...rule({ port: 80 }), ...patch } as never;
      const refused = await rejection(planFor({ area: 'firewall', action: 'apply', rules: [rule(), bad] }));
      expect(refused, field).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field } });
    }
  });

  it('refuses a rule whose tuple repeats another’s with another action: ufw would overwrite it (review of #294, B1)', async () => {
    for (const rules of [
      [rule(), rule({ action: 'deny' })],
      [rule({ action: 'limit' }), rule({ action: 'deny', comment: '' })],
      [rule(), rule({ action: 'deny', from: '0.0.0.0/0' })],
      [rule({ from: '::/0' }), rule({ action: 'deny' })],
    ])
      expect(
        await rejection(planFor({ area: 'firewall', action: 'apply', rules })),
        JSON.stringify(rules),
      ).toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.stringContaining('repeats rule 1') as unknown,
      });
  });

  it('refuses a rule that repeats another, and IPv6 rules while ufw’s IPv6 is off', async () => {
    expect(
      await rejection(
        planFor({ area: 'firewall', action: 'apply', rules: [rule(), rule({ comment: 'again' })] }),
      ),
    ).toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('Rule 2 repeats rule 1') as unknown,
    });
    expect(
      await rejection(
        planFor(
          { area: 'firewall', action: 'apply', rules: [rule(), rule({ from: '2001:db8::/32' })] },
          fakeUfw({ ipv6: 'no', v6: rulesFile() }),
        ),
      ),
    ).toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('IPv6') as unknown });
  });

  it('refuses without ufw, and when the Server doesn’t say where this machine connects from', async () => {
    expect(
      await rejection(planFor({ area: 'firewall', action: 'enable' }, fakeUfw({ installed: false }))),
    ).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'toolMissing' } });
    expect(
      await rejection(planFor({ area: 'firewall', action: 'enable' }, fakeUfw({ ssh: '' }))),
    ).toMatchObject({
      code: 'TOOL_FAILED',
    });
  });

  it('runs the guard again over the session it is given, against the address that session reports', async () => {
    const plan = await planFor({
      area: 'firewall',
      action: 'apply',
      rules: [rule({ from: '192.168.4.0/24' })],
    });
    const moved = fakeUfw({ ssh: '203.0.113.9 40000 10.0.0.5 22' });
    expect(await rejection(plan.guard?.recheck(ufwSession(moved)) ?? Promise.resolve())).toMatchObject({
      data: { reason: 'firewallLockout', address: '203.0.113.9' },
    });
    await expect(plan.guard?.recheck(ufwSession(fakeUfw()))).resolves.toBeUndefined();
  });

  it('refuses at apply when ufw’s rules or its IPv6 switch changed since the change set was made', async () => {
    const plan = await planFor({ area: 'firewall', action: 'apply', rules: [rule(), rule({ port: 80 })] });
    for (const changed of [
      fakeUfw({ v4: rulesFile(SSH4, tuple('allow tcp 443 0.0.0.0/0 any 0.0.0.0/0 in')) }),
      fakeUfw({ v6: rulesFile() }),
      fakeUfw({ ipv6: 'no' }),
    ])
      expect(await rejection(plan.guard?.recheck(ufwSession(changed)) ?? Promise.resolve())).toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'changedSincePlan' },
      });
  });
});

// ── The job script ────────────────────────────────────────────────────────────────────────────────────────────

const MARKER = 'fedcba9876543210fedcba9876543210';
const root = mkdtempSync(path.join(tmpdir(), 'deploy-firewall-'));
const fakeRevertSleepers: number[] = [];
afterAll(() => {
  for (const pid of fakeRevertSleepers)
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  rmSync(root, { recursive: true, force: true });
});
const fs = path.join(root, 'fs');
const bin = path.join(root, 'bin');
const lockDir = path.join(root, 'lock', `${exe}-server`);
const unix = process.platform !== 'win32';
const at = (file: string) => path.join(fs, file);
const ENV = (runDir: string) => ({
  PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: root,
  FAKE_ROOT: fs,
  RUN_DIR: runDir,
});

const RULES_V4 = rulesFile(SSH4);
const RULES_V6 = rulesFile(SSH6);

function script(name: string, text: string): void {
  writeFileSync(path.join(bin, name), `#!/bin/bash\n${text}`);
  chmodSync(path.join(bin, name), 0o755);
}

beforeEach(() => {
  rmSync(fs, { recursive: true, force: true });
  rmSync(path.join(root, 'lock'), { recursive: true, force: true });
  mkdirSync(at('etc/ufw'), { recursive: true });
  mkdirSync(path.dirname(lockDir), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(at('etc/ufw/user.rules'), RULES_V4);
  writeFileSync(at('etc/ufw/user6.rules'), RULES_V6);
  writeFileSync(at('etc/ufw/ufw.conf'), 'ENABLED=yes\nLOGLEVEL=low\n');
  // sudo -n -- <argv>: logged, then run as this user with /etc/ moved under the fake root.
  script(
    'sudo',
    `[ "$1" = -n ] && shift; [ "$1" = -- ] && shift
printf '%s\\n' "$*" >> "$FAKE_ROOT/sudo.log"
args=(); for a in "$@"; do case "$a" in /etc/*) a="$FAKE_ROOT$a" ;; esac; args+=("$a"); done
exec "\${args[@]}"`,
  );
  // setsid -f: the command in a session of its own, in the background (macOS has no setsid).
  script(
    'setsid',
    `[ "$1" = -f ] && shift
perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die "exec: $!"' -- "$@" &`,
  );
  // ufw: logs each call and whether the revert was armed then; a rule change is appended to user.rules; enable and
  // disable set ufw.conf; exits with the next code its exit file lists.
  script(
    'ufw',
    `printf 'ufw %s\\n' "$*" >> "$FAKE_ROOT/calls.log"
if [ -s "$RUN_DIR/revert.pid" ]; then echo armed; else echo unarmed; fi >> "$FAKE_ROOT/armed.log"
n=$(( $(cat "$FAKE_ROOT/count.ufw" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE_ROOT/count.ufw"
code=$(sed -n "\${n}p" "$FAKE_ROOT/exit.ufw" 2>/dev/null)
case "$*" in
  *enable*) echo ENABLED=yes > "$FAKE_ROOT/etc/ufw/ufw.conf" ;;
  disable) echo ENABLED=no > "$FAKE_ROOT/etc/ufw/ufw.conf" ;;
  reload) ;;
  *) printf '# %s\\n' "$*" >> "$FAKE_ROOT/etc/ufw/user.rules" ;;
esac
exit "\${code:-0}"`,
  );
});

const command = (...argv: string[]): ServerOperation => ({
  kind: 'command',
  argv,
  sudo: true,
  why: 'firewall',
});
const DELETE_AND_ADD: ServerOperation[] = [
  command('ufw', '--force', 'delete', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '80'),
  command('ufw', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '443'),
];
const GUARD: JobGuard = { hashes: { v4: sha(RULES_V4), v6: sha(RULES_V6) }, seconds: 2 };

interface Ran {
  steps: string[];
  outcome: JobOutcome | null;
  guard: { deadline: number; seconds: number; pid: number } | null;
  planned: string[];
  runDir: string;
  code: number | null;
}

let count = 0;

function build(operations: ServerOperation[], guard: JobGuard | undefined, runDir: string, jobId: string) {
  return buildJobScript({
    jobId,
    marker: MARKER,
    files: jobFiles(runDir),
    lockDir,
    by: 'Ada',
    privilege: 'sudo',
    operations,
    ...(guard === undefined ? {} : { guard }),
  });
}

function run(
  operations: ServerOperation[],
  options: {
    guard?: JobGuard;
    edit?: (text: string) => string;
    onEvent?: (event: Record<string, unknown>, ran: Ran, pid: number) => void;
  } = {},
): Promise<Ran> {
  count += 1;
  const jobId = `job_${count}`;
  const runDir = jobRunDir(path.join(root, 'home'), jobId);
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const files = jobFiles(runDir);
  const { text, steps: planned } = build(operations, options.guard ?? GUARD, runDir, jobId);
  writeFileSync(files.script, options.edit ? options.edit(text) : text);
  const ran: Ran = { steps: [], outcome: null, guard: null, planned, runDir, code: null };
  return new Promise((resolve) => {
    const child = spawn('bash', [files.script], {
      cwd: runDir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: ENV(runDir),
    });
    let buffered = '';
    const prefix = `\u001e${MARKER}\u001f`;
    const take = (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      let end: number;
      while ((end = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        if (!line.startsWith(prefix)) continue;
        const event = JSON.parse(line.slice(prefix.length)) as Record<string, unknown>;
        if (event['type'] === 'job') ran.outcome = parseJobOutcome(event['outcome']);
        else if (event['type'] === 'guard') {
          ran.guard = event as unknown as Ran['guard'];
          fakeRevertSleepers.push(Number(event['pid']));
        } else ran.steps.push(`${String(event['id'])}:${String(event['state'])}`);
        options.onEvent?.(event, ran, child.pid ?? 0);
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('close', (code) => {
      ran.code = code;
      resolve(ran);
    });
  });
}

/** The core's fresh connection: jobs/guard.ts's confirm script, run with this machine's bash and the fake sudo. */
function confirm(ran: Ran): string {
  const marker = '0123456789abcdef0123456789abcdef';
  const result = spawnSync('bash', ['-c', confirmScript(marker, ran.runDir, ran.guard?.pid ?? 0)], {
    env: ENV(ran.runDir),
    encoding: 'utf8',
  });
  return result.stdout.split(`\u001e${marker}\u001f`)[1]?.trim() ?? '';
}

const read = (file: string) => (existsSync(at(file)) ? readFileSync(at(file), 'utf8') : null);
const log = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8').trim().split('\n') : []);
const alive = (pid: number | undefined) => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (check: () => boolean, ms = 5000) => {
  for (let waited = 0; waited < ms && !check(); waited += 50) await new Promise((r) => setTimeout(r, 50));
};

describe('the firewall job’s script', () => {
  const text = () => build(DELETE_AND_ADD, GUARD, jobRunDir('/home/deploy', 'job_text'), 'job_text');

  it('locks, checks ufw’s files, arms the revert before its first ufw argv, waits for the guard, unlocks', () => {
    const built = text();
    expect(built.steps).toEqual(['lock', 'verify', 'commands', 'guard', 'unlock']);
    const body = built.text.slice(built.text.lastIndexOf('JOB_WATCHDOG=$!'));
    const lines = body.split('\n');
    const arm = lines.indexOf('job_fw_arm');
    const first = lines.findIndex((line) => line.startsWith('job_fw_command '));
    expect(arm).toBeGreaterThan(0);
    expect(first).toBeGreaterThan(arm);
    expect(lines.filter((line) => line.startsWith('job_command '))).toEqual([]);
    expect(lines.indexOf('job_fw_guard')).toBeGreaterThan(first);
    expect(built.text).toContain(`JOB_UFW_HASH=('${sha(RULES_V4)}' '${sha(RULES_V6)}')`);
    expect(built.text).toContain('JOB_GUARD_SECONDS=2');
  });

  it('never runs ufw without the timed revert, nor anything else with it', () => {
    const runDir = jobRunDir('/home/deploy', 'job_x');
    expect(() => build(DELETE_AND_ADD, undefined, runDir, 'job_x')).toThrow(/timed revert/);
    expect(() =>
      build(
        [{ kind: 'command', argv: ['systemctl', 'reload', 'nginx'], sudo: true, why: 'reload' }],
        GUARD,
        runDir,
        'job_x',
      ),
    ).toThrow(/ufw/);
    expect(() =>
      build(
        [{ kind: 'command', argv: ['ufw', 'disable'], sudo: true, why: 'other' }],
        GUARD,
        runDir,
        'job_x',
      ),
    ).toThrow(/ufw/);
    expect(() => build([command('systemctl', 'restart', 'ssh')], GUARD, runDir, 'job_x')).toThrow(/ufw/);
    expect(() =>
      build(
        [
          ...DELETE_AND_ADD,
          { kind: 'command', argv: ['systemctl', 'reload', 'nginx'], sudo: true, why: 'reload' },
        ],
        GUARD,
        runDir,
        'job_x',
      ),
    ).toThrow(/only ufw/);
    expect(() =>
      build(DELETE_AND_ADD, { ...GUARD, hashes: { v4: 'x', v6: 'y' } }, runDir, 'job_x'),
    ).toThrow();
    expect(() => build(DELETE_AND_ADD, { ...GUARD, seconds: 0 }, runDir, 'job_x')).toThrow();
  });
});

describe.runIf(unix)('the firewall job, run', () => {
  it('keeps the change once a fresh connection confirms it, and the revert is gone', async () => {
    let answered = '';
    const ran = await run(DELETE_AND_ADD, {
      guard: { ...GUARD, seconds: 30 },
      onEvent: (event, current) => {
        if (event['id'] === 'guard' && event['state'] === 'running') answered = confirm(current);
      },
    });
    expect(answered).toBe('confirmed');
    expect(ran.outcome).toEqual({
      result: 'ok',
      failedStep: null,
      exitCode: null,
      reverted: false,
      reason: null,
      revert: null,
    });
    expect(ran.steps).toEqual(ran.planned.flatMap((step) => [`${step}:running`, `${step}:ok`]));
    expect(ran.guard).toMatchObject({ seconds: 30 });
    expect(log('calls.log')).toEqual([
      'ufw --force delete allow proto tcp from any to any port 80',
      'ufw allow proto tcp from any to any port 443',
    ]);
    expect(log('armed.log')).toEqual(['armed', 'armed']);
    expect(read('etc/ufw/user.rules')).toContain('# --force delete allow proto tcp from any to any port 80');
    await waitFor(() => !alive(ran.guard?.pid));
    expect(alive(ran.guard?.pid)).toBe(false);
    expect(existsSync(lockDir)).toBe(false);
    // The backups the revert would have used are the files as planned.
    expect(readFileSync(path.join(ran.runDir, 'ufw', 'user.rules'), 'utf8')).toBe(RULES_V4);
  });

  it('takes a confirm that left only its claim as a confirm, and its revert leaves the rules (review of #294)', async () => {
    const ran = await run(DELETE_AND_ADD, {
      guard: { ...GUARD, seconds: 1 },
      onEvent: (event, current) => {
        // The core's claim is one exclusive create: an empty file is a whole confirm.
        if (event['id'] === 'guard' && event['state'] === 'running')
          writeFileSync(path.join(current.runDir, 'guard.settled'), '');
      },
    });
    expect(ran.outcome).toMatchObject({ result: 'ok', reverted: false, revert: null });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(log('calls.log')).toHaveLength(2);
    expect(read('etc/ufw/user.rules')).not.toBe(RULES_V4);
  });

  it('puts both files back and reloads when no fresh connection confirms it in time', async () => {
    const ran = await run(DELETE_AND_ADD, { guard: { ...GUARD, seconds: 1 } });
    expect(ran.outcome).toEqual({
      result: 'failed',
      failedStep: 'guard',
      exitCode: 75,
      reverted: true,
      reason: 'firewallReverted',
      revert: 'restored',
    });
    expect(read('etc/ufw/user.rules')).toBe(RULES_V4);
    expect(read('etc/ufw/user6.rules')).toBe(RULES_V6);
    expect(log('calls.log').slice(-2)).toEqual(['ufw --force enable', 'ufw reload']);
    expect(ran.steps.slice(-4)).toEqual(['revert:running', 'revert:ok', 'unlock:running', 'unlock:ok']);
    // A confirm that comes after the revert changes nothing, and says so.
    expect(confirm(ran)).toBe('reverted');
    expect(existsSync(lockDir)).toBe(false);
  });

  it('turns ufw off again when it was off before the change', async () => {
    writeFileSync(at('etc/ufw/ufw.conf'), 'ENABLED=no\n');
    const ran = await run([command('ufw', '--force', 'enable')], { guard: { ...GUARD, seconds: 1 } });
    expect(ran.outcome).toMatchObject({ reason: 'firewallReverted', revert: 'restored' });
    expect(log('calls.log')).toEqual(['ufw --force enable', 'ufw disable']);
    expect(read('etc/ufw/ufw.conf')).toBe('ENABLED=no\n');
  });

  it('turns ufw off again even when it couldn’t put the rule files back (review of #318)', async () => {
    writeFileSync(at('etc/ufw/ufw.conf'), 'ENABLED=no\n');
    const ran = await run([command('ufw', '--force', 'enable')], {
      guard: { ...GUARD, seconds: 1 },
      onEvent: (event, current) => {
        // The saved user.rules goes missing before the revert fires: it can't be put back.
        if (event['type'] === 'guard')
          rmSync(path.join(current.runDir, 'ufw', 'user.rules'), { force: true });
      },
    });
    expect(ran.outcome).toMatchObject({
      reason: 'firewallReverted',
      revert: 'restoreFailed',
      reverted: false,
    });
    // Off before, off again: whatever the files hold, the change keeps no one out.
    expect(log('calls.log')).toEqual(['ufw --force enable', 'ufw disable']);
    expect(read('etc/ufw/ufw.conf')).toBe('ENABLED=no\n');
  });

  it('never reloads half-restored rules when ufw was on', async () => {
    const ran = await run(DELETE_AND_ADD, {
      guard: { ...GUARD, seconds: 1 },
      onEvent: (event, current) => {
        if (event['type'] === 'guard')
          rmSync(path.join(current.runDir, 'ufw', 'user6.rules'), { force: true });
      },
    });
    expect(ran.outcome).toMatchObject({
      reason: 'firewallReverted',
      revert: 'restoreFailed',
      reverted: false,
    });
    expect(log('calls.log').filter((line) => line === 'ufw reload')).toEqual([]);
  });

  it('puts the rules back at once when a ufw command fails, and runs none after it', async () => {
    writeFileSync(at('exit.ufw'), '1\n');
    const ran = await run(DELETE_AND_ADD, { guard: { ...GUARD, seconds: 30 } });
    expect(ran.outcome).toEqual({
      result: 'failed',
      failedStep: 'commands',
      exitCode: 1,
      reverted: true,
      reason: null,
      revert: 'restored',
    });
    expect(log('calls.log')).toEqual([
      'ufw --force delete allow proto tcp from any to any port 80',
      'ufw --force enable',
      'ufw reload',
    ]);
    expect(read('etc/ufw/user.rules')).toBe(RULES_V4);
    // The armed revert, when it wakes, finds the rules settled and leaves them.
    expect(existsSync(path.join(ran.runDir, 'guard.settled', 'reverted'))).toBe(true);
  });

  it('puts the rules back when cancelled while it waits for the guard', async () => {
    const ran = await run(DELETE_AND_ADD, {
      guard: { ...GUARD, seconds: 30 },
      onEvent: (event, _ran, pid) => {
        if (event['id'] === 'guard' && event['state'] === 'running')
          setTimeout(() => process.kill(-pid, 'SIGTERM'), 200);
      },
    });
    expect(ran.outcome).toMatchObject({ result: 'cancelled', reverted: true, revert: 'restored' });
    expect(ran.steps).toContain('guard:cancelled');
    expect(read('etc/ufw/user.rules')).toBe(RULES_V4);
  });

  it('refuses with nothing changed and no revert armed when ufw’s rules changed since the plan', async () => {
    writeFileSync(
      at('etc/ufw/user.rules'),
      rulesFile(SSH4, tuple('allow tcp 80 0.0.0.0/0 any 0.0.0.0/0 in')),
    );
    const ran = await run(DELETE_AND_ADD);
    expect(ran.outcome).toMatchObject({
      result: 'failed',
      failedStep: 'verify',
      reason: 'changedSincePlan',
      revert: null,
    });
    expect(log('calls.log')).toEqual([]);
    expect(ran.guard).toBeNull();
    expect(existsSync(path.join(ran.runDir, 'revert.pid'))).toBe(false);
  });

  it('runs no ufw argv when the arm step is missing from the script', async () => {
    const ran = await run(DELETE_AND_ADD, { edit: (text) => text.replace('\njob_fw_arm\n', '\n') });
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'commands' });
    expect(log('calls.log')).toEqual([]);
  });
});
