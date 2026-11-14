import { describe, expect, it } from 'vitest';

import { schemaKeys } from '#contracts/__tests__/schema-keys';
import { SECRET_NAME_PATTERN } from '#contracts/connections';
import {
  DEPLOY_METHODS,
  DEPLOY_SERVER_REASONS,
  MANAGED_FILE_AREAS,
  MONITOR_ACCESS_SOURCES_MAX,
  ManagedPathSchema,
  parseSshPublicKey,
  PROVISION_KEY_MAX_BYTES,
  PROVISION_KEYS_MAX,
  PROVISION_KEYS_MAX_BYTES,
  PROVISION_MODULE_CHANGE_SETS_MAX,
  PROVISION_MODULES,
  ProvisionCheckSchema,
  ProvisionPlanSchema,
  ProvisionProfileSchema,
  ProvisionRunSchema,
  ProvisionRunSummarySchema,
  ProvisionTimelineDataSchema,
  secretKeyPaths,
  SERVER_AREAS,
  SERVER_FILE_MAX_BYTES,
  ServerChangeRequestSchema,
  sshPublicKeyIssue,
  sshPublicKeyParts,
  type ProvisionProfile,
  type ServerChangeSet,
} from '#contracts/index';

// Deploy Phase 3 plan §3.1–§3.4 and §5 (2.31.0): provisioning's profile, its steps as change requests, the managed
// paths it writes, and its check, plan and run.

const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

// ── SSH public keys, built as the wire format has them ─────────────────────────────────────────────────────────────

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const u32 = (n: number): Uint8Array =>
  new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const filled = (size: number, value: number): Uint8Array => new Uint8Array(size).fill(value);
const sshString = (value: string | Uint8Array): Uint8Array => {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return concat(u32(bytes.length), bytes);
};
const line = (type: string, blob: Uint8Array, comment?: string): string =>
  `${type} ${btoa(String.fromCharCode(...blob))}${comment === undefined ? '' : ` ${comment}`}`;

const ed25519 = (comment?: string, fill = 7, size = 32): string =>
  line('ssh-ed25519', concat(sshString('ssh-ed25519'), sshString(filled(size, fill))), comment);

function rsa(bits: number, comment = 'ops@laptop'): string {
  const modulus = filled(bits / 8, 0xab);
  modulus[0] = 0xc1; // top bit set, so the mpint needs a leading zero byte
  const blob = concat(
    sshString('ssh-rsa'),
    sshString(new Uint8Array([1, 0, 1])),
    sshString(concat(new Uint8Array([0]), modulus)),
  );
  return line('ssh-rsa', blob, comment);
}

const ecdsa = (curve: string, type = `ecdsa-sha2-${curve}`): string =>
  line(type, concat(sshString(type), sshString(curve), sshString(filled(65, 4))), 'ci');

const skEd25519 = (): string =>
  line(
    'sk-ssh-ed25519@openssh.com',
    concat(sshString('sk-ssh-ed25519@openssh.com'), sshString(filled(32, 9)), sshString('ssh:')),
    'yubikey',
  );

const KEY = ed25519('rob@laptop');

const profile: ProvisionProfile = {
  version: 1,
  php: ['8.3', '8.4'],
  cliDefault: '8.4',
  database: 'mysql',
  redis: true,
  node: { source: 'nodesource', major: 24 },
  deployUser: 'deploy',
  authorizedKeys: [KEY],
  rootLogin: 'keys',
  swapMiB: 2048,
  timezone: 'UTC',
  unattendedUpgrades: true,
  fail2ban: false,
};

