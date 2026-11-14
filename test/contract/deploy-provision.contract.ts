import type { ProvisionRun, ProvisionRunState, ServerDraft } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract } from './_harness';

// deploy.provision.* (deploy Phase 3 plan §3.1–§3.3, §5.2): provisioning. Frozen by deploy Phase 3's contract PR
// (2.31.0), and the monitor login's profile flag and area by 2.60.0 (monitor applet design §4.8; WP 16.14 builds
// them). The core rejects every method UNSUPPORTED until WP 15.18c (Phase 3 PR 4) builds the provisioner, so each
// case runs on the mock only until then. Each case saves its own Server: the mock's fake Server for a new record is a
// fresh Ubuntu 24.04 reached as root by key, with nothing provisioned.

const DRAFT: ServerDraft = {
  name: 'fresh-web',
  host: 'fresh-web.example.com',
  port: 22,
  user: 'root',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'development',
  color: null,
  secretPolicy: 'store',
};

const saved = async (core: CoreClient, patch: Partial<ServerDraft> = {}) =>
  (await core.servers.create({ draft: { ...DRAFT, ...patch } })).id;

/** Answers every confirm prompt this window gets (provision asks even in development); returns the unsubscribe. */
const answerConfirms = (core: CoreClient): (() => void) =>
  core.on('prompt.request', (prompt) => {
    if (prompt.kind === 'confirm')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: {
          kind: 'confirm',
          confirmed: true,
          ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
        },
      });
  });

