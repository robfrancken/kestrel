import type { CoreEvents, FirewallRule, PromptRequest, ServerJobState } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';

// Deploy Phase 2 plan §3.1–§3.5 in the mock: shop-staging's probe and managed state (a site and its pool, a worker,
// the scheduler, ufw with three rules, one hand-edited and one out-of-date file, a certificate), change sets approved
// by their hash, jobs on timers, the firewall guard, and shop-prod, whose sudo asks for a password.

const SHOP = PROJECT_IDS.shop;
const STAGING = SAVED_SERVER_IDS.shopStaging;
const staging = { projectId: SHOP, environmentKey: 'staging' };

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
  teardown = opened.close;
  return opened;
}

function confirmAll(core: CoreClient): { off: () => void; seen: PromptRequest[] } {
  const seen: PromptRequest[] = [];
  const off = core.on('prompt.request', (prompt) => {
    seen.push(prompt);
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
  return { off, seen };
}

async function finished(core: CoreClient, jobId: string, state: ServerJobState = 'succeeded') {
  const started = Date.now();
  for (;;) {
    const job = await core.deploy.jobs.get({ jobId });
    if (job.state === state) return job;
    if (Date.now() - started > 5000) throw new Error(`Job ${jobId} is ${job.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('the Server page’s reads', () => {
  it('probes shop-staging and lists what it manages, with drift', async () => {
    const { core } = open();
    const probe = await core.deploy.servers.probe({ serverId: STAGING });
    expect(probe).toMatchObject({ privilege: 'sudo', supported: true, home: '/home/deploy' });
    expect(probe.php).toEqual([{ version: '8.3', fpm: 'active', cliDefault: true }]);
    const state = await core.deploy.servers.state({ serverId: STAGING });
    expect(state.files.map((f) => [f.area, f.drift])).toEqual(
      expect.arrayContaining([
        ['site', 'handEdited'],
        ['workers', 'outOfDate'],
        ['cron', 'none'],
      ]),
    );
    expect(state.sites).toMatchObject([
      { domains: ['staging.shop.example.com'], tls: true, environment: staging },
    ]);
    expect(state.workers).toMatchObject([{ processes: 1, running: 1, environment: staging }]);
    expect(state.cron).toMatchObject([{ scheduler: true, environment: staging }]);
    expect(state.firewall?.rules.map((r) => r.port)).toEqual([22, 80, 443]);
    expect(state.certificates?.[0]?.domains).toEqual(['staging.shop.example.com']);
    expect(state.environments).toEqual([{ ...staging, projectName: 'shop' }]);
    const { jobs } = await core.deploy.jobs.list({ serverId: STAGING });
    expect(jobs.map((j) => j.state)).toContain('reverted');
  });

  it('refuses change sets on a Server whose sudo asks for a password, and an unknown Server', async () => {
    const { core } = open();
    expect((await core.deploy.servers.probe({ serverId: SAVED_SERVER_IDS.shopProd })).privilege).toBe(
      'sudoPassword',
    );
    await expect(
      core.deploy.changes.plan({
        serverId: SAVED_SERVER_IDS.shopProd,
        request: { area: 'php', version: '8.4', action: 'install' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'sudoRequired' } });
    await expect(core.deploy.servers.probe({ serverId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('change sets', () => {
  it('shows a site’s files and commands, applies only the hash the user saw, and clears the drift', async () => {
    const { core } = open();
    const changes = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'site', ...staging, action: 'apply' },
    });
    expect(changes).toMatchObject({ riskClass: 'write', context: staging, rung: { rung: 'confirm' } });
    expect(changes.warnings).toContain('handEditedOverwritten');
    const files = changes.operations.flatMap((op) => (op.kind === 'file' ? [op] : []));
    const nginx = files.find((f) => f.path.startsWith('/etc/nginx/'))!;
    expect(nginx.drift).toBe('handEdited');
    expect(nginx.diff).toContain('-    add_header X-Debug 1;');
    expect(nginx.after).toContain('fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;');
    expect(nginx.beforeHash).toMatch(/^[0-9a-f]{64}$/);
    const argv = changes.operations.flatMap((op) => (op.kind === 'command' ? [op.argv.join(' ')] : []));
    expect(argv).toEqual(expect.arrayContaining(['nginx -t', 'systemctl reload nginx']));

    await expect(
      core.deploy.changes.apply({ changeSetId: changes.changeSetId, hash: 'f'.repeat(64) }),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    const events: (keyof CoreEvents)[] = [];
    core.on('deploy.job.changed', () => events.push('deploy.job.changed'));
    core.on('deploy.job.step', () => events.push('deploy.job.step'));
    core.on('deploy.job.output', () => events.push('deploy.job.output'));
    const { off, seen } = confirmAll(core);
    const { jobId } = await core.deploy.changes.apply({
      changeSetId: changes.changeSetId,
      hash: changes.hash,
    });
    off();
    expect(seen).toHaveLength(1);
    const job = await finished(core, jobId);
    expect(job.steps.map((s) => s.id)).toEqual([
      'lock',
      'verify',
      'files',
      'validate',
      'commands',
      'reload',
      'unlock',
    ]);
    expect(new Set(events)).toEqual(new Set(['deploy.job.changed', 'deploy.job.step', 'deploy.job.output']));
    const state = await core.deploy.servers.state({ serverId: STAGING });
    expect(state.files.filter((f) => f.area === 'site').map((f) => f.drift)).toEqual(['none', 'none']);
    expect((await core.deploy.jobs.log({ jobId, offset: 0 })).text).toContain('nginx -t');
    const { events: timeline } = await core.timeline.list({
      projectId: SHOP,
      filter: { kind: 'serverChange' },
    });
    expect(timeline[0]).toMatchObject({ outcome: 'ok', data: { jobId, area: 'site', action: 'apply' } });
    // A change set is used once.
    await expect(
      core.deploy.changes.apply({ changeSetId: changes.changeSetId, hash: changes.hash }),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
  });

  it('refuses a firewall rule set that drops this machine’s SSH session, and guards one that keeps it', async () => {
    const { core } = open();
    const http: FirewallRule = {
      action: 'allow',
      port: 80,
      toPort: null,
      proto: 'tcp',
      from: 'any',
      comment: 'http',
    };
    const plan = (rules: FirewallRule[]) =>
      core.deploy.changes.plan({ serverId: STAGING, request: { area: 'firewall', action: 'apply', rules } });
    const refused: unknown = await plan([
      http,
      { ...http, port: 22, from: '10.0.0.0/8', comment: 'ssh' },
    ]).catch((e: unknown) => e);
    expect(refused).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'firewallLockout', address: '203.0.113.7', port: 22 },
    });
    const changes = await plan([{ ...http, port: 22, action: 'limit', comment: 'ssh' }, http]);
    expect(changes.riskClass).toBe('provision');
    expect(changes.operations.some((op) => op.kind === 'command' && op.argv[0] === 'ufw')).toBe(true);
    const { off } = confirmAll(core);
    const { jobId } = await core.deploy.changes.apply({
      changeSetId: changes.changeSetId,
      hash: changes.hash,
    });
    off();
    const guarded = await finished(core, jobId, 'waitingGuard');
    expect(guarded.guardDeadline).not.toBeNull();
    await finished(core, jobId);
    const state = await core.deploy.servers.state({ serverId: STAGING });
    expect(state.firewall?.rules.map((r) => [r.action, r.port])).toEqual([
      ['limit', 22],
      ['allow', 80],
    ]);
  });

  it('keeps a hand edit live, and refuses Keep live on a file that isn’t hand-edited', async () => {
    const { core } = open();
    const state = await core.deploy.servers.state({ serverId: STAGING });
    const edited = state.files.find((f) => f.drift === 'handEdited')!;
    const changes = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'keepLive', path: edited.path },
    });
    const [file] = changes.operations;
    expect(file).toMatchObject({ kind: 'file', path: edited.path });
    const body = (text: string | null) => (text ?? '').split('\n').slice(1).join('\n');
    expect(file?.kind === 'file' && body(file.after) === body(file.before)).toBe(true);
    const clean = state.files.find((f) => f.drift === 'none')!;
    await expect(
      core.deploy.changes.plan({ serverId: STAGING, request: { area: 'keepLive', path: clean.path } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } });
  });

  it('refuses what the Server or the environment can’t take', async () => {
    const { core } = open();
    const plan = (
      serverId: string,
      request: Parameters<CoreClient['deploy']['changes']['plan']>[0]['request'],
    ) => core.deploy.changes.plan({ serverId, request });
    await expect(plan(STAGING, { area: 'php', version: '8.3', action: 'remove' })).rejects.toMatchObject({
      data: { reason: 'phpInUse' },
    });
    await expect(
      plan(STAGING, { area: 'site', projectId: SHOP, environmentKey: 'production', action: 'apply' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });
    await expect(
      plan(SAVED_SERVER_IDS.web1, {
        area: 'tls',
        projectId: SHOP,
        environmentKey: 'fleet',
        action: 'issue',
      }),
    ).rejects.toMatchObject({ data: { reason: 'noSite' } });
    const service = await plan(STAGING, { area: 'service', service: 'postgresql', action: 'install' });
    expect(service.operations).toContainEqual({
      kind: 'packages',
      install: ['postgresql'],
      remove: [],
      sources: [],
    });
    expect(service.riskClass).toBe('provision');
    const removal = await plan(STAGING, { area: 'service', service: 'redis', action: 'remove' });
    expect(removal).toMatchObject({ riskClass: 'destructive', warnings: ['dataStays'] });
  });

  it('asks main again before applying a changed worker line', async () => {
    const { core } = open();
    const { section } = await core.deploy.recipe.get({ projectId: SHOP });
    const settings = section!.environments['staging']!;
    await core.deploy.recipe.save({
      projectId: SHOP,
      section: {
        ...section!,
        environments: {
          ...section!.environments,
          staging: {
            ...settings,
            workers: [{ name: 'queue', command: 'php artisan horizon', processes: 1 }],
          },
        },
      },
    });
    const changes = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'workers', ...staging, action: 'apply' },
    });
    await expect(
      core.deploy.changes.apply({ changeSetId: changes.changeSetId, hash: changes.hash }),
    ).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'recipeNotApproved' },
    });
    await core.deploy.recipe.approve(staging);
    const again = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'workers', ...staging, action: 'apply' },
    });
    const { off } = confirmAll(core);
    const { jobId } = await core.deploy.changes.apply({ changeSetId: again.changeSetId, hash: again.hash });
    off();
    await finished(core, jobId);
    const state = await core.deploy.servers.state({ serverId: STAGING });
    expect(state.files.find((f) => f.area === 'workers')?.drift).toBe('none');
  });

  it('cancels a job, and discards a change set', async () => {
    const { core } = open();
    const changes = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'php', version: '8.4', action: 'install' },
    });
    expect(changes.operations[0]).toMatchObject({ kind: 'packages', sources: ['ppa:ondrej/php'] });
    const { off } = confirmAll(core);
    const { jobId } = await core.deploy.changes.apply({
      changeSetId: changes.changeSetId,
      hash: changes.hash,
    });
    off();
    await core.deploy.jobs.watch({ jobId });
    await core.deploy.jobs.cancel({ jobId });
    expect((await core.deploy.jobs.get({ jobId })).state).toBe('cancelled');
    await core.deploy.jobs.unwatch({ jobId });
    const other = await core.deploy.changes.plan({
      serverId: STAGING,
      request: { area: 'cron', ...staging, action: 'apply' },
    });
    await core.deploy.changes.discard({ changeSetId: other.changeSetId });
    await expect(
      core.deploy.changes.apply({ changeSetId: other.changeSetId, hash: other.hash }),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
  });
});