describe('SSH public keys', () => {
  it('parses each allowed type, with or without a comment', () => {
    for (const key of [
      KEY,
      ed25519(),
      ed25519('Ana’s laptop'),
      ecdsa('nistp256'),
      ecdsa('nistp384'),
      ecdsa('nistp521'),
      skEd25519(),
      rsa(2048),
      rsa(4096),
    ]) {
      expect(parseSshPublicKey(key), key).not.toBeNull();
      expect(sshPublicKeyIssue(key), key).toBeNull();
    }
    expect(parseSshPublicKey(KEY)).toMatchObject({ type: 'ssh-ed25519', comment: 'rob@laptop' });
    expect(parseSshPublicKey(ed25519())?.comment).toBe('');
  });

  it('refuses a key line with options, which copying without them would widen, yet finds its key to fingerprint', () => {
    for (const key of [`from="10.0.0.0/8" ${KEY}`, `command="/bin/true",no-pty ${KEY}`, `restrict ${KEY}`]) {
      expect(parseSshPublicKey(key)).toBeNull();
      expect(sshPublicKeyIssue(key)).toBe('options');
      expect(sshPublicKeyParts(key)).toEqual({ ...sshPublicKeyParts(KEY), options: true });
    }
    expect(sshPublicKeyParts(KEY)).toMatchObject({
      type: 'ssh-ed25519',
      comment: 'rob@laptop',
      options: false,
    });
    expect(sshPublicKeyParts('restrict nothing-here')).toBeNull();
  });

  it('refuses weak, unknown and malformed keys', () => {
    expect(sshPublicKeyIssue(rsa(1024))).toBe('weak');
    expect(sshPublicKeyIssue(line('ssh-dss', sshString('ssh-dss')))).toBe('type');
    for (const key of [
      `${KEY}\nssh-ed25519 AAAA`, // a second line
      `${KEY}\r`,
      ed25519('a\u0000b'),
      ed25519(undefined, 7, 31), // a 31-byte ed25519 key
      line('ssh-ed25519', concat(sshString('ssh-rsa'), sshString(filled(32, 0)))), // another type's blob
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5', // truncated
      'ssh-ed25519 not*base64',
      ecdsa('nistp256', 'ecdsa-sha2-nistp384'), // the curve isn't the type's
      '',
      ' ',
      ed25519('x'.repeat(8 * 1024)), // past PROVISION_KEY_MAX_BYTES
    ]) {
      expect(parseSshPublicKey(key), JSON.stringify(key.slice(0, 80))).toBeNull();
      expect(sshPublicKeyIssue(key)).toBe('format');
    }
  });
});

describe('the provisioning profile', () => {
  it('accepts a full profile, and the ones that turn modules off', () => {
    expect(ProvisionProfileSchema.parse(profile)).toEqual(profile);
    for (const patch of [
      { swapMiB: 0 },
      { node: null },
      { node: { source: 'archive' } },
      { database: 'none', redis: false },
      { rootLogin: 'no' },
      { php: ['8.5'], cliDefault: '8.5' },
      { timezone: 'America/Argentina/Buenos_Aires' },
      { timezone: 'Etc/GMT+10' },
      // No key yet: the form starts so, and the core refuses `noAuthorizedKeys` when planning.
      { authorizedKeys: [] },
      { authorizedKeys: [KEY, rsa(3072), skEd25519()] },
    ])
      expect(ok(ProvisionProfileSchema, { ...profile, ...patch }), JSON.stringify(patch)).toBe(true);
  });

  it('refuses what a server-side file or command can’t hold', () => {
    for (const patch of [
      { version: 2 },
      { extra: true },
      { php: [] },
      { php: ['8.1', '8.2', '8.3', '8.4', '8.5'], cliDefault: '8.5' },
      { php: ['8.3', '8.3'], cliDefault: '8.3' },
      { php: ['8'], cliDefault: '8' },
      { php: ['8.3'], cliDefault: '8.4' },
      { database: 'sqlite' },
      { node: { source: 'nodesource', major: 23 } },
      { node: { source: 'nodesource', major: 18 } },
      { node: { source: 'nodesource', major: 42 } },
      { node: { source: 'nodesource' } },
      { node: { source: 'archive', major: 24 } },
      { deployUser: 'root' },
      { deployUser: 'www-data' },
      { deployUser: 'nobody' },
      { deployUser: 'mysql' },
      { deployUser: 'admin' },
      { deployUser: 'sudo' },
      { deployUser: 'wheel' },
      { deployUser: 'adm' },
      { deployUser: 'Deploy' },
      { deployUser: '1deploy' },
      { deployUser: 'd'.repeat(33) },
      { rootLogin: 'yes' },
      { swapMiB: 100 },
      { swapMiB: 70_000 },
      { swapMiB: 2048.5 },
      { timezone: 'UTC; reboot' },
      { timezone: '../../etc/passwd' },
      { timezone: `Europe/${'x'.repeat(64)}` },
      { authorizedKeys: [`restrict ${KEY}`] },
      { authorizedKeys: [rsa(1024)] },
      { authorizedKeys: [KEY, KEY] },
      { authorizedKeys: [KEY, ed25519('another comment')] }, // one key twice, whatever its comment
      { authorizedKeys: Array.from({ length: PROVISION_KEYS_MAX + 1 }, (_, n) => ed25519(`k${n}`, n)) },
      { unattendedUpgrades: 'yes' },
    ])
      expect(ok(ProvisionProfileSchema, { ...profile, ...patch }), JSON.stringify(patch)).toBe(false);
  });
});

