import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import { DeployCiTimelineDataSchema, SshCiKeyLineSchema, type DeployProjectSection } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fingerprintOf } from '#core/applets/deploy/ci/keys';
import { keyLineEnvironment, workflowHeader, workflowPath } from '#core/applets/deploy/ci/render';
import { buildCiScript, buildCiStageScript } from '#core/applets/deploy/runner/script';
import { serverDraft, SECTION, useDeployCore, type DeployTestCore } from '../service/core';

// Deploy Phase 4 plan §3.6 (DEPLOY-43; review focus 6): deploy.ci.* on a core, against the fake Server. A plan shows the
// script (the approved recipe's push-to-deploy script), the key line and the workflow, and holds a new key pair in the
// core's memory only; apply asks the `deploy` rung for that plan's hash, writes the script and the key line in the deploy
// user's own session, and hands the private key to main.copySecret, its only way out, once. No result, record or file
// of the core ever holds it. The workflow is written into the Project folder only by writeWorkflow, for the text the
// user saw, never over a file {brand} didn't write.

const exe = brand.executableName;
const start = useDeployCore();
const dev = (projectId: string) => ({ projectId, environmentKey: 'dev' });
/** Staging's `deploy` rung asks; dev's (development) is `allow`. */
const staging = (projectId: string) => ({ projectId, environmentKey: 'staging' });
const hasSshKeygen = spawnSync('ssh-keygen', ['-?']).error === undefined;

async function ready(
  section: DeployProjectSection = SECTION,
): Promise<DeployTestCore & { projectId: string; serverId: string; root: string }> {
  const t = start();
  const project = await t.project({ deploy: section });
  t.answer(true);
  await t.client.deploy.recipe.approve(dev(project.projectId));
  await t.client.deploy.recipe.approve(staging(project.projectId));
  return Object.assign(t, project);
}

/** Every file under `dir`, read as text. */
const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'latin1'));