async function reach(core: CoreClient, provisionId: string, state: ProvisionRunState): Promise<ProvisionRun> {
  const started = Date.now();
  for (;;) {
    const run = await core.deploy.provision.get({ provisionId });
    if (run.state === state) return run;
    if (Date.now() - started > 5000)
      throw new Error(`Provisioning ${provisionId} is ${run.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

contract('deploy-provision', ({ test }) => {
  test(
    'checks a Server read-only, offering only the login’s keys without options',
    async ({ core }) => {
      const serverId = await saved(core);
      const check = await core.deploy.provision.check({ serverId });
      expect(check.preconditions.every((p) => p.status === 'ok')).toBe(true);
      expect(check.profile).toBeNull();
      expect(check.loginKeys.filter((k) => k.offered).every((k) => k.line !== null)).toBe(true);
      expect(check.loginKeys.filter((k) => !k.offered).every((k) => k.line === null)).toBe(true);
      // Suggested once per key, whatever its comment, its first line kept (review of #315).
      const firsts = new Map<string, string>();
      for (const key of check.loginKeys)
        if (key.line !== null && !firsts.has(key.fingerprint)) firsts.set(key.fingerprint, key.line);
      expect(check.suggested.authorizedKeys).toEqual([...firsts.values()]);
      await expect(core.deploy.provision.check({ serverId: 'no-such-server' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    { mockOnly: '15.18c' },
  );

  test(
    'plans every module at the provision rung, and applies only the hash shown',
    async ({ core }) => {
      const serverId = await saved(core);
      const { suggested: profile } = await core.deploy.provision.check({ serverId });
      const plan = await core.deploy.provision.plan({ serverId, profile });
      expect(plan).toMatchObject({
        riskClass: 'provision',
        context: { tag: 'development', name: 'fresh-web' },
        rung: { rung: 'confirm' },
      });
      expect(plan.modules.map((m) => m.id)).toEqual([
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
      expect(plan.modules.every((m) => (m.state === 'apply') === m.changeSets.length > 0)).toBe(true);
      await expect(
        core.deploy.provision.apply({ planId: plan.planId, hash: 'e'.repeat(64) }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
      const off = answerConfirms(core);
      const { provisionId } = await core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash });
      off();
      expect((await core.deploy.provision.list({ serverId })).runs.map((r) => r.provisionId)).toEqual([
        provisionId,
      ]);
      // Only a detached run resumes: a running one is `notWaiting`, a finished one `alreadyFinished`.
      await expect(core.deploy.provision.resume({ provisionId })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notWaiting' },
      });
      await core.deploy.provision.cancel({ provisionId });
      const run = await reach(core, provisionId, 'cancelled');
      expect(run.modules.some((m) => m.state === 'cancelled')).toBe(true);
      await expect(core.deploy.provision.cancel({ provisionId })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'alreadyFinished' },
      });
      await expect(core.deploy.provision.resume({ provisionId })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'alreadyFinished' },
      });
    },
    { mockOnly: '15.18c' },
  );

  test(
    'refuses a password login, a profile without keys, and a discarded plan',
    async ({ core }) => {
      const password = await saved(core, { name: 'password-web', auth: 'password' });
      const { suggested } = await core.deploy.provision.check({ serverId: password });
      await expect(
        core.deploy.provision.plan({ serverId: password, profile: suggested }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'keyLoginRequired' },
      });
      const serverId = await saved(core);
      const { suggested: profile } = await core.deploy.provision.check({ serverId });
      await expect(
        core.deploy.provision.plan({ serverId, profile: { ...profile, authorizedKeys: [] } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noAuthorizedKeys' } });
      const plan = await core.deploy.provision.plan({ serverId, profile });
      await core.deploy.provision.discard({ planId: plan.planId });
      await expect(
        core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash }),
      ).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'missing' },
      });
    },
    { mockOnly: '15.18c' },
  );

  // Monitor applet design §4.8 (2.60.0): the monitor login, through the profile and as its own change sets.
  test(
    'turns the monitor login on with the profile, as the monitorAccess area’s install',
    async ({ core }) => {
      const serverId = await saved(core);
      const { suggested: profile } = await core.deploy.provision.check({ serverId });
      const off = await core.deploy.provision.plan({ serverId, profile });
      expect(off.modules.find((m) => m.id === 'monitorAccess')?.state).toBe('off');
      const plan = await core.deploy.provision.plan({
        serverId,
        profile: { ...profile, monitorAccess: true },
      });
      const module = plan.modules.find((m) => m.id === 'monitorAccess');
      expect(module?.state).toBe('apply');
      expect(module?.changeSets.map((c) => [c.request, c.riskClass])).toEqual([
        [
          { area: 'monitorAccess', action: 'install', keys: profile.authorizedKeys, sources: [] },
          'provision',
        ],
      ]);
    },
    // The core plans these since WP 16.14 (test/deploy/changes/monitor-access.test.ts, provision/plan.test.ts), but
    // the contract's core reaches no Server.
    { mockOnly: '16.14' },
  );

  test(
    'installs the monitor login, updates its sources, and removes it, each planned first',
    async ({ core }) => {
      const serverId = await saved(core);
      const { suggested: profile } = await core.deploy.provision.check({ serverId });
      await expect(
        core.deploy.changes.plan({ serverId, request: { area: 'monitorAccess', action: 'remove' } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } });
      const install = await core.deploy.changes.plan({
        serverId,
        request: { area: 'monitorAccess', action: 'install', keys: profile.authorizedKeys, sources: [] },
      });
      expect(install.riskClass).toBe('provision');
      expect(install.operations.some((op) => op.kind === 'command' && op.argv[0] === 'visudo')).toBe(true);
      const off = answerConfirms(core);
      const { jobId } = await core.deploy.changes.apply({
        changeSetId: install.changeSetId,
        hash: install.hash,
      });
      off();
      expect(jobId).toBeTruthy();
    },
    // The core plans these since WP 16.14 (test/deploy/changes/monitor-access.test.ts, provision/plan.test.ts), but
    // the contract's core reaches no Server.
    { mockOnly: '16.14' },
  );

  test('refuses a monitorAccess request the contract doesn’t take, on the core’s stub too', async ({
    core,
  }) => {
    const serverId = await saved(core);
    for (const request of [
      { area: 'monitorAccess', action: 'install', keys: [], sources: [] },
      { area: 'monitorAccess', action: 'apply', sources: [{ id: 'shadow', path: '/etc/shadow' }] },
      { area: 'monitorAccess', action: 'remove', user: 'deploy' },
    ])
      await expect(core.deploy.changes.plan({ serverId, request: request as never })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
  });

  test('refuses a provisioning step outside a provisioning plan', async ({ core }) => {
    const serverId = await saved(core);
    await expect(
      core.deploy.changes.plan({ serverId, request: { area: 'provision', step: 'base' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'provisionOnly' } });
  });

  test(
    'turns the firewall on in the same change set as its rules',
    async ({ core }) => {
      const serverId = await saved(core);
      const rule = (port: number, comment: string) =>
        ({ action: 'allow', port, toPort: null, proto: 'tcp', from: 'any', comment }) as const;
      const changes = await core.deploy.changes.plan({
        serverId,
        request: {
          area: 'firewall',
          action: 'apply',
          rules: [rule(22, 'ssh'), rule(80, 'http')],
          enable: true,
        },
      });
      expect(changes.riskClass).toBe('provision');
      const last = changes.operations.at(-1);
      expect(last?.kind === 'command' ? last.argv : null).toEqual(['ufw', '--force', 'enable']);
      expect(changes.warnings).not.toContain('firewallInactive');
    },
    // The core plans this since WP 15.18a (firewall-script.test.ts), but its fake deploy Server answers no ufw read,
    // as for deploy-server's firewall case.
    { mockOnly: '15.14' },
  );
});