// Review of #315: every rendered file stays within SERVER_FILE_MAX_BYTES, the profile file included.
describe('the size of the keys', () => {
  const sized = (bytes: number, n: number): string => {
    const key = ed25519('', n);
    return `${key}${'x'.repeat(bytes - new TextEncoder().encode(key).length)}`; // a comment of the rest
  };
  const total = (keys: readonly string[]) =>
    keys.reduce((sum, key) => sum + new TextEncoder().encode(key).length + 1, 0);

  it('takes keys up to 8 KiB each and 64 KiB together, and no more', () => {
    expect(PROVISION_KEY_MAX_BYTES).toBe(8 * 1024);
    expect(PROVISION_KEYS_MAX_BYTES).toBe(64 * 1024);
    expect(
      ok(ProvisionProfileSchema, { ...profile, authorizedKeys: [sized(PROVISION_KEY_MAX_BYTES, 1)] }),
    ).toBe(true);
    expect(
      ok(ProvisionProfileSchema, { ...profile, authorizedKeys: [sized(PROVISION_KEY_MAX_BYTES + 1, 1)] }),
    ).toBe(false);
    // Eight keys of 8 KiB less a byte each, with their newlines, are exactly 64 KiB; a ninth key is over.
    const eight = Array.from({ length: 8 }, (_, n) => sized(PROVISION_KEY_MAX_BYTES - 1, n + 1));
    expect(total(eight)).toBe(PROVISION_KEYS_MAX_BYTES);
    expect(ok(ProvisionProfileSchema, { ...profile, authorizedKeys: eight })).toBe(true);
    expect(ok(ProvisionProfileSchema, { ...profile, authorizedKeys: [...eight, ed25519('', 99)] })).toBe(
      false,
    );
  });

  it('renders the largest valid profile, as JSON under its header, within a managed file', () => {
    const keys = Array.from({ length: 8 }, (_, n) => sized(PROVISION_KEY_MAX_BYTES - 1, n + 1));
    const largest: ProvisionProfile = {
      ...profile,
      php: ['10.10', '10.11', '10.12', '10.13'],
      cliDefault: '10.13',
      deployUser: `d${'e'.repeat(31)}`,
      authorizedKeys: keys,
      timezone: `America/${'A'.repeat(27)}/${'B'.repeat(27)}`,
    };
    expect(ProvisionProfileSchema.parse(largest)).toEqual(largest);
    const header = `# exe-managed v1 sha256:${'0'.repeat(64)} · ${'x'.repeat(400)}`;
    const text = `${header}\n${JSON.stringify(largest, null, 2)}\n`;
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(SERVER_FILE_MAX_BYTES);
    // The keys file, one line each, is at most PROVISION_KEYS_MAX_BYTES with its header.
    expect(total(keys) + header.length + 1).toBeLessThanOrEqual(SERVER_FILE_MAX_BYTES);
  });
});

