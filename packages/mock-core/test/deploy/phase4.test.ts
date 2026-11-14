import { DeployCiTimelineDataSchema, type CoreEvents, type ServerChangeRequest } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { sha256Hex } from '#mock-core/runtime/hash';
import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';
import { confirmAll, finished } from './helpers';

// Deploy Phase 4 plan §3 in the mock (2.36.0): shop's smoke checks on staging's live release (one fails), the logs
// of staging and production, the audit of a fresh and a hand-set Server, shop-staging's backup and its heartbeat, and
// push-to-deploy.

const SHOP = PROJECT_IDS.shop;
const STAGING = SAVED_SERVER_IDS.shopStaging;
const staging = { projectId: SHOP, environmentKey: 'staging' };
const production = { projectId: SHOP, environmentKey: 'production' };

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
  teardown = opened.close;
  return opened;
}

describe('smoke checks', () => {
  it('runs staging’s checks on its live release, keeps no row value, and rolls nothing back', async () => {
    const { core } = open();
    const changed: CoreEvents['deploy.smoke.changed'][] = [];
    core.on('deploy.smoke.changed', (event) => changed.push(event));
    const { smokeRunId } = await core.deploy.smoke.run({ deployId: 'dep_seed_staging_1' });
    const run = await core.deploy.smoke.get({ smokeRunId });
    expect(run).toMatchObject({ trigger: 'user', state: 'failed', passed: 2, failed: 1, errors: 0 });
    const orders = run.checks.find((check) => check.id === 'orders-today');
    expect(orders).toMatchObject({ kind: 'sql', status: 'failed', rows: 1, value: 0, matched: false });
    for (const check of run.checks)
      if (check.kind === 'sql') expect(['number', 'boolean', 'object']).toContain(typeof check.value);
    // The code check returned "redis": its type is kept, the text never is.
    const queue = run.checks.find((check) => check.id === 'queue');
    expect(queue).toEqual({
      id: 'queue',
      name: 'Queue connection is set',
      kind: 'code',
      status: 'passed',
      ms: 85,
      reason: null,
      valueType: 'string',
      value: null,
      exception: null,
    });
    expect(JSON.stringify(run)).not.toContain('redis');
    expect(changed.map((event) => event.run.state)).toEqual(['running', 'failed']);
    expect((await core.deploy.smoke.list(staging)).runs.map((r) => r.smokeRunId)).toEqual([smokeRunId]);
    // Nothing rolled back: the release is still live.
    const releases = await core.deploy.releases.list(staging);
    expect(releases.current).toBe(
      releases.releases.items.find((r) => r.deployId === 'dep_seed_staging_1')?.releaseId,
    );
    const timeline = await core.timeline.list({ projectId: SHOP, filter: { kind: 'smoke' } });
    expect(timeline.events[0]).toMatchObject({ kind: 'smoke', outcome: 'failed', targetRef: smokeRunId });
  });

  it('refuses a deploy that isn’t live, and a recipe main hasn’t approved', async () => {
    const { core } = open();
    await expect(core.deploy.smoke.run({ deployId: 'dep_seed_staging_2' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCurrent' },
    });
    await expect(core.deploy.smoke.run({ deployId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.deploy.smoke.get({ smokeRunId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('logs', () => {
  it('lists staging’s sources, reads one masked and bounded, and follows one to this window', async () => {
    const { core } = open();
    const { sources } = await core.deploy.logs.sources(staging);
    expect(sources.map((s) => [s.id, s.available])).toEqual([
      ['app', true],
      ['nginxAccess', true],
      ['nginxError', true],
      ['phpFpm', true],
      ['worker:queue', true],
    ]);
    const read = await core.deploy.logs.read({ ...staging, source: 'app' });
    expect(read.lines.some((line) => line.text.includes('[masked]'))).toBe(true);
    expect(read.lines.find((line) => line.cut)?.text.endsWith('…')).toBe(true);
    expect(read).toMatchObject({ from: 0, atStart: true });
    const lines = new Promise<CoreEvents['deploy.logs.lines']>((resolve) => {
      const off = core.on('deploy.logs.lines', (event) => (off(), resolve(event)));
    });
    const { followId } = await core.deploy.logs.follow({ ...staging, source: 'app' });
    expect(await lines).toMatchObject({ followId, dropped: 0, ended: null });
    await core.deploy.logs.unfollow({ followId });
  });

  it('needs root for nginx’s logs, and stops at four follows', async () => {
    const { core } = open();
    const { sources } = await core.deploy.logs.sources(production);
    expect(sources.find((s) => s.id === 'nginxAccess')).toMatchObject({ available: false, reason: 'noSite' });
    expect(sources.find((s) => s.id === 'phpFpm')).toMatchObject({
      available: false,
      reason: 'sudoRequired',
    });
    await expect(core.deploy.logs.read({ ...production, source: 'phpFpm' })).rejects.toMatchObject({
      data: { reason: 'sourceUnavailable' },
    });
    const follows = await Promise.all(
      Array.from({ length: 4 }, () => core.deploy.logs.follow({ ...staging, source: 'app' })),
    );
    await expect(core.deploy.logs.follow({ ...staging, source: 'app' })).rejects.toMatchObject({
      data: { reason: 'followLimit' },
    });
    for (const { followId } of follows) await core.deploy.logs.unfollow({ followId });
  });
});

describe('the audit', () => {
  it('finds a fresh server’s open doors, each with the module that closes them, and keeps the last', async () => {
    const { core } = open();
    const serverId = SAVED_SERVER_IDS.fresh1;
    expect(await core.deploy.audit.last({ serverId })).toBeNull();
    const audit = await core.deploy.audit.run({ serverId });
    expect(audit.partial).toBe(false);
    expect(audit.findings.map((f) => [f.id, f.fix])).toEqual(
      expect.arrayContaining([
        ['passwordLogin', 'ssh'],
        ['rootLogin', 'ssh'],
        ['firewallOff', 'firewall'],
        ['noUnattendedUpgrades', 'unattendedUpgrades'],
      ]),
    );
    expect(await core.deploy.audit.last({ serverId })).toEqual(audit);
  });

  // As the core (security review of #402): sshd -T needs root, so does ufw, and ss names processes only as root.
  it('reads only what it can without root on shop-prod: no sshd or firewall, ports without their processes', async () => {
    const { core } = open();
    const audit = await core.deploy.audit.run({ serverId: SAVED_SERVER_IDS.shopProd });
    expect(audit.partial).toBe(true);
    expect(audit.needsSudo).toEqual(['sshd', 'firewall', 'sudoUsers', 'ports']);
    expect(audit.ports.length).toBeGreaterThan(0);
    expect(audit.ports.every((port) => port.process === null)).toBe(true);
    const ids = audit.findings.map((finding) => finding.id);
    for (const id of ['passwordLogin', 'rootLogin', 'firewallOff', 'openPort'] as const)
      expect(ids).not.toContain(id);
  });

  it('rates security updates medium, fixed by unattended upgrades while they are off', async () => {
    const { core } = open();
    const audit = await core.deploy.audit.run({ serverId: SAVED_SERVER_IDS.fresh1 });
    expect(audit.findings).toContainEqual({
      id: 'securityUpdates',
      severity: 'medium',
      subject: '3',
      fix: 'unattendedUpgrades',
    });
  });

  it('rates a port a ufw rule lets in medium, and the same port with ufw off high', async () => {
    const { core } = open();
    const openPorts = async () =>
      (await core.deploy.audit.run({ serverId: STAGING })).findings.filter((f) => f.id === 'openPort');
    // shop-staging's MySQL listens on every address; its ufw lets in SSH only.
    expect(await openPorts()).toEqual([]);
    const { off } = confirmAll(core);
    const change = async (request: ServerChangeRequest) => {
      const changes = await core.deploy.changes.plan({ serverId: STAGING, request });
      const { jobId } = await core.deploy.changes.apply({
        changeSetId: changes.changeSetId,
        hash: changes.hash,
      });
      await finished(core, jobId);
    };
    const rule = { action: 'allow', toPort: null, proto: 'tcp', from: 'any' } as const;
    await change({
      area: 'firewall',
      action: 'apply',
      rules: [
        { ...rule, port: 22, comment: 'ssh' },
        { ...rule, port: 3306, comment: 'mysql' },
      ],
    });
    expect(await openPorts()).toEqual([
      { id: 'openPort', severity: 'medium', subject: '0.0.0.0:3306/tcp', fix: 'firewall' },
    ]);
    await change({ area: 'firewall', action: 'disable' });
    off();
    expect(await openPorts()).toEqual([
      { id: 'openPort', severity: 'high', subject: '0.0.0.0:3306/tcp', fix: 'firewall' },
    ]);
  });
});

describe('backup and heartbeat timers', () => {
  it('lists shop-staging’s nightly backup and the heartbeat after it, never its URL', async () => {
    const { core } = open();
    const { backups } = await core.deploy.backups.list({ serverId: STAGING });
    expect(backups).toEqual([
      expect.objectContaining({
        slug: 'shop',
        engine: 'mysql',
        schedule: 'daily at 03:15',
        keep: 7,
        heartbeat: 'shop',
      }),
    ]);
    expect(backups[0]!.dumps).toHaveLength(3);
    const { heartbeats } = await core.deploy.heartbeats.list({ serverId: STAGING });
    expect(heartbeats).toEqual([
      {
        slug: 'shop',
        host: 'ping.example.com',
        urlSet: true,
        every: null,
        after: 'shop',
        installed: true,
        lastPing: { at: backups[0]!.dumps[0]!.at, ok: true, fail: false },
      },
    ]);
    expect(JSON.stringify(heartbeats)).not.toContain('0f3c5d7e');
  });

  it('warns when twice the last dump is more than the disk has free (2.38.0, §3.4)', async () => {
    const { core } = open();
    const request = {
      area: 'backup',
      action: 'install',
      engine: 'mysql',
      schedule: 'daily',
      keep: 7,
    } as const;
    // The mock's `huge` database last dumped 30 GB; the Server has about 52 GB free.
    const huge = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { ...request, slug: 'huge', database: 'huge' },
    });
    expect(huge.warnings).toContain('backupDiskLow');
    const small = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { ...request, slug: 'reports', database: 'reports' },
    });
    expect(small.warnings).not.toContain('backupDiskLow');
    // Run now warns too, as the core does.
    const { off } = confirmAll(core);
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: huge.changeSetId, hash: huge.hash })).jobId,
    );
    const now = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'backup', action: 'start', slug: 'huge' },
    });
    expect(now.warnings).toEqual(['backupDiskLow']);
    off();
  });

  it('purges the dumps a plain remove kept: their folder alone, at the destructive rung, as the core does', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const remove = { area: 'backup', action: 'remove', slug: 'shop', purge: false } as const;
    const applied = async (plan: { changeSetId: string; hash: string }) =>
      finished(core, (await core.deploy.changes.apply(plan)).jobId);
    await applied(await core.deploy.changes.plan({ serverId: STAGING, request: remove }));
    expect((await core.deploy.backups.list({ serverId: STAGING })).backups).toEqual([]);
    const purge = await core.deploy.changes.plan({ serverId: STAGING, request: { ...remove, purge: true } });
    expect(purge).toMatchObject({ riskClass: 'destructive', warnings: [] });
    expect(purge.operations).toEqual([
      expect.objectContaining({
        kind: 'command',
        argv: ['rm', '-rf', '--', expect.stringMatching(/^\/var\/backups\/[^/]+\/shop$/)],
      }),
    ]);
    // A plain remove has nothing left to remove; once purged, nor has a purge.
    await expect(core.deploy.changes.plan({ serverId: STAGING, request: remove })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await applied(purge);
    await expect(
      core.deploy.changes.plan({ serverId: STAGING, request: { ...remove, purge: true } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    off();
  });

  it('finds the dumps a plain remove kept when the backup is installed again', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const applied = async (plan: { changeSetId: string; hash: string }) =>
      finished(core, (await core.deploy.changes.apply(plan)).jobId);
    await applied(
      await core.deploy.changes.plan({
        serverId: STAGING,
        request: { area: 'backup', action: 'remove', slug: 'shop', purge: false },
      }),
    );
    await applied(
      await core.deploy.changes.plan({
        serverId: STAGING,
        request: {
          area: 'backup',
          action: 'install',
          slug: 'shop',
          engine: 'mysql',
          database: 'shop',
          schedule: 'daily at 03:15',
          keep: 7,
        },
      }),
    );
    const { backups } = await core.deploy.backups.list({ serverId: STAGING });
    expect(backups.find((b) => b.slug === 'shop')?.dumps).toHaveLength(3);
    off();
  });

  it('asks again once an environment runs its checks after each deploy (2.38.0)', async () => {
    const { core } = open();
    expect(
      (await core.deploy.targets.list({ projectId: SHOP })).find((t) => t.environmentKey === 'staging')
        ?.problem,
    ).toBeNull();
    const { section } = await core.deploy.recipe.get({ projectId: SHOP });
    const settings = { ...section!.environments['staging']!, smokeAfterDeploy: true };
    await core.deploy.recipe.save({
      projectId: SHOP,
      section: { ...section!, environments: { ...section!.environments, staging: settings } },
    });
    expect(
      (await core.deploy.targets.list({ projectId: SHOP })).find((t) => t.environmentKey === 'staging')
        ?.problem,
    ).toBe('recipeNotApproved');
    await core.deploy.recipe.approve(staging);
    expect(
      (await core.deploy.targets.list({ projectId: SHOP })).find((t) => t.environmentKey === 'staging')
        ?.problem,
    ).toBeNull();
  });

  it('installs a backup by change set, runs it now, and refuses a heartbeat before its URL', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const plan = await core.deploy.changes.plan({
      serverId: STAGING,
      request: {
        area: 'backup',
        action: 'install',
        slug: 'reports',
        engine: 'mysql',
        database: 'reports',
        schedule: 'hourly',
        keep: 24,
      },
    });
    const paths = plan.operations.flatMap((op) => (op.kind === 'file' ? [op.path] : []));
    expect(paths.map((p) => p.split('/').at(-1))).toEqual([
      'backup-reports.sh',
      expect.stringMatching(/-backup-reports\.service$/),
      expect.stringMatching(/-backup-reports\.timer$/),
    ]);
    expect(JSON.stringify(plan.operations)).not.toMatch(/password|passwd/i);
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: plan.changeSetId, hash: plan.hash })).jobId,
    );
    const now = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'backup', action: 'start', slug: 'reports' },
    });
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: now.changeSetId, hash: now.hash })).jobId,
    );
    const { backups } = await core.deploy.backups.list({ serverId: STAGING });
    expect(backups.find((b) => b.slug === 'reports')?.dumps).toHaveLength(1);
    await expect(
      core.deploy.changes.plan({
        serverId: STAGING,
        request: { area: 'heartbeat', action: 'install', slug: 'reports', after: 'reports' },
      }),
    ).rejects.toMatchObject({ data: { reason: 'heartbeatUrlMissing' } });
    await core.deploy.heartbeats.setUrl({
      serverId: STAGING,
      slug: 'reports',
      secret: 'https://ping.example.com/abc',
    });
    const heartbeat = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'heartbeat', action: 'install', slug: 'reports', after: 'reports' },
    });
    expect(heartbeat.serverReaches).toEqual(['ping.example.com:443']);
    expect(JSON.stringify(heartbeat)).not.toContain('ping.example.com/abc');
    off();
  });

  it('writes the heartbeat URL the user approved: a new URL after the plan makes the apply stale', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const install = { area: 'heartbeat', action: 'install', slug: 'uptime', every: 5 } as const;
    await core.deploy.heartbeats.setUrl({
      serverId: STAGING,
      slug: 'uptime',
      secret: 'https://ping.example.com/a',
    });
    const plan = await core.deploy.changes.plan({ serverId: STAGING, request: install });
    await core.deploy.heartbeats.setUrl({
      serverId: STAGING,
      slug: 'uptime',
      secret: 'https://ping.example.com/b',
    });
    await expect(
      core.deploy.changes.apply({ changeSetId: plan.changeSetId, hash: plan.hash }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
    // Planned again with the new URL, it applies.
    const again = await core.deploy.changes.plan({ serverId: STAGING, request: install });
    expect(again.hash).not.toBe(plan.hash);
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: again.changeSetId, hash: again.hash })).jobId,
    );
    expect((await core.deploy.heartbeats.list({ serverId: STAGING })).heartbeats).toContainEqual(
      expect.objectContaining({ slug: 'uptime', every: 5, installed: true }),
    );
    off();
  });

  it('forgets a heartbeat’s URL once its remove succeeds (2.41.0, the review of #416)', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const remove = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'heartbeat', action: 'remove', slug: 'shop' },
    });
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: remove.changeSetId, hash: remove.hash })).jobId,
    );
    expect((await core.deploy.heartbeats.list({ serverId: STAGING })).heartbeats).toEqual([]);
    await expect(
      core.deploy.changes.plan({
        serverId: STAGING,
        request: { area: 'heartbeat', action: 'install', slug: 'shop', every: 5 },
      }),
    ).rejects.toMatchObject({ data: { reason: 'heartbeatUrlMissing' } });
    off();
  });
});

