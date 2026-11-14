import { brand } from '@suite/brand';
import {
  ProvisionTimelineDataSchema,
  type CoreEvents,
  type ProvisionProfile,
  type ProvisionRun,
  type ProvisionRunState,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { revertedError } from '#mock-core/applets/deploy/provision-run';
import { setup } from '../helpers';
import { confirmAll } from './helpers';

// Provisioning in the mock (deploy Phase 3 plan §3, §5.4): the deploy scenario's fresh-1 (nothing installed),
// half-1 (set up by hand), old-1 (Ubuntu 22.04) and lockout-1 (its `user` guard never sees a fresh session).

const FRESH = SAVED_SERVER_IDS.fresh1;
const HALF = SAVED_SERVER_IDS.half1;
const OLD = SAVED_SERVER_IDS.old1;
const LOCKOUT = SAVED_SERVER_IDS.lockout1;

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
  teardown = opened.close;
  return opened;
}

async function reach(core: CoreClient, provisionId: string, state: ProvisionRunState): Promise<ProvisionRun> {
  const started = Date.now();
  for (;;) {
    const run = await core.deploy.provision.get({ provisionId });
    if (run.state === state) return run;
    if (Date.now() - started > 8000)
      throw new Error(`Provisioning ${provisionId} is ${run.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The check's suggestion: what the form starts from. */
async function suggested(core: CoreClient, serverId: string): Promise<ProvisionProfile> {
  return (await core.deploy.provision.check({ serverId })).suggested;
}

describe('the check', () => {
  it('reads a fresh server: every precondition, the login’s keys by fingerprint, and a suggestion', async () => {
    const { core } = open();
    const check = await core.deploy.provision.check({ serverId: FRESH });
    expect(check.preconditions.map((p) => [p.id, p.status])).toEqual([
      ['os', 'ok'],
      ['systemd', 'ok'],
      ['apt', 'ok'],
      ['privilege', 'ok'],
      ['login', 'ok'],
    ]);
    expect(check.profile).toBeNull();
    // A key with options isn't offered: copying it without them would widen it.
    // The third line is the first key again, with another comment: listed, but suggested once (review of #315).
    expect(check.loginKeys.map((k) => [k.offered, k.line === null])).toEqual([
      [true, false],
      [false, true],
      [true, false],
    ]);
    expect(check.loginKeys[2]!.fingerprint).toBe(check.loginKeys[0]!.fingerprint);
    expect(check.loginKeys.every((k) => /^SHA256:[A-Za-z0-9+/]{43}$/.test(k.fingerprint))).toBe(true);
    expect(check.suggested).toMatchObject({ deployUser: 'deploy', rootLogin: 'keys', timezone: 'UTC' });
    expect(check.suggested.authorizedKeys).toEqual([check.loginKeys[0]!.line]);
  });

  it('suggests turning root login off when the provisioning login isn’t root (Q2)', async () => {
    const { core } = open();
    expect((await suggested(core, LOCKOUT)).rootLogin).toBe('no'); // lockout-1 logs in as ubuntu
    expect((await suggested(core, FRESH)).rootLogin).toBe('keys');
  });

  it('names what an old release fails, and refuses to plan on it', async () => {
    const { core } = open();
    const check = await core.deploy.provision.check({ serverId: OLD });
    expect(check.preconditions.find((p) => p.id === 'os')).toMatchObject({ status: 'fail' });
    await expect(
      core.deploy.provision.plan({ serverId: OLD, profile: check.suggested }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedOs' } });
  });
});

describe('the plan', () => {
  it('lists every module of a fresh server with its change sets, at the provision rung', async () => {
    const { core } = open();
    const profile = await suggested(core, FRESH);
    const plan = await core.deploy.provision.plan({ serverId: FRESH, profile });
    expect(plan.modules.map((m) => [m.id, m.state])).toEqual([
      ['base', 'apply'],
      ['user', 'apply'],
      ['ssh', 'apply'],
      ['swap', 'apply'],
      ['time', 'done'],
      ['firewall', 'apply'],
      ['nginx', 'apply'],
      ['php', 'apply'],
      ['composer', 'apply'],
      ['node', 'apply'],
      ['database', 'off'],
      ['redis', 'off'],
      ['supervisor', 'apply'],
      ['certbot', 'apply'],
      ['unattendedUpgrades', 'apply'],
      ['fail2ban', 'off'],
      ['monitorAccess', 'off'],
      ['profile', 'apply'],
    ]);
    expect(plan).toMatchObject({ riskClass: 'provision', context: { tag: 'staging', name: 'fresh-1' } });
    expect(plan.rung.rung).toBe('confirm');
    expect(plan.warnings).toEqual(expect.arrayContaining(['passwordLoginOff', 'rootKeyLoginStays']));
    const user = plan.modules.find((m) => m.id === 'user')!.changeSets[0]!;
    expect(user.request).toEqual({
      area: 'provision',
      step: 'user',
      user: 'deploy',
      keys: profile.authorizedKeys,
    });
    const files = user.operations.flatMap((op) => (op.kind === 'file' ? [op.path] : []));
    expect(files).toEqual([
      `/etc/ssh/${brand.executableName}-keys/deploy`,
      `/etc/ssh/sshd_config.d/00-${brand.executableName}-keys.conf`,
    ]);
    expect(plan.modules.find((m) => m.id === 'node')!.changeSets.map((c) => c.request)).toEqual([
      { area: 'provision', step: 'nodeSource', major: 24 },
      { area: 'provision', step: 'node', source: 'nodesource', major: 24 },
    ]);
    const firewall = plan.modules.find((m) => m.id === 'firewall')!.changeSets[0]!;
    expect(firewall.request).toMatchObject({ area: 'firewall', action: 'apply', enable: true });
    expect(plan.serverReaches).toEqual(expect.arrayContaining(['getcomposer.org', 'composer.github.io']));
  });

  it('refuses a profile the Server can’t take', async () => {
    const { core } = open();
    const profile = await suggested(core, FRESH);
    const refused: [Partial<ProvisionProfile>, string][] = [
      [{ authorizedKeys: [] }, 'noAuthorizedKeys'],
      [{ rootLogin: 'no' }, 'rootLoginInUse'], // fresh-1's provisioning login is root
      [{ timezone: 'Mars/Olympus_Mons' }, 'timezoneUnknown'],
    ];
    for (const [patch, reason] of refused)
      await expect(
        core.deploy.provision.plan({ serverId: FRESH, profile: { ...profile, ...patch } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason } });
  });

  it('adopts a server set up by hand: what is there is done, and what it overwrites is said', async () => {
    const { core } = open();
    const plan = await core.deploy.provision.plan({ serverId: HALF, profile: await suggested(core, HALF) });
    const state = (id: string) => plan.modules.find((m) => m.id === id)?.state;
    expect([state('swap'), state('nginx'), state('php')]).toEqual(['done', 'done', 'done']);
    expect(plan.warnings).toContain('deployUserSudo');
    expect(plan.rung.rung).toBe('typed'); // half-1 is tagged production
    const upgrades = plan.modules.find((m) => m.id === 'unattendedUpgrades')!.changeSets[0]!;
    expect(upgrades.warnings).toContain('foreignFile');
  });

  it('refuses a provisioning step through deploy.changes.plan: only deploy.provision.plan plans those', async () => {
    const { core } = open();
    await expect(
      core.deploy.changes.plan({ serverId: FRESH, request: { area: 'provision', step: 'base' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'provisionOnly' } });
  });

  it('discards a plan, which then can’t be applied', async () => {
    const { core } = open();
    const plan = await core.deploy.provision.plan({ serverId: FRESH, profile: await suggested(core, FRESH) });
    await core.deploy.provision.discard({ planId: plan.planId });
    await expect(core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash })).rejects.toMatchObject(
      {
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'missing' },
      },
    );
  });
});

describe('the run', () => {
  it('applies the modules one job at a time, after one approval; a re-run has nothing to do', async () => {
    const { core } = open();
    const profile = await suggested(core, FRESH);
    const plan = await core.deploy.provision.plan({ serverId: FRESH, profile });
    await expect(
      core.deploy.provision.apply({ planId: plan.planId, hash: 'e'.repeat(64) }),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    const changes: CoreEvents['deploy.provision.changed'][] = [];
    const offChanged = core.on('deploy.provision.changed', (event) => changes.push(event));
    const { off, seen } = confirmAll(core);
    const { provisionId } = await core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash });
    expect(seen.filter((p) => p.kind === 'confirm')).toHaveLength(1);
    await expect(core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash })).rejects.toMatchObject(
      {
        code: 'PREVIEW_REQUIRED',
      },
    );
    const run = await reach(core, provisionId, 'succeeded');
    off();
    offChanged();
    expect(run.modules.find((m) => m.id === 'time')).toEqual({ id: 'time', state: 'done', jobIds: [] });
    expect(run.modules.find((m) => m.id === 'node')).toMatchObject({ state: 'succeeded' });
    expect(run.modules.find((m) => m.id === 'node')!.jobIds).toHaveLength(2);
    const job = await core.deploy.jobs.get({ jobId: run.modules.find((m) => m.id === 'user')!.jobIds[0]! });
    expect(job.steps.map((s) => s.id)).toContain('guard');
    expect(changes.at(-1)?.run).toMatchObject({ provisionId, state: 'succeeded', currentModule: null });
    expect((await core.deploy.provision.list({ serverId: FRESH })).runs.map((r) => r.provisionId)).toEqual([
      provisionId,
    ]);

    const again = await core.deploy.provision.check({ serverId: FRESH });
    expect(again.profile).toEqual(profile);
    const replan = await core.deploy.provision.plan({ serverId: FRESH, profile });
    expect(replan.modules.every((m) => m.state !== 'apply')).toBe(true);
  });

  it('stops when no fresh session gets through after an sshd change: reverted, and nothing after it runs', async () => {
    const { core } = open();
    const plan = await core.deploy.provision.plan({
      serverId: LOCKOUT,
      profile: await suggested(core, LOCKOUT),
    });
    const { off } = confirmAll(core);
    const { provisionId } = await core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash });
    const run = await reach(core, provisionId, 'failed');
    off();
    expect(run).toMatchObject({ failedModule: 'user', error: { data: { reason: 'sshReverted' } } });
    const state = (id: string) => run.modules.find((m) => m.id === id)?.state;
    expect([state('base'), state('user'), state('ssh'), state('nginx')]).toEqual([
      'succeeded',
      'reverted',
      'stopped',
      'stopped',
    ]);
  });

  it('reads a detached run without continuing it; only resume does, planning what is left again', async () => {
    const { core } = open();
    // The scenario's half-1 has a run this core lost after its first module.
    const [seeded] = (await core.deploy.provision.list({ serverId: HALF })).runs;
    expect(seeded).toMatchObject({ state: 'detached', currentModule: null });
    const { provisionId } = seeded!;
    const jobs = (await core.deploy.jobs.list({ serverId: HALF })).jobs.length;
    for (let n = 0; n < 2; n += 1)
      expect((await core.deploy.provision.get({ provisionId })).state).toBe('detached');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await core.deploy.jobs.list({ serverId: HALF })).jobs).toHaveLength(jobs); // a read starts no job
    const resumed = await core.deploy.provision.resume({ provisionId });
    expect(resumed.state).toBe('running');
    await expect(core.deploy.provision.resume({ provisionId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notWaiting' },
    });
    const run = await reach(core, provisionId, 'succeeded');
    const state = (id: string) => run.modules.find((m) => m.id === id)?.state;
    expect([state('base'), state('swap'), state('nginx'), state('user')]).toEqual([
      'succeeded',
      'done',
      'skipped', // installed by hand since the run was planned
      'succeeded',
    ]);
    await expect(core.deploy.provision.resume({ provisionId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'alreadyFinished' },
    });
  });

  it('says which guard reverted: sshd’s or the firewall’s', () => {
    const job = (area: 'provision' | 'firewall') =>
      ({ changeSet: { request: area === 'firewall' ? { area } : { area, step: 'ssh' } } }) as never;
    expect(revertedError('ssh', job('provision')).data).toEqual({ reason: 'sshReverted' });
    expect(revertedError('firewall', job('firewall')).data).toEqual({ reason: 'firewallReverted' });
  });

  it('cancels a run, and refuses a second one for the same Server while it runs', async () => {
    const { core } = open();
    const profile = await suggested(core, FRESH);
    const first = await core.deploy.provision.plan({ serverId: FRESH, profile });
    const second = await core.deploy.provision.plan({ serverId: FRESH, profile });
    const { off } = confirmAll(core);
    const { provisionId } = await core.deploy.provision.apply({ planId: first.planId, hash: first.hash });
    await expect(
      core.deploy.provision.apply({ planId: second.planId, hash: second.hash }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'provisionRunning' },
    });
    await core.deploy.provision.cancel({ provisionId });
    const run = await reach(core, provisionId, 'cancelled');
    off();
    expect(run.modules.some((m) => m.state === 'cancelled')).toBe(true);
    await expect(core.deploy.provision.cancel({ provisionId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'alreadyFinished' },
    });
  });

  it('records a run started from a Project in its timeline, and refuses a context not linked to the Server', async () => {
    const { core } = open();
    const staging = { projectId: PROJECT_IDS.shop, environmentKey: 'staging' };
    await expect(
      core.deploy.provision.plan({
        serverId: FRESH,
        profile: await suggested(core, FRESH),
        context: staging,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });
    const serverId = SAVED_SERVER_IDS.shopStaging;
    const plan = await core.deploy.provision.plan({
      serverId,
      profile: await suggested(core, serverId),
      context: staging,
    });
    expect(plan.context).toEqual(staging);
    const { off } = confirmAll(core);
    const { provisionId } = await core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash });
    await reach(core, provisionId, 'succeeded');
    off();
    const { events } = await core.timeline.list({
      projectId: PROJECT_IDS.shop,
      filter: { applet: 'deploy', kind: 'provision' },
    });
    expect(events.map((e) => [e.targetRef, e.outcome])).toEqual([
      [provisionId, 'ok'],
      [provisionId, null],
    ]);
    expect(ProvisionTimelineDataSchema.parse(events[0]!.data)).toMatchObject({
      provisionId,
      outcome: 'succeeded',
    });
  });
});
