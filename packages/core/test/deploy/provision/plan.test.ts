import { brand } from '@suite/brand';
import {
  DEFAULT_SAFETY_LADDER,
  effectivePolicy,
  ProvisionPlanSchema,
  suiteError,
  type EnvironmentTag,
  type PreviewRegistration,
  type ProvisionModuleId,
  type ProvisionProfile,
  type ServerDraft,
  type ServerOperation,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { ProvisionModule, ProvisionModules } from '#core/applets/deploy/changes/areas/provision/module';
import { PROVISION_PATHS } from '#core/applets/deploy/changes/areas/provision/module';
import { PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import { stampHeader } from '#core/applets/deploy/changes/header';
import { hardeningBody } from '#core/applets/deploy/changes/areas/provision/ssh';
import { createServerChanges } from '#core/applets/deploy/changes/plan';
import { createProvisionPlanner, operationsHash, provisionHash } from '#core/applets/deploy/provision/plan';
import { PROBE_HEADER } from '#core/servers/probe';
import { createMemoryStore } from '#core/store/memory';
import { windowA } from '../../runtime/fakes';
import { fakeSession, freshHost, headers, type FakeHost } from './fake-server';
import { profile } from './fixtures';

// deploy.provision.plan (deploy Phase 3 plan §3.3, §3.5): refusals first, then every module's check and its change
// sets over one session and one probe, a context of the same machine, one rung (provision's, raised to the highest
// change set's), one hash over everything, and one preview. The run plans each approved change set again (recheck):
// identical, it starts; in place now, it is skipped; anything else stops the run.

const exe = brand.executableName;
const TAGS: Record<string, EnvironmentTag> = { staging: 'staging', production: 'production' };

/** Stand-ins for the modules WPs 15.18d and 15.18e build: in place, or off. */
const done = (found: string): ProvisionModule => ({ check: () => ({ found, done: true, requests: [] }) });
const off: ProvisionModule = { check: () => null };
const LATER: ProvisionModules = {
  user: done('deploy exists'),
  ssh: done('Password login off'),
  firewall: done('ufw active'),
  php: {
    check: ({ profile: wanted }) => ({
      found: 'No PHP',
      done: false,
      requests: wanted.php.map((version) => ({ area: 'php', version, action: 'install' }) as const),
    }),
  },
  composer: off,
  node: off,
  database: off,
  redis: off,
};

const draft: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'root',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
};

function setup(options: { host?: FakeHost; draft?: Partial<ServerDraft>; modules?: ProvisionModules } = {}) {
  const host = options.host ?? freshHost();
  const store = createMemoryStore();
  const server = store.servers.insert({ ...draft, ...options.draft });
  const { id: projectId } = store.projects.insert({
    rootPath: '/tmp/shop',
    data: {
      name: 'Shop',
      color: null,
      environments: [
        { key: 'staging', name: 'Staging', tag: 'staging' },
        { key: 'production', name: 'Production', tag: 'production' },
      ],
      detected: {
        laravel: true,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const previews: PreviewRegistration[] = [];
  let opened = 0;
  const open = () => {
    opened++;
    return Promise.resolve(fakeSession(host));
  };
  const protection = {
    effective: (context: { tag: EnvironmentTag } | { projectId: string; environmentKey: string }) =>
      Promise.resolve(
        effectivePolicy({
          tag: 'tag' in context ? context.tag : (TAGS[context.environmentKey] ?? 'local'),
          environment: null,
          personal: DEFAULT_SAFETY_LADDER,
          floor: null,
        }),
      ),
    registerPreview: (preview: PreviewRegistration) => {
      previews.push(preview);
      return { previewId: `pv${previews.length}` };
    },
    requireApproval: () => Promise.reject(suiteError('INTERNAL', 'not here')),
  };
  const projects = { get: () => Promise.reject(suiteError('NOT_FOUND', 'no project')) };
  const changes = createServerChanges({
    store,
    projects,
    protection,
    jobs: { start: () => Promise.reject(new Error('not here')) },
    open,
    by: 'Ada',
  });
  const planner = createProvisionPlanner({
    store,
    projects,
    protection,
    changes,
    open,
    modules: options.modules ?? { ...PROVISION_MODULE_CHECKS, ...LATER },
  });
  const signal = new AbortController().signal;
  return {
    host,
    store,
    server,
    projectId,
    previews,
    planner,
    opened: () => opened,
    plan: (wanted: ProvisionProfile = profile, context?: { projectId: string; environmentKey: string }) =>
      planner.plan(server.id, wanted, context, windowA, signal),
  };
}

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );

const states = (plan: { modules: { id: ProvisionModuleId; state: string }[] }) =>
  Object.fromEntries(plan.modules.map((m) => [m.id, m.state]));

describe('planning a provisioning run', () => {
  it('checks every module over one session and one probe, and plans what is missing', async () => {
    const t = setup();
    const plan = await t.plan();
    expect(ProvisionPlanSchema.parse(plan)).toEqual(plan);
    expect(states(plan)).toEqual({
      base: 'apply',
      user: 'done',
      ssh: 'done',
      swap: 'apply',
      time: 'done',
      firewall: 'done',
      nginx: 'apply',
      php: 'apply',
      composer: 'off',
      node: 'off',
      database: 'off',
      redis: 'off',
      supervisor: 'apply',
      certbot: 'apply',
      unattendedUpgrades: 'apply',
      fail2ban: 'off',
      monitorAccess: 'off',
      profile: 'apply',
    });
    expect(plan.modules.map((m) => m.id)).toEqual(Object.keys(states(plan)));
    expect(t.opened()).toBe(1);
    expect(headers(t.host).filter((line) => line === PROBE_HEADER)).toHaveLength(1);
    const base = plan.modules.find((m) => m.id === 'base')!;
    expect(base.found).toBe('5 of 7 packages installed');
    expect(base.changeSets.map((c) => c.request)).toEqual([{ area: 'provision', step: 'base' }]);
    expect(plan.modules.find((m) => m.id === 'php')!.changeSets.map((c) => c.request)).toEqual([
      { area: 'php', version: '8.4', action: 'install' },
    ]);
    expect(plan.modules.filter((m) => m.state !== 'apply').every((m) => m.changeSets.length === 0)).toBe(
      true,
    );
    expect(plan).toMatchObject({
      serverId: t.server.id,
      serverName: 'web-1',
      riskClass: 'provision',
      profile,
      context: { tag: 'staging', name: 'web-1' },
      warnings: ['passwordLoginOff', 'rootKeyLoginStays'],
    });
    expect(plan.serverReaches).toEqual(
      expect.arrayContaining(['archive.ubuntu.com', 'ppa.launchpadcontent.net']),
    );
    expect(new Set(plan.serverReaches).size).toBe(plan.serverReaches.length);
    expect(Date.parse(plan.expiresAt) - Date.parse(plan.createdAt)).toBe(15 * 60 * 1000);
  });

  it('plans nothing for what is in place, adopting a server set up by hand', async () => {
    const host = freshHost({
      packages: new Set([
        'curl',
        'git',
        'unzip',
        'acl',
        'ca-certificates',
        'ufw',
        'software-properties-common',
        'nginx',
        'supervisor',
        'certbot',
        'unattended-upgrades',
      ]),
      units: new Map([
        ['nginx', [true, true]],
        ['supervisor', [true, true]],
      ]),
      swapKb: 1_048_576,
    });
    const t = setup({ host });
    const plan = await t.plan({ ...profile, unattendedUpgrades: false });
    expect(Object.entries(states(plan)).filter(([, state]) => state === 'apply')).toEqual([
      ['php', 'apply'],
      ['profile', 'apply'],
    ]);
    // A foreign file at a managed path shows as such, with its diff, as Phase 2 does.
    host.files.set(PROVISION_PATHS.profile, '{"hand": "made"}\n');
    const again = await t.plan({ ...profile, unattendedUpgrades: false });
    const set = again.modules.find((m) => m.id === 'profile')!.changeSets[0]!;
    expect(set.warnings).toContain('foreignFile');
  });

  it('hashes the profile, the context and every change set’s operations', () => {
    const facts = {
      serverId: 'srv1',
      profile,
      context: { tag: 'staging' as const, name: 'web-1' },
      modules: [
        {
          id: 'base' as const,
          state: 'apply' as const,
          changeSets: [
            {
              request: { area: 'provision', step: 'base' } as const,
              riskClass: 'provision' as const,
              operations: [
                { kind: 'packages', install: ['curl'], remove: [], sources: [] },
              ] as ServerOperation[],
            },
          ],
        },
      ],
      createdAt: '2026-10-27T09:00:00.000Z',
    };
    const salt = 'a'.repeat(64);
    const hash = provisionHash(facts, salt);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(provisionHash(structuredClone(facts), salt)).toBe(hash);
    expect(provisionHash(facts, 'b'.repeat(64))).not.toBe(hash);
    const changed = structuredClone(facts);
    (changed.modules[0]!.changeSets[0]!.operations[0] as { install: string[] }).install.push('git');
    expect(provisionHash(changed, salt)).not.toBe(hash);
    expect(provisionHash({ ...facts, profile: { ...profile, swapMiB: 4096 } }, salt)).not.toBe(hash);
    expect(provisionHash({ ...facts, context: { tag: 'production', name: 'web-1' } }, salt)).not.toBe(hash);
    expect(operationsHash(facts.modules[0]!.changeSets[0]!.operations)).toMatch(/^[0-9a-f]{64}$/);
    expect(operationsHash(changed.modules[0]!.changeSets[0]!.operations)).not.toBe(
      operationsHash(facts.modules[0]!.changeSets[0]!.operations),
    );
  });

  it('registers one preview for the whole plan, and keeps it until discarded', async () => {
    const t = setup();
    const plan = await t.plan();
    expect(t.previews).toEqual([
      {
        applet: 'deploy',
        riskClass: 'provision',
        target: 'web-1',
        payloadHash: plan.hash,
        summary: 'provision web-1 · 8 modules · 8 change sets',
      },
    ]);
    expect(t.planner.stored(plan.planId)?.plan.hash).toBe(plan.hash);
    t.planner.discard(plan.planId);
    expect(t.planner.stored(plan.planId)).toBeNull();
  });

  it('asks at provision’s rung for the context, raised to the highest change set’s', async () => {
    const t = setup({ draft: { environment: 'production' } });
    t.store.projectLinks.add({
      projectId: t.projectId,
      environmentKey: 'staging',
      applet: 'shared',
      kind: 'server',
      targetId: t.server.id,
    });
    const plan = await t.plan(profile, { projectId: t.projectId, environmentKey: 'staging' });
    expect(plan.context).toEqual({ projectId: t.projectId, environmentKey: 'staging' });
    // Staging asks `confirm` for provision; the change sets on a production Server ask `typed`.
    expect(plan.rung.rung).toBe('typed');
    expect((await setup().plan()).rung.rung).toBe('confirm');
  });

  it('takes a context linked to another record of the same machine, never another machine’s', async () => {
    const t = setup();
    const deployUser = t.store.servers.insert({ ...draft, name: 'web-1 (deploy)', user: 'deploy' });
    const elsewhere = t.store.servers.insert({ ...draft, name: 'web-2', host: 'web-2.example.com' });
    const link = (targetId: string, environmentKey: string) =>
      t.store.projectLinks.add({
        projectId: t.projectId,
        environmentKey,
        applet: 'shared',
        kind: 'server',
        targetId,
      });
    link(deployUser.id, 'staging');
    link(elsewhere.id, 'production');
    expect((await t.plan(profile, { projectId: t.projectId, environmentKey: 'staging' })).context).toEqual({
      projectId: t.projectId,
      environmentKey: 'staging',
    });
    const scripts = t.host.scripts.length;
    expect(
      await rejection(t.plan(profile, { projectId: t.projectId, environmentKey: 'production' })),
    ).toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });
    expect(t.host.scripts).toHaveLength(scripts);
  });

  it('refuses, before reading anything, a password login, no keys, or root login off for a root login', async () => {
    const cases: [Partial<ServerDraft>, ProvisionProfile, string][] = [
      [{ auth: 'password' }, profile, 'keyLoginRequired'],
      [{ auth: 'keyboardInteractive' }, profile, 'keyLoginRequired'],
      [{}, { ...profile, authorizedKeys: [] }, 'noAuthorizedKeys'],
      [{}, { ...profile, rootLogin: 'no' }, 'rootLoginInUse'],
    ];
    for (const [patch, wanted, reason] of cases) {
      const t = setup({ draft: patch });
      expect(await rejection(t.plan(wanted)), reason).toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason },
      });
      expect(t.host.scripts).toEqual([]);
    }
    // Review of #330: a login that isn't a plain user name can't be a guard's login, nor go into sshd -T.
    const dotted = setup({ draft: { user: 'john.doe' }, host: freshHost({ privilege: 'sudo' }) });
    expect(await rejection(dotted.plan({ ...profile, rootLogin: 'no' }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unsafeValue', field: 'user' },
    });
    expect(dotted.host.scripts).toEqual([]);
    // Review of #330: the deploy user is never the login provisioning uses.
    const same = setup({ draft: { user: 'ubuntu' }, host: freshHost({ privilege: 'sudo' }) });
    expect(await rejection(same.plan({ ...profile, deployUser: 'ubuntu', rootLogin: 'no' }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'deployUserReserved' },
    });
    expect(same.host.scripts).toEqual([]);
    // Root login off is fine for a sudo login.
    const sudo = setup({ draft: { user: 'ubuntu' }, host: freshHost({ privilege: 'sudo' }) });
    expect((await sudo.plan({ ...profile, rootLogin: 'no' })).warnings).toEqual(['passwordLoginOff']);
  });

  // PR 6: PHP's CLI default plans after the version it installs; the firewall from an empty ufw before base adds it.
  it('plans PHP’s CLI default for the version it installs, and the firewall before ufw is there', async () => {
    const real = PROVISION_MODULE_CHECKS;
    const t = setup({
      modules: { ...real, ...LATER, php: real.php!, firewall: real.firewall!, composer: real.composer! },
    });
    const plan = await t.plan();
    const php = plan.modules.find((m) => m.id === 'php')!;
    expect(php.changeSets.map((c) => c.request)).toEqual([
      { area: 'php', version: '8.4', action: 'install' },
      { area: 'php', version: '8.4', action: 'cliDefault' },
    ]);
    const firewall = plan.modules.find((m) => m.id === 'firewall')!;
    expect(firewall).toMatchObject({ state: 'apply', found: 'ufw isn’t installed' });
    expect(firewall.changeSets[0]!.operations.at(-1)).toMatchObject({ argv: ['ufw', '--force', 'enable'] });
    expect(plan.modules.find((m) => m.id === 'composer')!.changeSets[0]!.serverReaches).toEqual([
      'getcomposer.org',
      'composer.github.io',
    ]);
  });

  // Review of #330: hardening would lock out another saved record of the machine, which no guard proves.
  it('refuses when another record of the machine logs in as root with root login off, or by password', async () => {
    const t = setup({ draft: { user: 'ubuntu' }, host: freshHost({ privilege: 'sudo' }) });
    t.store.servers.insert({ ...draft, name: 'web-1 (root)', user: 'root' });
    expect(await rejection(t.plan({ ...profile, rootLogin: 'no' }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'rootLoginInUse' },
      message: expect.stringContaining('web-1 (root)') as unknown,
    });
    expect((await t.plan({ ...profile, rootLogin: 'keys' })).planId).toMatch(/^pp_/);
    t.store.servers.insert({ ...draft, name: 'web-1 (ops)', user: 'ops', auth: 'password' });
    expect(await rejection(t.plan({ ...profile, rootLogin: 'keys' }))).toMatchObject({
      data: { reason: 'keyLoginRequired' },
      message: expect.stringContaining('web-1 (ops)') as unknown,
    });
    // Another machine's records don't count.
    const u = setup();
    u.store.servers.insert({ ...draft, name: 'web-2', host: 'web-2.example.com', auth: 'password' });
    expect((await u.plan()).planId).toMatch(/^pp_/);
  });

  // Review of #338: a record with `auto` login and a stored password would fall back to it, and be locked out.
  it('refuses another record of the machine that may log in with a stored password', async () => {
    const t = setup();
    const auto = t.store.servers.insert({ ...draft, name: 'web-1 (auto)', user: 'ops', auth: 'auto' });
    expect((await t.plan()).planId).toMatch(/^pp_/);
    t.store.serverSecrets.set(auto.id, 'password', { ciphertext: 'x', backend: 'test' });
    expect(await rejection(t.plan())).toMatchObject({
      data: { reason: 'keyLoginRequired' },
      message: expect.stringContaining('web-1 (auto)') as unknown,
    });
  });

  // Review of #338 (B2), through the planner: the drop-in in place but password login still on is no `done`.
  it('refuses the ssh module when its drop-in is in place and sshd still allows passwords', async () => {
    const host = freshHost({
      files: new Map([
        [PROVISION_PATHS.hardening, stampHeader(PROVISION_PATHS.hardening, hardeningBody('keys'), null)],
      ]),
      sshd: new Map([
        [
          'root',
          new Map([
            ['passwordauthentication', 'yes'],
            ['kbdinteractiveauthentication', 'no'],
            ['permitrootlogin', 'prohibit-password'],
          ]),
        ],
      ]),
    });
    const t = setup({
      host,
      modules: { ...PROVISION_MODULE_CHECKS, ...LATER, ssh: PROVISION_MODULE_CHECKS.ssh! },
    });
    expect(await rejection(t.plan())).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'sshdOverridden' },
    });
  });

  it('plans the user and ssh steps from what it read, each behind the sshd guard', async () => {
    const t = setup({
      modules: {
        ...PROVISION_MODULE_CHECKS,
        ...LATER,
        user: PROVISION_MODULE_CHECKS.user!,
        ssh: PROVISION_MODULE_CHECKS.ssh!,
      },
    });
    const plan = await t.plan();
    const user = plan.modules.find((m) => m.id === 'user')!;
    const ssh = plan.modules.find((m) => m.id === 'ssh')!;
    expect([user.state, ssh.state]).toEqual(['apply', 'apply']);
    expect(
      user.changeSets[0]!.operations.map((op) => (op.kind === 'command' ? op.argv[0] : op.kind)),
    ).toEqual(['useradd', 'install', 'install', 'file', 'file', 'sshd', 'systemctl']);
    expect(ssh.changeSets[0]!.operations.at(-1)).toMatchObject({ argv: ['systemctl', 'reload', 'ssh'] });
  });

  it('refuses a failed precondition, and a value the Server can’t take', async () => {
    const cases: [Partial<FakeHost>, ProvisionProfile, string][] = [
      [{ os: 'ubuntu 22.04', pretty: 'Ubuntu 22.04.4 LTS' }, profile, 'unsupportedOs'],
      [{ os: 'debian 12', pretty: 'Debian GNU/Linux 12' }, profile, 'unsupportedOs'],
      [{ systemd: false }, profile, 'noSystemd'],
      [{ apt: false }, profile, 'noApt'],
      [{ privilege: 'sudoPassword' }, profile, 'sudoRequired'],
      [
        { users: new Map([['deploy', { uid: 998, groups: 'deploy', nopasswd: false }]]) },
        profile,
        'deployUserSystem',
      ],
      [{ rootFs: 'btrfs' }, profile, 'swapUnsupported'],
      [{}, { ...profile, timezone: 'Mars/Olympus' }, 'timezoneUnknown'],
    ];
    for (const [patch, wanted, reason] of cases) {
      const t = setup({
        host: freshHost(patch),
        draft: patch.privilege === 'sudoPassword' ? { user: 'ubuntu' } : {},
      });
      expect(await rejection(t.plan(wanted)), reason).toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason },
      });
      expect(t.previews).toEqual([]);
    }
  });

  it('warns about a deploy user with sudo, and Match blocks', async () => {
    const host = freshHost({
      users: new Map([['deploy', { uid: 1001, groups: 'deploy sudo', nopasswd: false }]]),
      match: true,
    });
    expect((await setup({ host }).plan()).warnings).toEqual([
      'deployUserSudo',
      'sshdMatchBlocks',
      'passwordLoginOff',
      'rootKeyLoginStays',
    ]);
  });

  it('refuses a plan that needs a module this version doesn’t have', async () => {
    const modules: ProvisionModules = { ...PROVISION_MODULE_CHECKS, ...LATER };
    delete modules.firewall;
    const error = await rejection(setup({ modules }).plan());
    expect(error).toMatchObject({ code: 'UNSUPPORTED' });
    expect((error as Error).message).toContain('firewall');
  });

  it('plans the monitor login when the profile turns it on, its keys the deploy user’s, before the profile', async () => {
    const plan = await setup().plan({ ...profile, monitorAccess: true });
    const module = plan.modules.find((m) => m.id === 'monitorAccess')!;
    expect(module.state).toBe('apply');
    expect(module.found).toBe(`No ${exe}-monitor login`);
    expect(module.changeSets.map((c) => [c.request, c.riskClass])).toEqual([
      [{ area: 'monitorAccess', action: 'install', keys: profile.authorizedKeys, sources: [] }, 'provision'],
    ]);
    const ops = module.changeSets[0]!.operations;
    expect(ops.flatMap((op) => (op.kind === 'file' ? [[op.path, op.mode]] : []))).toEqual([
      [`/etc/ssh/${exe}-keys/${exe}-monitor`, '0644'],
      [`/usr/local/lib/${exe}/monitor-read`, '0755'],
      [`/etc/${exe}/monitor-sources.conf`, '0644'],
      [`/etc/sudoers.d/${exe}-monitor`, '0440'],
    ]);
    expect(plan.modules.map((m) => m.id).slice(-2)).toEqual(['monitorAccess', 'profile']);
    // The deploy user can't take the monitor login's name.
    expect(await rejection(setup().plan({ ...profile, deployUser: `${exe}-monitor` }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'deployUserReserved' },
    });
  });

  it('shows the change sets masked, as a record keeps them', async () => {
    const host = freshHost({
      files: new Map([
        [PROVISION_PATHS.autoUpgrades, 'Acquire::http::Proxy "http://ops:hunter2@proxy:3128";\n'],
      ]),
    });
    const plan = await setup({ host }).plan();
    expect(JSON.stringify(plan)).not.toContain('hunter2');
    const upgrades = plan.modules.find((m) => m.id === 'unattendedUpgrades')!.changeSets[0]!;
    expect(upgrades.operations.find((op) => op.kind === 'file')).toMatchObject({
      path: `/etc/apt/apt.conf.d/${exe}-auto-upgrades`,
      drift: 'foreign',
    });
  });
});