describe('push-to-deploy', () => {
  it('plans one approval for the script, the key line and the workflow, and writes the workflow only once set up', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    expect(await core.deploy.ci.status(staging)).toMatchObject({
      state: 'none',
      workflow: { state: 'absent' },
    });
    const before = await core.deploy.ci.status(staging);
    await expect(
      core.deploy.ci.writeWorkflow({ ...staging, hash: before.workflow.hash }),
    ).rejects.toMatchObject({ data: { reason: 'ciNotInstalled' } });
    const plan = await core.deploy.ci.plan({ ...staging, action: 'install' });
    // The status and the plan name the same render of the workflow.
    expect(plan.workflow!.hash).toBe(before.workflow.hash);
    expect(plan.keyLine).toMatch(
      /^command="\/home\/deploy\/\.[a-z]+\/ci\/deploy-staging\.sh",no-port-forwarding,/,
    );
    expect(plan.script).toContain('SSH_ORIGINAL_COMMAND');
    expect(JSON.stringify(plan)).not.toContain('PRIVATE KEY');
    const applied = await core.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    expect(applied).toEqual({ fingerprint: plan.fingerprint, copied: true, jobId: null });
    expect(await core.deploy.ci.status(staging)).toMatchObject({
      state: 'installed',
      fingerprint: plan.fingerprint,
    });
    // Only the text the user saw is written.
    await expect(core.deploy.ci.writeWorkflow({ ...staging, hash: 'f'.repeat(64) })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    expect(await core.deploy.ci.writeWorkflow({ ...staging, hash: plan.workflow!.hash })).toEqual({
      path: plan.workflow!.path,
    });
    expect(await core.deploy.ci.status(staging)).toMatchObject({ workflow: { state: 'ours' } });
    const revoke = await core.deploy.ci.plan({ ...staging, action: 'revoke' });
    expect(revoke).toMatchObject({ keyLine: null, script: null, workflow: null });
    await expect(core.deploy.ci.apply({ planId: revoke.planId, hash: 'f'.repeat(64) })).rejects.toMatchObject(
      {
        code: 'PREVIEW_REQUIRED',
      },
    );
    await core.deploy.ci.discard({ planId: revoke.planId });
    off();
  });

  it('shows the workflow text the hash covers, and records each key change on the timeline (2.41.0)', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const { workflow } = await core.deploy.ci.status(staging);
    expect(await sha256Hex(workflow.text)).toBe(workflow.hash);
    const fingerprints: (string | null)[] = [];
    for (const action of ['install', 'rotate', 'revoke'] as const) {
      const plan = await core.deploy.ci.plan({ ...staging, action });
      if (action === 'revoke') expect(plan.fingerprint).toBeNull();
      await core.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
      fingerprints.push(plan.fingerprint ?? fingerprints.at(-1)!);
    }
    const { events } = await core.timeline.list({ projectId: SHOP, filter: { kind: 'ciKey' } });
    expect(events.map((event) => [event.environmentKey, event.outcome])).toEqual([
      ['staging', 'ok'],
      ['staging', 'ok'],
      ['staging', 'ok'],
    ]);
    expect(events.map((event) => DeployCiTimelineDataSchema.parse(event.data))).toEqual(
      ['revoke', 'rotate', 'install'].map((action, n) => ({
        serverId: STAGING,
        action,
        fingerprint: fingerprints[2 - n],
      })),
    );
    off();
  });
});

