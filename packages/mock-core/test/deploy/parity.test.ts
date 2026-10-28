import { brand } from '@suite/brand';
import type { ServerChangeRequest, ServerOperation } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type OriginPort } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { hostOf } from '#mock-core/applets/deploy/areas-provision';
import { machineOf, serverRecord } from '#mock-core/applets/deploy/machine';
import { runRecord } from '#mock-core/applets/deploy/queries';
import { smokeAfterDeploy } from '#mock-core/applets/deploy/smoke';
import { deployFolder } from '#mock-core/applets/deploy/store';
import { CONNECTION_IDS, PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';

// Deploy Phase 4's leftovers (#417's handoff): the mock answers as the core does for backups, the audit, logs and
// smoke checks, including smoke's `notCurrent` at the start of a run and for each code check, and an after-deploy run
// closing the connection it opened (#415's handoff).

const exe = brand.executableName;
const SHOP = PROJECT_IDS.shop;
const STAGING = SAVED_SERVER_IDS.shopStaging;
const staging = { projectId: SHOP, environmentKey: 'staging' };
const STAGING_PATH = '/var/www/shop-staging';
const LIVE = 'dep_seed_staging_1';

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
  teardown = opened.close;
  return opened;
}

/** Each operation as one line: a command's argv, the file it writes or removes, or its packages. */
const lines = (operations: ServerOperation[]): string[] =>
  operations.map((op) =>
    op.kind === 'command'
      ? op.argv.join(' ')
      : op.kind === 'file'
        ? `file ${op.path}`
        : `packages ${op.install.join(' ')}`,
  );

const plan = (core: ReturnType<typeof open>['core'], request: ServerChangeRequest) =>
  core.deploy.changes.plan({ serverId: STAGING, request });