describe('provisioning steps as change requests', () => {
  const step = (values: object) => ({ area: 'provision', ...values });

  it('adds the provision area, and its files to the managed areas', () => {
    expect(SERVER_AREAS).toContain('provision');
    expect(MANAGED_FILE_AREAS).toContain('provision');
  });

  it('accepts each step with exactly its own values', () => {
    for (const request of [
      step({ step: 'base' }),
      step({ step: 'nginx' }),
      step({ step: 'composer' }),
      step({ step: 'supervisor' }),
      step({ step: 'certbot' }),
      step({ step: 'fail2ban' }),
      step({ step: 'user', user: 'deploy', keys: [KEY] }),
      step({ step: 'ssh', user: 'deploy', rootLogin: 'keys' }),
      step({ step: 'swap', mib: 2048 }),
      step({ step: 'time', timezone: 'UTC' }),
      step({ step: 'nodeSource', major: 24 }),
      step({ step: 'node', source: 'nodesource', major: 24 }),
      step({ step: 'node', source: 'archive', major: null }),
      step({ step: 'unattendedUpgrades', origins: ['ondrejPhp', 'nodesource'] }),
      step({ step: 'unattendedUpgrades', origins: [] }),
      step({ step: 'profile', profile }),
    ])
      expect(ok(ServerChangeRequestSchema, request), JSON.stringify(request)).toBe(true);
  });

  it('refuses another step, an extra value, or a value its file can’t hold', () => {
    for (const request of [
      step({ step: 'reboot' }),
      step({ step: 'base', packages: ['openssh-server'] }),
      step({ step: 'user', user: 'root', keys: [KEY] }),
      step({ step: 'user', user: 'deploy', keys: [] }),
      step({ step: 'user', user: 'deploy', keys: [`from="1.2.3.4" ${KEY}`] }),
      step({ step: 'ssh', user: 'deploy', rootLogin: 'yes' }),
      step({ step: 'swap', mib: 0 }),
      step({ step: 'time', timezone: 'UTC\nX' }),
      step({ step: 'nodeSource', major: 25 }),
      step({ step: 'node', source: 'nodesource', major: null }),
      step({ step: 'node', source: 'archive', major: 24 }),
      step({ step: 'unattendedUpgrades', origins: ['everything'] }),
      step({ step: 'unattendedUpgrades', origins: ['ondrejPhp', 'ondrejPhp'] }),
      step({ step: 'profile', profile: { ...profile, deployUser: 'root' } }),
    ])
      expect(ok(ServerChangeRequestSchema, request), JSON.stringify(request)).toBe(false);
  });

  it('turns the firewall on in the same change set as its rules', () => {
    const ssh = { action: 'allow', port: 22, toPort: null, proto: 'tcp', from: 'any', comment: 'ssh' };
    const apply = { area: 'firewall', action: 'apply', rules: [ssh] };
    expect(ok(ServerChangeRequestSchema, { ...apply, enable: true })).toBe(true);
    expect(ok(ServerChangeRequestSchema, apply)).toBe(true);
    expect(ok(ServerChangeRequestSchema, { ...apply, enable: 'yes' })).toBe(false);
    expect(ok(ServerChangeRequestSchema, { area: 'firewall', action: 'enable', enable: true })).toBe(false);
  });
});

describe('the managed paths provisioning writes', () => {
  it('accepts its six folders', () => {
    for (const path of [
      '/etc/ssh/sshd_config.d/00-suite-keys.conf',
      '/etc/ssh/sshd_config.d/00-suite-hardening.conf',
      '/etc/ssh/suite-keys/deploy',
      '/etc/systemd/system/suite-swap.service',
      '/etc/apt/apt.conf.d/suite-auto-upgrades',
      '/etc/apt/sources.list.d/suite-nodesource.sources',
      '/etc/suite/provision.conf',
    ])
      expect(ok(ManagedPathSchema, path), path).toBe(true);
  });

  it('refuses the files next to them', () => {
    for (const path of [
      '/etc/ssh/sshd_config',
      '/etc/ssh/sshd_config.d/50-cloud-init.conf',
      '/etc/ssh/sshd_config.d/suite-hardening.conf', // sorts after 50-cloud-init.conf, so it would lose
      '/etc/ssh/sshd_config.d/00-suite.conf.bak',
      '/etc/ssh/suite-keys/Deploy',
      '/etc/ssh/suite-keys/../shadow',
      '/etc/ssh/ssh_host_ed25519_key',
      '/etc/systemd/system/suite-swap.timer',
      '/etc/systemd/system/multi-user.target.wants/ssh.service',
      '/etc/apt/apt.conf.d/20auto-upgrades.dpkg-old',
      '/etc/apt/sources.list.d/suite-nodesource.list',
      '/etc/suite/provision.json',
      '/etc/suite/x/provision.conf',
      '/etc/fstab',
    ])
      expect(ok(ManagedPathSchema, path), path).toBe(false);
  });
});