describe('a push-to-deploy plan', () => {
  it('shows the approved recipe’s script, the key line and the workflow, and no private key', async () => {
    const t = await ready();
    expect(await t.client.deploy.ci.status(dev(t.projectId))).toMatchObject({
      state: 'none',
      fingerprint: null,
      keyPlace: null,
      workflow: { path: workflowPath('github', 'dev'), state: 'absent' },
      ciVariable: `${exe.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_DEPLOY_KEY`,
      problems: [],
    });
    // The status shows the workflow text its hash covers (2.41.0, the review of #418).
    const { workflow } = await t.client.deploy.ci.status(dev(t.projectId));
    expect(workflow.text.split('\n')[0]).toBe(workflowHeader('dev'));
    expect(createHash('sha256').update(workflow.text, 'utf8').digest('hex')).toBe(workflow.hash);
    const plan = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    expect(plan.workflow?.text).toBe(workflow.text);
    expect(plan).toMatchObject({
      action: 'install',
      keyPlace: 'home',
      riskClass: 'deploy',
      warnings: ['deployUserSudo'],
    });
    expect(SshCiKeyLineSchema.safeParse(plan.keyLine).success).toBe(true);
    expect(keyLineEnvironment(plan.keyLine!)).toBe('dev');
    expect(plan.keyLine).toContain(`command="/home/deploy/.${exe}/ci/deploy-dev.sh"`);
    expect(plan.fingerprint).toBe(fingerprintOf(plan.keyLine!.split(' ')[2]!));
    const { strategy, repository, ...recipe } = SECTION.recipe;
    void strategy;
    expect(plan.script).toBe(
      buildCiScript({
        path: '/var/www/app-dev',
        environmentKey: 'dev',
        branch: 'main',
        recipe: { php: null, ...recipe, repository: repository! } as never,
      }),
    );
    expect(plan.workflow?.text.split('\n')[0]).toBe(workflowHeader('dev'));
    expect(plan.workflow?.text).toContain('branches: ["main"]');
    expect(JSON.stringify(plan)).not.toMatch(/PRIVATE KEY/);
    expect(t.secrets).toEqual([]);
  });

  it('refuses a jump host saved by its ssh config name alone, a branch the workflow can’t name, and a recipe nobody approved', async () => {
    const t = await ready();
    await t.client.servers.update({
      id: t.serverId,
      draft: serverDraft({
        jumpHosts: [{ alias: 'bastion', host: null, port: null, user: null, auth: 'agent', keyFile: null }],
      }),
    });
    expect((await t.client.deploy.ci.status(dev(t.projectId))).problems).toEqual(['ciNeedsDirectSsh']);
    await expect(t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'ciNeedsDirectSsh' },
    });

    const branchy = await ready({
      ...SECTION,
      environments: { ...SECTION.environments, dev: { path: '/var/www/app-dev', branch: 'feature,x' } },
    });
    await expect(
      branchy.client.deploy.ci.plan({ ...dev(branchy.projectId), action: 'install' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field: 'branch' } });

    const unapproved = start();
    const project = await unapproved.project();
    await expect(
      unapproved.client.deploy.ci.plan({ ...dev(project.projectId), action: 'install' }),
    ).rejects.toMatchObject({ data: { reason: 'recipeNotApproved' } });
  });

  it('needs the releases strategy, fetched on the Server', async () => {
    const t = await ready({
      ...SECTION,
      recipe: { ...SECTION.recipe, strategy: 'script', steps: ['git pull'] },
    });
    await expect(t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' })).rejects.toMatchObject({
      data: { reason: 'noReleases' },
    });
  });

  // 2.69.0 (brief 2026-11-14, B3): every Server, one key for all, deployed stage by stage as the app deploys them.
  it('plans every Server of the environment, the migrate one first and alone migrating, and installs it on each', async () => {
    const t = await ready();
    const { id: secondId } = await t.client.servers.create({
      draft: serverDraft({ name: 'web-2', host: 'web-2.example.com' }),
    });
    await t.client.projects.link({
      projectId: t.projectId,
      environmentKey: 'dev',
      applet: 'shared',
      kind: 'server',
      targetId: secondId,
    });
    const servers = [{ host: 'web-1.example.com', migrate: true }, { host: 'web-2.example.com' }];
    await t.client.deploy.recipe.save({
      projectId: t.projectId,
      section: {
        ...SECTION,
        environments: { ...SECTION.environments, dev: { ...SECTION.environments['dev']!, servers } },
      },
    });
    await t.client.deploy.recipe.approve(dev(t.projectId));
    const plan = await t.client.deploy.ci.plan({
      ...dev(t.projectId),
      action: 'install',
      provider: 'gitlab',
    });
    expect(plan.servers.map((s) => [s.serverId, s.migrate])).toEqual([
      [t.serverId, true],
      [secondId, false],
    ]);
    expect(plan).toMatchObject({
      serverId: t.serverId,
      keyLine: plan.servers[0]!.keyLine,
      provider: 'gitlab',
    });
    const { strategy, repository, ...recipe } = SECTION.recipe;
    void strategy;
    const input = {
      path: '/var/www/app-dev',
      environmentKey: 'dev',
      branch: 'main',
      recipe: { php: null, ...recipe, repository: repository! } as never,
    };
    expect(plan.servers.map((s) => s.script)).toEqual([
      buildCiStageScript({ ...input, migrate: true }),
      buildCiStageScript({ ...input, migrate: false }),
    ]);
    expect(plan.workflow).toMatchObject({ path: workflowPath('gitlab', 'dev') });
    expect(plan.workflow!.text).toContain('all prepare || fail');
    // One key for both: the same blob on each line.
    expect(new Set(plan.servers.map((s) => s.keyLine!.split(' ')[2]))).toHaveProperty('size', 1);
    await t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    for (const [serverId, line] of [
      [t.serverId, plan.servers[0]!.keyLine],
      [secondId, plan.servers[1]!.keyLine],
    ])
      expect(t.server.ci(serverId!).keys).toEqual([line]);
    const status = await t.client.deploy.ci.status({ ...dev(t.projectId), provider: 'gitlab' });
    expect(status.servers.map((s) => s.state)).toEqual(['installed', 'installed']);
    const { events } = await t.client.timeline.list({ projectId: t.projectId, filter: { kind: 'ciKey' } });
    expect(events.map((e) => e.targetRef).sort()).toEqual([t.serverId, secondId].sort());
    expect(
      await t.client.deploy.ci.writeWorkflow({
        ...dev(t.projectId),
        provider: 'gitlab',
        hash: status.workflow.hash,
      }),
    ).toEqual({ path: workflowPath('gitlab', 'dev') });
    expect(readFileSync(path.join(t.root, workflowPath('gitlab', 'dev')), 'utf8')).toBe(status.workflow.text);
  });

  it('gives a jump host’s login a line that only opens a tunnel, written in its own session, and pins its key', async () => {
    const t = await ready();
    const bastion = {
      alias: null,
      host: 'bastion.example.com',
      port: 2222,
      user: 'ops',
      auth: 'agent' as const,
    };
    await t.client.servers.update({
      id: t.serverId,
      draft: serverDraft({ jumpHosts: [{ ...bastion, keyFile: null }] }),
    });
    expect((await t.client.deploy.ci.status(dev(t.projectId))).problems).toEqual([]);
    const plan = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    const blob = plan.keyLine!.split(' ')[2];
    expect(plan.jumps).toEqual([
      {
        host: 'bastion.example.com',
        port: 2222,
        user: 'ops',
        keyPlace: 'jump',
        keyLine:
          'restrict,port-forwarding,permitopen="web-1.example.com:22",command="/bin/false" ' +
          `ssh-ed25519 ${blob} ${exe}-cijump-dev`,
      },
    ]);
    expect(plan.workflow!.text).toContain(`-J 'ops@bastion.example.com:2222'`);
    expect(plan.workflow!.text).toContain(`'[bastion.example.com]:2222 `);
    await t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    expect(t.server.ci(`${t.serverId}~hop0`).keys).toEqual([plan.jumps[0]!.keyLine]);
    expect(t.server.ci(t.serverId).keys).toEqual([plan.keyLine]);
    expect((await t.client.deploy.ci.status(dev(t.projectId))).jumps).toMatchObject([
      { host: 'bastion.example.com', state: 'installed', keyPlace: 'jump' },
    ]);
    const revoke = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'revoke' });
    expect(revoke.jumps).toMatchObject([{ keyLine: null }]);
    await t.client.deploy.ci.apply({ planId: revoke.planId, hash: revoke.hash });
    expect(t.server.ci(`${t.serverId}~hop0`).keys).toEqual([]);
  });

  it('rotates and revokes only what is installed', async () => {
    const t = await ready();
    for (const action of ['rotate', 'revoke'] as const)
      await expect(t.client.deploy.ci.plan({ ...dev(t.projectId), action })).rejects.toMatchObject({
        data: { reason: 'ciNotInstalled' },
      });
  });
});