describe('planning an approved change set again', () => {
  async function approved(t: ReturnType<typeof setup>) {
    const plan = await t.plan();
    const stored = t.planner.stored(plan.planId)!;
    const item = stored.items.find((i) => i.module === 'nginx')!;
    return { plan, stored, item };
  }

  it('gives the change set when it is the one approved, over a new session', async () => {
    const t = setup();
    const { stored, item } = await approved(t);
    const opened = t.opened();
    const again = await t.planner.recheck(stored.run, item, windowA);
    expect(t.opened()).toBe(opened + 1);
    expect(again.done).toBe(false);
    if (!again.done) expect(operationsHash(again.planned.changeSet.operations)).toBe(item.operationsHash);
  });

  it('says a module now in place is done, and refuses a change set that differs', async () => {
    const t = setup();
    const { stored, item } = await approved(t);
    t.host.packages.add('nginx');
    t.host.units.set('nginx', [true, true]);
    expect(await t.planner.recheck(stored.run, item, windowA)).toEqual({ done: true });
    const swap = stored.items.find((i) => i.module === 'swap')!;
    t.host.files.set(PROVISION_PATHS.swapUnit, '[Unit]\nDescription=by hand\n');
    expect(await rejection(t.planner.recheck(stored.run, swap, windowA))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'changedSincePlan' },
    });
  });

  // Review of #330: before each module, the refusals run again, and the Server's login method is bound too.
  it('refuses again before each module when a login would now be locked out', async () => {
    const t = setup();
    const { stored, item } = await approved(t);
    t.store.servers.update(t.server.id, { ...draft, auth: 'password' });
    expect(await rejection(t.planner.recheck(stored.run, item, windowA))).toMatchObject({
      data: { reason: 'changedSincePlan' },
    });
    const u = setup();
    const again = await approved(u);
    u.store.servers.insert({ ...draft, name: 'web-1 (ops)', user: 'ops', auth: 'password' });
    expect(await rejection(u.planner.recheck(again.stored.run, again.item, windowA))).toMatchObject({
      data: { reason: 'keyLoginRequired' },
    });
  });

  it('refuses when the Server’s address, user or tag changed since the plan', async () => {
    const t = setup();
    const { stored, item } = await approved(t);
    t.store.servers.update(t.server.id, { ...draft, environment: 'production' });
    expect(await rejection(t.planner.recheck(stored.run, item, windowA))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'changedSincePlan' },
    });
  });
});