// ── The check, the plan and the run ─────────────────────────────────────────────────────────────────────────────

const fingerprint = `SHA256:${'A'.repeat(43)}`;
const at = '2026-10-24T10:00:00.000Z';

const changeSet: ServerChangeSet = {
  changeSetId: 'cs_1',
  serverId: 's1',
  serverName: 'fresh-1',
  request: { area: 'provision', step: 'base' },
  operations: [
    {
      kind: 'packages',
      install: ['curl', 'git', 'unzip', 'acl', 'ca-certificates', 'ufw', 'software-properties-common'],
      remove: [],
      sources: [],
    },
  ],
  riskClass: 'provision',
  rung: { rung: 'confirm', source: 'default', team: null },
  context: { tag: 'development', name: 'fresh-1' },
  hash: 'a'.repeat(64),
  serverReaches: ['archive.ubuntu.com', 'security.ubuntu.com'],
  warnings: ['packagesStay'],
  createdAt: at,
  expiresAt: at,
};

const plan = {
  planId: 'pp_1',
  serverId: 's1',
  serverName: 'fresh-1',
  profile,
  modules: [
    { id: 'base', state: 'apply', found: '2 of 7 packages installed', changeSets: [changeSet] },
    { id: 'swap', state: 'done', found: '2.0 GiB of swap is active', changeSets: [] },
    { id: 'fail2ban', state: 'off', found: '', changeSets: [] },
  ],
  riskClass: 'provision',
  rung: { rung: 'typed', source: 'default', team: null },
  context: { tag: 'production', name: 'fresh-1' },
  hash: 'b'.repeat(64),
  serverReaches: ['archive.ubuntu.com'],
  warnings: ['passwordLoginOff', 'rootKeyLoginStays'],
  createdAt: at,
  expiresAt: at,
};

const summary = {
  provisionId: 'prov_1',
  serverId: 's1',
  serverName: 'fresh-1',
  projectId: null,
  environmentKey: null,
  state: 'running',
  currentModule: 'user',
  startedAt: at,
  finishedAt: null,
  failedModule: null,
};