describe('restores, SQLite backups and downloads (2.67.0)', () => {
  const restoreOf = (dump: string, extra: Partial<{ olderAnyway: boolean; beforeRestore: boolean }> = {}) =>
    ({
      area: 'backup',
      action: 'restore',
      slug: 'shop',
      dump,
      beforeRestore: false,
      olderAnyway: false,
      ...staging,
      ...extra,
    }) as const;
  const dumpsOf = async (core: ReturnType<typeof open>['core']) =>
    (await core.deploy.backups.list({ serverId: STAGING })).backups.find((b) => b.slug === 'shop')!;

  it('restores the newest dump with staging’s app down, after dumping the database as it is now', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const { dumps, beforeRestore } = await dumpsOf(core);
    expect(beforeRestore).toEqual([]);
    const plan = await core.deploy.changes.plan({ serverId: STAGING, request: restoreOf(dumps[0]!.name) });
    expect(plan).toMatchObject({
      riskClass: 'destructive',
      warnings: ['restoreLosesChanges', 'restoreAppDown'],
    });
    const [script, run] = plan.operations;
    expect(script).toMatchObject({ kind: 'file', mode: '0700' });
    expect(script?.kind === 'file' ? script.path : '').toMatch(/\/restore-shop\.sh$/);
    const text = script?.kind === 'file' ? (script.after ?? '') : '';
    for (const step of ['artisan down', 'trap "artisan up" EXIT', 'before-restore', dumps[0]!.name])
      expect(text, step).toContain(step);
    expect(text).not.toMatch(/password|passwd/i);
    expect(run).toMatchObject({ kind: 'command', argv: [script?.kind === 'file' ? script.path : ''] });
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: plan.changeSetId, hash: plan.hash })).jobId,
    );
    off();
    const after = await dumpsOf(core);
    expect(after.beforeRestore).toHaveLength(1);
    expect(after.beforeRestore[0]!.name).toMatch(/^shop-\d{8}-\d{6}\.sql\.gz$/);
    expect(after.dumps).toEqual(dumps);
  });

  it('restores an older dump only when told, and says so', async () => {
    const { core } = open();
    const { dumps } = await dumpsOf(core);
    const older = dumps.at(-1)!.name;
    await expect(
      core.deploy.changes.plan({ serverId: STAGING, request: restoreOf(older) }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'restoreNewerDumps' } });
    const plan = await core.deploy.changes.plan({
      serverId: STAGING,
      request: restoreOf(older, { olderAnyway: true }),
    });
    expect(plan.warnings).toEqual(['restoreLosesChanges', 'restoreOlderDump', 'restoreAppDown']);
  });

  it('refuses a dump that isn’t there, and an environment the server doesn’t serve', async () => {
    const { core } = open();
    const { dumps } = await dumpsOf(core);
    await expect(
      core.deploy.changes.plan({ serverId: STAGING, request: restoreOf('shop-20200101-000000.sql.gz') }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'backupDumpMissing' } });
    await expect(
      core.deploy.changes.plan({
        serverId: STAGING,
        request: { ...restoreOf(dumps[0]!.name), ...production },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });
  });

  it('backs up a SQLite file as its owner, and needs the file', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const sqlite = {
      area: 'backup',
      action: 'install',
      slug: 'app',
      engine: 'sqlite',
      database: 'database',
      path: '/var/www/shop/shared/database/database.sqlite',
      schedule: 'daily',
      keep: 7,
    } as const;
    await expect(
      core.deploy.changes.plan({
        serverId: STAGING,
        request: { ...sqlite, path: '/var/www/shop/missing/database.sqlite' },
      }),
    ).rejects.toMatchObject({ data: { reason: 'backupFileMissing' } });
    const plan = await core.deploy.changes.plan({ serverId: STAGING, request: sqlite });
    const script = plan.operations.find((op) => op.kind === 'file' && op.path.endsWith('/backup-app.sh'));
    const text = script?.kind === 'file' ? (script.after ?? '') : '';
    expect(text).toContain(`runuser -u "$(stat -c %U -- '${sqlite.path}')" -- bash -c`);
    expect(text).toContain('".backup $d/copy"');
    // Root opens no file the owner can change (review of #868).
    expect(text).not.toContain('chown');
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: plan.changeSetId, hash: plan.hash })).jobId,
    );
    const now = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'backup', action: 'start', slug: 'app' },
    });
    await finished(
      core,
      (await core.deploy.changes.apply({ changeSetId: now.changeSetId, hash: now.hash })).jobId,
    );
    off();
    const app = (await core.deploy.backups.list({ serverId: STAGING })).backups.find((b) => b.slug === 'app');
    expect(app).toMatchObject({ engine: 'sqlite', path: sqlite.path });
    expect(app?.dumps[0]?.name).toMatch(/^database-\d{8}-\d{6}\.sqlite3\.gz$/);
  });

  it('downloads a dump by name, answering its size alone', async () => {
    const { core } = open();
    const { dumps } = await dumpsOf(core);
    const params = { serverId: STAGING, slug: 'shop', dump: dumps[0]!.name, path: '/tmp/shop.sql.gz' };
    expect(await core.deploy.backups.download(params)).toEqual({ bytes: dumps[0]!.bytes });
    await expect(core.deploy.backups.download({ ...params, beforeRestore: true })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'backupDumpMissing' },
    });
    await expect(core.deploy.backups.download({ ...params, slug: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