describe('applying it', () => {
  it('asks the deploy rung, writes the script and the line, and hands the private key only to main.copySecret', async () => {
    const t = await ready();
    const plan = await t.client.deploy.ci.plan({ ...staging(t.projectId), action: 'install' });
    const asked = t.prompts.length;
    const applied = await t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    expect(applied).toEqual({ fingerprint: plan.fingerprint, copied: true, jobId: null });
    expect(t.prompts.length).toBeGreaterThan(asked);
    expect(t.server.ci(t.serverId).keys).toEqual([plan.keyLine]);
    expect(t.server.ci(t.serverId).scripts.get('staging')).toBe(plan.script);
    // The private key went to main once, and nowhere else: not a result, not the store, not a file of the core's.
    expect(t.secrets).toHaveLength(1);
    const [secret] = t.secrets as [string];
    expect(secret.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----\n')).toBe(true);
    for (const text of [...filesUnder(t.files.dataDir), readFileSync(t.files.database, 'latin1')])
      expect(text.includes('OPENSSH PRIVATE KEY')).toBe(false);
    expect(JSON.stringify(t.events)).not.toContain('OPENSSH PRIVATE KEY');
    if (hasSshKeygen) {
      const file = path.join(t.files.dataDir, '..', `${path.basename(t.files.dataDir)}-id`);
      writeFileSync(file, secret, { mode: 0o600 });
      const derived = execFileSync('ssh-keygen', ['-y', '-f', file], { encoding: 'utf8' }).split(' ');
      expect(plan.keyLine).toContain(`${derived[0]} ${derived[1]?.trim()}`);
    }
    expect(await t.client.deploy.ci.status(staging(t.projectId))).toMatchObject({
      state: 'installed',
      fingerprint: plan.fingerprint,
      keyPlace: 'home',
    });
    // A plan applies once.
    await expect(t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
  });

  it('applies only the plan the user saw, and nothing after a decline', async () => {
    const t = await ready();
    const plan = await t.client.deploy.ci.plan({ ...staging(t.projectId), action: 'install' });
    await expect(
      t.client.deploy.ci.apply({ planId: plan.planId, hash: 'f'.repeat(64) }),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    t.answer(false);
    await expect(t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash })).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    expect(t.server.ci(t.serverId).keys).toEqual([]);
    expect(t.secrets).toEqual([]);
    // Declined, the plan is still the one to approve; discarded, it is gone.
    expect(await t.client.deploy.ci.discard({ planId: plan.planId })).toBeNull();
    t.answer(true);
    await expect(t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash })).rejects.toMatchObject({
      data: { reason: 'missing' },
    });
  });

  it('rotates to a new key, revokes it, and says stale once the recipe changes', async () => {
    const t = await ready();
    const install = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    await t.client.deploy.ci.apply({ planId: install.planId, hash: install.hash });
    const rotate = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'rotate' });
    expect(rotate.fingerprint).not.toBe(install.fingerprint);
    await t.client.deploy.ci.apply({ planId: rotate.planId, hash: rotate.hash });
    expect(t.server.ci(t.serverId).keys).toEqual([rotate.keyLine]);
    expect(t.secrets).toHaveLength(2);

    await t.client.deploy.recipe.save({
      projectId: t.projectId,
      section: { ...SECTION, recipe: { ...SECTION.recipe, build: ['composer install --no-dev'] } },
    });
    expect((await t.client.deploy.ci.status(dev(t.projectId))).state).toBe('stale');

    const revoke = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'revoke' });
    expect(revoke).toMatchObject({ script: null, keyLine: null, fingerprint: null, workflow: null });
    expect(await t.client.deploy.ci.apply({ planId: revoke.planId, hash: revoke.hash })).toEqual({
      fingerprint: null,
      copied: false,
      jobId: null,
    });
    expect(t.server.ci(t.serverId).keys).toEqual([]);
    expect(t.secrets).toHaveLength(2);
    expect((await t.client.deploy.ci.status(dev(t.projectId))).state).toBe('none');
    // Each change is on the timeline with its public fingerprint, the revoked key's for revoke (2.41.0).
    const { events } = await t.client.timeline.list({ projectId: t.projectId, filter: { kind: 'ciKey' } });
    expect(events.map((event) => [event.environmentKey, event.outcome, event.rung])).toEqual(
      [revoke, rotate, install].map((plan) => ['dev', 'ok', plan.rung.rung]),
    );
    expect(events.map((event) => DeployCiTimelineDataSchema.parse(event.data))).toEqual([
      { serverId: t.serverId, action: 'revoke', fingerprint: rotate.fingerprint },
      { serverId: t.serverId, action: 'rotate', fingerprint: rotate.fingerprint },
      { serverId: t.serverId, action: 'install', fingerprint: install.fingerprint },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE KEY|ssh-ed25519|command=/);
  });
});