describe('the check, the plan and the run', () => {
  it('describes what the check found, keys by their public half only', () => {
    const check = {
      serverId: 's1',
      preconditions: [
        { id: 'os', status: 'ok', detail: 'Ubuntu 24.04.1 LTS', hint: null },
        {
          id: 'login',
          status: 'fail',
          detail: 'root logs in with a password',
          hint: 'Log in with a key first.',
        },
      ],
      loginKeys: [
        { type: 'ssh-ed25519', fingerprint, comment: 'rob@laptop', offered: true, line: KEY },
        { type: 'ssh-ed25519', fingerprint, comment: 'ci', offered: false, line: null },
      ],
      profile: null,
      suggested: { ...profile, authorizedKeys: [] },
      facts: { memoryKb: 2_000_000, swapKb: 0, rootFs: 'ext4', timezone: 'Etc/UTC', ntp: true, sshPort: 22 },
      warnings: [],
    };
    expect(ProvisionCheckSchema.parse(check)).toEqual(check);
    expect(
      ok(ProvisionCheckSchema, { ...check, preconditions: [{ ...check.preconditions[0], id: 'kernel' }] }),
    ).toBe(false);
    const offered = check.loginKeys[0];
    expect(ok(ProvisionCheckSchema, { ...check, loginKeys: [{ ...offered, line: `restrict ${KEY}` }] })).toBe(
      false,
    );
    expect(ok(ProvisionCheckSchema, { ...check, loginKeys: [{ ...offered, fingerprint: 'MD5:aa' }] })).toBe(
      false,
    );
  });

  it('lists every module with what it found and its exact change sets', () => {
    expect(ProvisionPlanSchema.parse(plan)).toEqual(plan);
    expect(PROVISION_MODULES).toEqual([
      'base',
      'user',
      'ssh',
      'swap',
      'time',
      'firewall',
      'nginx',
      'php',
      'composer',
      'node',
      'database',
      'redis',
      'supervisor',
      'certbot',
      'unattendedUpgrades',
      'fail2ban',
      'monitorAccess',
      'profile',
    ]);
    const tooMany = Array.from({ length: PROVISION_MODULE_CHANGE_SETS_MAX + 1 }, () => changeSet);
    expect(ok(ProvisionPlanSchema, { ...plan, riskClass: 'write' })).toBe(false);
    expect(ok(ProvisionPlanSchema, { ...plan, modules: [{ ...plan.modules[0], changeSets: tooMany }] })).toBe(
      false,
    );
    expect(ok(ProvisionPlanSchema, { ...plan, modules: [{ ...plan.modules[0], id: 'kernel' }] })).toBe(false);
    expect(ok(ProvisionPlanSchema, { ...plan, warnings: ['everythingFine'] })).toBe(false);
  });

  it('follows a run module by module, by job id', () => {
    expect(ProvisionRunSummarySchema.parse(summary)).toEqual(summary);
    const run = {
      ...summary,
      profile,
      modules: [
        { id: 'base', state: 'succeeded', jobIds: ['job_1'] },
        { id: 'user', state: 'waitingGuard', jobIds: ['job_2'] },
        { id: 'swap', state: 'done', jobIds: [] },
        { id: 'fail2ban', state: 'off', jobIds: [] },
      ],
      error: null,
    };
    expect(ProvisionRunSchema.parse(run)).toEqual(run);
    expect(ok(ProvisionRunSchema, { ...run, modules: [{ id: 'base', state: 'started', jobIds: [] }] })).toBe(
      false,
    );
    expect(
      ok(ProvisionRunSchema, { ...run, modules: [{ id: 'base', state: 'pending', jobIds: ['../x'] }] }),
    ).toBe(false);
    expect(ok(ProvisionRunSummarySchema, { ...summary, provisionId: '../x' })).toBe(false);
    expect(ok(ProvisionRunSummarySchema, { ...summary, state: 'awaitingApproval' })).toBe(false);
  });

  it('records a run in the timeline by names only', () => {
    const data = {
      provisionId: 'prov_1',
      server: 'fresh-1',
      modules: ['base', 'user'],
      outcome: 'succeeded',
      durationMs: 1,
    };
    expect(ProvisionTimelineDataSchema.parse(data)).toEqual(data);
    expect(secretKeyPaths(data)).toEqual([]);
    expect(ok(ProvisionTimelineDataSchema, { ...data, outcome: 'reverted' })).toBe(false);
  });

  // §3.7: no method takes a password; public keys are named `authorizedKeys` and `keys`, which aren't secret names.
  it('takes no secret-looking key in any deploy.provision.* params', () => {
    const provision = Object.entries(DEPLOY_METHODS).filter(([name]) => name.startsWith('deploy.provision.'));
    expect(provision.map(([name]) => name).sort()).toEqual([
      'deploy.provision.apply',
      'deploy.provision.cancel',
      'deploy.provision.check',
      'deploy.provision.discard',
      'deploy.provision.get',
      'deploy.provision.list',
      'deploy.provision.plan',
      'deploy.provision.resume',
    ]);
    const secret = provision.flatMap(([name, spec]) =>
      schemaKeys(spec.params)
        .filter((path) => SECRET_NAME_PATTERN.test(path.split('.').at(-1) ?? ''))
        .map((path) => `${name}: ${path}`),
    );
    expect(secret).toEqual([]);
  });
});