describe('backups, as the core plans them', () => {
  const install = {
    area: 'backup',
    action: 'install',
    engine: 'mysql',
    database: 'reports',
    schedule: 'hourly',
    keep: 24,
  } as const;

  it('installs the folders, then the script, the units and the timer, and restarts a timer that was running', async () => {
    const { core } = open();
    const fresh = await plan(core, { ...install, slug: 'reports' });
    expect(lines(fresh.operations)).toEqual([
      `install -d -m 0755 -- /usr/local/lib/${exe}`,
      `install -d -m 0700 -- /var/backups/${exe}/reports`,
      `file /usr/local/lib/${exe}/backup-reports.sh`,
      `file /etc/systemd/system/${exe}-backup-reports.service`,
      `file /etc/systemd/system/${exe}-backup-reports.timer`,
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-backup-reports.timer`,
    ]);
    const again = await plan(core, { ...install, slug: 'shop', database: 'shop' });
    expect(lines(again.operations).at(-1)).toBe(`systemctl restart ${exe}-backup-shop.timer`);
  });

  it('runs a backup now without waiting for its dump', async () => {
    const { core } = open();
    const now = await plan(core, { area: 'backup', action: 'start', slug: 'shop' });
    expect(lines(now.operations)).toEqual([`systemctl start --no-block ${exe}-backup-shop.service`]);
  });

  it('removes the timer first, then the dumps on a purge, then the files', async () => {
    const { core } = open();
    const remove = { area: 'backup', action: 'remove', slug: 'shop', purge: false } as const;
    const files = [
      `file /usr/local/lib/${exe}/backup-shop.sh`,
      `file /etc/systemd/system/${exe}-backup-shop.service`,
      `file /etc/systemd/system/${exe}-backup-shop.timer`,
    ];
    const plain = await plan(core, remove);
    expect(lines(plain.operations)).toEqual([
      `systemctl disable --now ${exe}-backup-shop.timer`,
      ...files,
      'systemctl daemon-reload',
    ]);
    const purge = await plan(core, { ...remove, purge: true });
    expect(lines(purge.operations)).toEqual([
      `systemctl disable --now ${exe}-backup-shop.timer`,
      `rm -rf -- /var/backups/${exe}/shop`,
      ...files,
      'systemctl daemon-reload',
    ]);
  });

  it('refuses an engine that is stopped or has no dump tool, and an admin login that needs a password', async () => {
    const { core, mock } = open();
    const machine = machineOf(mock.state, STAGING);
    const mysql = machine.services.find((service) => service.id === 'mysql')!;
    const request = { ...install, slug: 'reports' };
    mysql.active = false;
    await expect(plan(core, request)).rejects.toMatchObject({ data: { reason: 'toolMissing' } });
    mysql.active = true;
    machine.backupHost.noDumpTool.add('mysql');
    await expect(plan(core, request)).rejects.toMatchObject({ data: { reason: 'toolMissing' } });
    machine.backupHost.noDumpTool.clear();
    machine.backupHost.passwordLogin.add('mysql');
    await expect(plan(core, request)).rejects.toMatchObject({
      data: { reason: 'backupNeedsSocketAuth' },
    });
  });

  it('puts nothing in, and purges nothing from, a folder that isn’t root’s alone', async () => {
    const { core, mock } = open();
    const { backupHost } = machineOf(mock.state, STAGING);
    backupHost.unsafeFolders.add(`/usr/local/lib/${exe}`);
    await expect(plan(core, { ...install, slug: 'reports' })).rejects.toMatchObject({
      data: { reason: 'notManaged' },
    });
    // The purge's rm -rf runs in the backups folder, not the scripts'.
    await expect(
      plan(core, { area: 'backup', action: 'remove', slug: 'shop', purge: true }),
    ).resolves.toMatchObject({ riskClass: 'destructive' });
    backupHost.unsafeFolders.add(`/var/backups/${exe}/shop`);
    await expect(
      plan(core, { area: 'backup', action: 'remove', slug: 'shop', purge: true }),
    ).rejects.toMatchObject({ data: { reason: 'notManaged' } });
  });
});

describe('the audit, as the core rates it', () => {
  it('leaves out the login’s own passwordless sudo, and still names another user’s', async () => {
    const { core, mock } = open();
    const server = serverRecord(mock.state, STAGING);
    hostOf(mock.state, server).users.set('ops', { uid: 1002, sudo: true });
    const audit = await core.deploy.audit.run({ serverId: STAGING });
    expect(audit.findings.filter((f) => f.id === 'sudoNoPassword').map((f) => f.subject)).toEqual(['ops']);
  });

  it('rates a root login by key only as low', async () => {
    const { core, mock } = open();
    const serverId = SAVED_SERVER_IDS.fresh1;
    hostOf(mock.state, serverRecord(mock.state, serverId)).sshd.rootLogin = 'prohibit-password';
    const audit = await core.deploy.audit.run({ serverId });
    expect(audit.findings).toContainEqual({ id: 'rootLogin', severity: 'low', subject: null, fix: 'ssh' });
  });
});

describe('logs, from the paths the core reads', () => {
  it('reads the script strategy’s app log in its checkout, not in /current', async () => {
    const { core } = open();
    const { section } = await core.deploy.recipe.get({ projectId: SHOP });
    const recipe = { ...section!.recipe, strategy: 'script' as const, steps: ['git pull'] };
    await core.deploy.recipe.save({ projectId: SHOP, section: { ...section!, recipe } });
    const { sources } = await core.deploy.logs.sources(staging);
    expect(sources.find((s) => s.id === 'app')?.path).toBe(`${STAGING_PATH}/storage/logs/laravel.log`);
  });

  it('reads no app log for a root login', async () => {
    const { core, mock } = open();
    serverRecord(mock.state, STAGING).user = 'root';
    const { sources } = await core.deploy.logs.sources(staging);
    expect(sources.find((s) => s.id === 'app')).toMatchObject({ available: false, reason: 'unsafeLogPath' });
  });

  it('reads a worker’s log where its program writes it', async () => {
    const { core } = open();
    const { sources } = await core.deploy.logs.sources(staging);
    const path = sources.find((s) => s.id === 'worker:queue')?.path;
    expect(path).toBe(`/var/log/${exe}/var-www-shop-staging/queue.log`);
    const workers = await plan(core, { area: 'workers', action: 'apply', ...staging });
    const program = workers.operations.find((op) => op.kind === 'file' && op.path.endsWith('-queue.conf'));
    expect(program?.kind === 'file' ? program.after : null).toContain(`stdout_logfile=${path}\n`);
    expect(lines(workers.operations)).toContain(
      `install -d -m 0750 -o root -g deploy /var/log/${exe}/var-www-shop-staging`,
    );
  });
});

describe('smoke checks, as the core runs them', () => {
  it('refuses notCurrent while a deploy to the environment is in progress', async () => {
    const { core, mock } = open();
    runRecord(mock.state, 'dep_seed_staging_2').run.state = 'running';
    await expect(core.deploy.smoke.run({ deployId: LIVE })).rejects.toMatchObject({
      data: { reason: 'notCurrent' },
    });
  });

  it('refuses notCurrent for a deploy to another path than the environment deploys to now', async () => {
    const { core, mock } = open();
    runRecord(mock.state, LIVE).run.path = '/var/www/elsewhere';
    await expect(core.deploy.smoke.run({ deployId: LIVE })).rejects.toMatchObject({
      data: { reason: 'notCurrent' },
    });
  });

  it('errors each code check notCurrent when the Server’s live release isn’t the deploy’s, as it runs (#415)', async () => {
    const { core, mock } = open();
    const folder = deployFolder(mock.state, STAGING, STAGING_PATH);
    const ours = runRecord(mock.state, LIVE).run.releaseId;
    // Another machine deployed: this one's records still say LIVE is live.
    const theirs = folder.releases.find((release) => release.releaseId !== ours)!;
    for (const release of folder.releases) release.current = release === theirs;
    const { smokeRunId } = await core.deploy.smoke.run({ deployId: LIVE });
    const run = await core.deploy.smoke.get({ smokeRunId });
    expect(run.checks.find((check) => check.id === 'queue')).toMatchObject({
      status: 'error',
      reason: 'notCurrent',
    });
    // SQL checks read the database, which no release switch changes.
    expect(run.checks.filter((check) => check.kind === 'sql').map((check) => check.reason)).not.toContain(
      'notCurrent',
    );
  });

  it('refuses code checks where the environment’s execute rung is block', async () => {
    const { core, mock } = open();
    const ladder = mock.state.settings['safety.ladder'];
    mock.state.settings['safety.ladder'] = { ...ladder, staging: { ...ladder.staging, execute: 'block' } };
    const { smokeRunId } = await core.deploy.smoke.run({ deployId: LIVE });
    const run = await core.deploy.smoke.get({ smokeRunId });
    expect(run.checks.find((check) => check.id === 'queue')).toMatchObject({
      status: 'error',
      reason: 'refusedWrite',
    });
  });

  it('names the errored checks with the failed ones in the timeline', async () => {
    const { core, mock } = open();
    // No linked database: both SQL checks error.
    mock.state.projectLinks = mock.state.projectLinks.filter(
      (link) => !(link.environmentKey === 'staging' && link.applet === 'database'),
    );
    await core.deploy.smoke.run({ deployId: LIVE });
    const { events } = await core.timeline.list({ projectId: SHOP, filter: { kind: 'smoke' } });
    expect(events[0]?.data).toMatchObject({ failedIds: ['users', 'orders-today'] });
  });

  describe('after a deploy', () => {
    async function afterDeploy(opts: { window: boolean; openFirst?: boolean }) {
      const opened = open();
      const { core, mock } = opened;
      const { section } = await core.deploy.recipe.get({ projectId: SHOP });
      const settings = { ...section!.environments['staging']!, smokeAfterDeploy: true };
      await core.deploy.recipe.save({
        projectId: SHOP,
        section: { ...section!, environments: { ...section!.environments, staging: settings } },
      });
      await core.deploy.recipe.approve(staging);
      const [client, server] = createMemoryPair();
      const origin: OriginPort = mock.connect(server);
      const window = createCoreClient(client, { windowId: 'w2', validateResults: true });
      if (opts.openFirst) await window.connections.open({ id: CONNECTION_IDS.stagingShop });
      runRecord(mock.state, LIVE).origin = opts.window ? origin : null;
      await smokeAfterDeploy(mock.state, LIVE);
      const [run] = (await core.deploy.smoke.list(staging)).runs;
      return { ...opened, run: await core.deploy.smoke.get({ smokeRunId: run!.smokeRunId }) };
    }

    it('closes the database connection it opened', async () => {
      const { mock, run } = await afterDeploy({ window: true });
      expect(run).toMatchObject({ trigger: 'afterDeploy' });
      expect(run.checks.find((check) => check.id === 'users')).toMatchObject({ status: 'passed' });
      expect(mock.state.open.has(CONNECTION_IDS.stagingShop)).toBe(false);
    });

    it('leaves open a connection a window had open', async () => {
      const { mock, run } = await afterDeploy({ window: true, openFirst: true });
      expect(run.checks.find((check) => check.id === 'users')).toMatchObject({ status: 'passed' });
      expect(mock.state.open.get(CONNECTION_IDS.stagingShop)?.state).toBe('ready');
    });

    it('can’t open a closed connection without a window', async () => {
      const { run } = await afterDeploy({ window: false });
      expect(run.checks.find((check) => check.id === 'users')).toMatchObject({
        status: 'error',
        reason: 'connectionFailed',
      });
    });
  });
});