describe('a key line someone changed', () => {
  it('reads as stale, never none, and revoke takes it away', async () => {
    const t = await ready();
    const plan = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    await t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    const fake = t.server.ci(t.serverId);
    // Widened: the pty and port forwarding allowed again.
    fake.keys = fake.keys.map((line) => line.replace('no-port-forwarding,', '').replace(',no-pty', ''));
    expect(await t.client.deploy.ci.status(dev(t.projectId))).toMatchObject({
      state: 'stale',
      fingerprint: plan.fingerprint,
    });
    const revoke = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'revoke' });
    await t.client.deploy.ci.apply({ planId: revoke.planId, hash: revoke.hash });
    expect(fake.keys).toEqual([]);
    expect((await t.client.deploy.ci.status(dev(t.projectId))).state).toBe('none');
    const { events } = await t.client.timeline.list({ projectId: t.projectId, filter: { kind: 'ciKey' } });
    expect(events[0]?.data).toEqual({
      serverId: t.serverId,
      action: 'revoke',
      fingerprint: plan.fingerprint,
    });
  });

  it('reads two lines for the environment as stale', async () => {
    const t = await ready();
    const plan = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    await t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    const fake = t.server.ci(t.serverId);
    fake.keys = [...fake.keys, ...fake.keys];
    expect((await t.client.deploy.ci.status(dev(t.projectId))).state).toBe('stale');
  });
});