// Monitor applet design §4.2 and §4.8, MON-29 (2.60.0): the monitor login, on through the profile, and its own area.
describe('the monitor login', () => {
  const access = (values: object) => ({ area: 'monitorAccess', ...values });
  const NGINX = { id: '/var/log/nginx/shop.access.log', path: '/var/log/nginx/shop.access.log' };

  it('is off unless the profile turns it on, which a profile written before 2.60.0 still reads as', () => {
    expect(ok(ProvisionProfileSchema, { ...profile, monitorAccess: true })).toBe(true);
    expect(ok(ProvisionProfileSchema, { ...profile, monitorAccess: false })).toBe(true);
    expect(ProvisionProfileSchema.parse(profile).monitorAccess).toBeUndefined();
    expect(ok(ProvisionProfileSchema, { ...profile, monitorAccess: 'yes' })).toBe(false);
  });

  it('adds the monitorAccess area and its managed files, and the refusal for a user it didn’t make', () => {
    expect(SERVER_AREAS).toContain('monitorAccess');
    expect(MANAGED_FILE_AREAS).toContain('monitorAccess');
    expect(DEPLOY_SERVER_REASONS).toContain('monitorUserExists');
  });

  it('installs with keys and sources, updates the sources alone, and removes', () => {
    for (const request of [
      access({ action: 'install', keys: [KEY], sources: [] }),
      access({ action: 'install', keys: [KEY], sources: [NGINX, { id: 'auth', path: '/var/log/auth.log' }] }),
      access({ action: 'apply', sources: [NGINX] }),
      access({ action: 'apply', sources: [] }),
      access({ action: 'remove' }),
    ])
      expect(ok(ServerChangeRequestSchema, request), JSON.stringify(request)).toBe(true);
  });

  it('refuses a login without keys, a key with options, extra values, and a log root mustn’t read', () => {
    const many = Array.from({ length: MONITOR_ACCESS_SOURCES_MAX + 1 }, (_, n) => ({
      id: `log-${n}`,
      path: `/var/log/app/${n}.log`,
    }));
    for (const request of [
      access({ action: 'install', keys: [], sources: [] }),
      access({ action: 'install', keys: [`from="1.2.3.4" ${KEY}`], sources: [] }),
      access({ action: 'install', keys: [KEY, KEY], sources: [] }),
      access({ action: 'install', keys: [KEY] }),
      access({ action: 'apply', keys: [KEY], sources: [] }),
      access({ action: 'remove', user: 'deploy' }),
      access({ action: 'restart' }),
      access({ action: 'apply', sources: [{ id: 'shadow', path: '/etc/shadow' }] }),
      access({ action: 'apply', sources: [{ id: 'up', path: '/var/log/../etc/shadow' }] }),
      access({ action: 'apply', sources: [{ id: 'dot', path: '/var/log/./auth.log' }] }),
      access({ action: 'apply', sources: [{ id: 'space', path: '/var/log/a b.log' }] }),
      access({ action: 'apply', sources: [{ id: 'tab\tid', path: '/var/log/auth.log' }] }),
      access({ action: 'apply', sources: [{ ...NGINX, extra: true }] }),
      access({ action: 'apply', sources: [NGINX, NGINX] }),
      access({ action: 'apply', sources: [NGINX, { id: 'again', path: NGINX.path }] }),
      access({ action: 'apply', sources: many }),
    ])
      expect(ok(ServerChangeRequestSchema, request), JSON.stringify(request)).toBe(false);
  });

  it('writes only its own three files besides the login’s keys file', () => {
    for (const path of [
      '/etc/sudoers.d/suite-monitor',
      '/usr/local/lib/suite/monitor-read',
      '/etc/suite/monitor-sources.conf',
      '/etc/ssh/suite-keys/suite-monitor',
    ])
      expect(ok(ManagedPathSchema, path), path).toBe(true);
    for (const path of [
      '/etc/sudoers',
      '/etc/sudoers.d/suite-monitor.conf', // sudo skips a name with a `.`
      '/etc/sudoers.d/90-cloud-init-users',
      '/usr/local/lib/suite/monitor-read.sh',
      '/usr/local/bin/monitor-read',
      '/etc/suite/monitor-sources.conf.bak',
    ])
      expect(ok(ManagedPathSchema, path), path).toBe(false);
  });
});