describe('the private key in memory', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('goes at the plan’s expiry: a plan whose key is gone never applies', async () => {
    const t = await ready();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const plan = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    vi.advanceTimersByTime(15 * 60_000 + 1);
    vi.useRealTimers();
    // The clock the core reads still says the plan is current; the key is gone all the same.
    await expect(t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'expired' },
    });
    expect(t.server.ci(t.serverId).keys).toEqual([]);
    expect(t.secrets).toEqual([]);
  });
});

describe('the workflow file', () => {
  it('is written only once the key is on the Server, for the text the user saw, and never over another file', async () => {
    const t = await ready();
    const file = path.join(t.root, workflowPath('github', 'dev'));
    const before = await t.client.deploy.ci.status(dev(t.projectId));
    await expect(
      t.client.deploy.ci.writeWorkflow({ ...dev(t.projectId), hash: before.workflow.hash }),
    ).rejects.toMatchObject({ data: { reason: 'ciNotInstalled' } });
    const plan = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    await t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    expect(existsSync(file)).toBe(false);
    await expect(
      t.client.deploy.ci.writeWorkflow({ ...dev(t.projectId), hash: 'f'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
    expect(
      await t.client.deploy.ci.writeWorkflow({ ...dev(t.projectId), hash: plan.workflow!.hash }),
    ).toEqual({
      path: workflowPath('github', 'dev'),
    });
    expect(readFileSync(file, 'utf8')).toBe(plan.workflow?.text);
    expect((await t.client.deploy.ci.status(dev(t.projectId))).workflow.state).toBe('ours');
    // Ours, edited: stale, and written over.
    writeFileSync(file, `${plan.workflow!.text}# edited\n`);
    expect((await t.client.deploy.ci.status(dev(t.projectId))).workflow.state).toBe('stale');
    await t.client.deploy.ci.writeWorkflow({ ...dev(t.projectId), hash: plan.workflow!.hash });
    expect(readFileSync(file, 'utf8')).toBe(plan.workflow?.text);
    // Someone else's file at that path stays as it is.
    writeFileSync(file, 'name: theirs\n');
    expect((await t.client.deploy.ci.status(dev(t.projectId))).workflow.state).toBe('foreign');
    await expect(
      t.client.deploy.ci.writeWorkflow({ ...dev(t.projectId), hash: plan.workflow!.hash }),
    ).rejects.toMatchObject({ data: { reason: 'workflowForeign' } });
    expect(readFileSync(file, 'utf8')).toBe('name: theirs\n');
    expect(statSync(file).isFile()).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('writes through no link out of the Project folder', async () => {
    const t = await ready();
    const plan = await t.client.deploy.ci.plan({ ...dev(t.projectId), action: 'install' });
    await t.client.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    const outside = path.join(t.files.dataDir, 'outside');
    mkdirSync(outside);
    const { symlinkSync } = await import('node:fs');
    symlinkSync(outside, path.join(t.root, '.github'));
    await expect(
      t.client.deploy.ci.writeWorkflow({ ...dev(t.projectId), hash: plan.workflow!.hash }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(readdirSync(outside)).toEqual([]);
  });
});
