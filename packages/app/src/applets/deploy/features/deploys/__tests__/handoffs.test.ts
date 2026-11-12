import { brand } from '@suite/brand';
import { formatDeepLink, type DeployPlan, type ReleaseGateResult } from '@suite/contracts';
import { CONNECTION_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature } from '#app/shell/types';
import { gateHandoff, sqlReviewHandoff } from '../composables/handoffs';
import { useRunStore } from '../stores/run';
import { useDeployUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountDeploy,
  otherWindow,
  PROJECT_IDS,
  showDeploy,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 15.5 (deploy applet design §3.10, §4.3): the hand-offs open UI and never start anything. deploy.deploy opens the
// Deploy sheet pre-filled with the envelope's ref (review's "Deploy this"), from any applet; deploy.openDeploy and
// deploy.openFailedDeploy open a run. Deploy Phase 2 plan PR 7 (§3.8): the plan's migrations open in database's SQL
// review, and a failed run's Investigate row opens database, a scratchpad, its stack frames in the editor and the .env
// keys changed since the last good deploy. Each action shows only while its command exists.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('hand-offs', () => {
  it('deploy.deploy opens the sheet with the envelope’s ref, in the deploy applet, and starts nothing', async () => {
    app = await mountDeploy();
    const started = watchParams(app, 'deploy.start');
    await app.shell.commands.execute('deploy.deploy', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      payload: { ref: 'v1.4.0' },
    });
    expect(app.shell.workspace.activeApplet).toBe('deploy');
    expect(((await waitFor('deploy.sheet.ref')) as HTMLInputElement).value).toBe('v1.4.0');
    expect(textOf('deploy.sheet')).toContain('Deploy to Staging');
    expect(started).toEqual([]);
  });

  it('deploy.openFailedDeploy opens the run at its failure', async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('deploy.openFailedDeploy', {
      payload: { deployId: 'dep_seed_staging_2' },
    });
    await waitFor('deploy.run.failure');
    expect(useDeployUiStore().runId).toBe('dep_seed_staging_2');
  });

  it('deploy.openTarget opens the environment at the tab its payload names, else at Activity', async () => {
    app = await mountDeploy();
    const open = (payload: unknown) =>
      app!.shell.commands.execute('deploy.openTarget', { environmentKey: 'staging', payload });
    await open({ tab: 'recipe' });
    expect(useDeployUiStore().tab).toBe('recipe');
    await waitFor('deploy.recipe');
    await open({ tab: 'releases' });
    expect(useDeployUiStore().tab).toBe('releases');
    await open({ tab: 'nonsense' });
    expect(useDeployUiStore().tab).toBe('activity');
    await open({ tab: 'recipe' });
    await open(undefined);
    expect(useDeployUiStore().tab).toBe('activity');
  });

  it('deploy.openDeploy opens a run another window started, which this window then follows', async () => {
    app = await mountDeploy();
    const { deployId } = await otherWindow(app).deploy.start({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    });
    await app.shell.commands.execute('deploy.openDeploy', { payload: { deployId } });
    await waitFor('deploy.run');
    await until(() => textOf('deploy.run.state') === 'Waiting for approval', 15_000);
    expect(textOf('deploy.plan')).toContain('Ready to deploy to Staging');
  });
});

const reviewed: unknown[] = [];
/** Stands in for database's SQL review (deploy Phase 2 plan PR 6), recording what it was sent. */
const sqlReview = defineFeature({
  id: 'test-sql-review',
  commands: [
    {
      id: 'database.openSqlReview',
      title: 'deploy.category',
      palette: false,
      handoff: { kinds: [{ applet: 'database', kind: 'connection' }] },
      run: (args) => void reviewed.push(args),
    },
  ],
});

/** The commands among `ids` the app ran, with their arguments; those commands themselves don't run. */
function watchCommands(target: TestApp, ids: string[]): { id: string; args: unknown }[] {
  const ran: { id: string; args: unknown }[] = [];
  const execute = target.shell.commands.execute.bind(target.shell.commands);
  vi.spyOn(target.shell.commands, 'execute').mockImplementation(async (id, args) => {
    if (!ids.includes(id)) return execute(id, args);
    ran.push({ id, args });
    return undefined;
  });
  return ran;
}

/** Prepares a deploy of staging and waits for its plan. */
async function prepareStaging(target: TestApp): Promise<void> {
  await showDeploy(target, 'deploy.target.staging');
  await click('deploy.toolbar.deploy');
  await click('deploy.sheet.start');
  await until(() => textOf('deploy.run.state') === 'Waiting for approval', 15_000);
  await waitFor('deploy.plan');
}

/** Opens the seeded failed run of staging. */
async function openFailed(target: TestApp): Promise<void> {
  await target.shell.commands.execute('deploy.openFailedDeploy', {
    payload: { deployId: 'dep_seed_staging_2' },
  });
  await waitFor('deploy.run.failure');
}

const plan = (statements: { sql: string; flags: string[] }[][]) =>
  ({
    migrations: {
      status: 'pending',
      driver: 'mysql',
      tableMissing: false,
      error: null,
      pending: statements.map((list, n) => ({
        name: `migration_${n}`,
        statements: list.map((s) => ({ sql: s.sql, bindings: [], flags: s.flags })),
      })),
    },
  }) as unknown as DeployPlan;

describe('Open in database (workflow 8)', () => {
  afterEach(() => {
    reviewed.length = 0;
  });

  it('builds the review from the statements in run order, flags by index, to the one linked connection', () => {
    const shown = plan([
      [{ sql: 'alter table orders add shipped_at timestamp null;', flags: [] }],
      [{ sql: 'drop table legacy_sessions', flags: ['drop', 'dataLoss'] }],
    ]);
    expect(sqlReviewHandoff({ projectId: 'p', environmentKey: 'staging', plan: shown }, ['conn'])).toEqual({
      command: 'database.openSqlReview',
      args: {
        projectId: 'p',
        environmentKey: 'staging',
        targetId: 'conn',
        payload: {
          sql: 'alter table orders add shipped_at timestamp null;\ndrop table legacy_sessions',
          flags: [
            { statement: 1, reason: 'drop' },
            { statement: 1, reason: 'dataLoss' },
          ],
        },
      },
    });
  });

  it('has no review without a linked connection or without statements, and no target among several', () => {
    const shown = plan([[{ sql: 'select 1', flags: [] }]]);
    const run = { projectId: 'p', environmentKey: 'staging', plan: shown };
    expect(sqlReviewHandoff(run, [])).toBeNull();
    expect(sqlReviewHandoff({ ...run, plan: plan([]) }, ['conn'])).toBeNull();
    expect(sqlReviewHandoff(run, ['a', 'b'])?.args).not.toHaveProperty('targetId');
  });

  it('sends the plan’s SQL to database’s review, on staging’s connection, and starts nothing', async () => {
    app = await mountDeploy({ without: ['sql-review'], extra: [sqlReview] });
    await prepareStaging(app);
    const approved = watchParams(app, 'deploy.approve');
    await click('deploy.plan.openInDatabase');
    await until(() => reviewed.length === 1);
    expect(reviewed[0]).toEqual({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      targetId: CONNECTION_IDS.stagingShop,
      // The live release ran the first migration, so only the drop is pending.
      payload: { sql: 'drop table legacy_sessions', flags: [{ statement: 0, reason: 'drop' }] },
    });
    expect(app.shell.workspace.activeApplet).toBe('database');
    expect(approved).toEqual([]);
    expect(useRunStore().run?.state).toBe('awaitingApproval');
  });

  it('is hidden while database’s review isn’t there', async () => {
    app = await mountDeploy({ without: ['sql-review'] });
    await prepareStaging(app);
    expect(byTestId('deploy.plan.openInDatabase')).toBeNull();
  });
});

describe('investigating a failed deploy (workflow 9)', () => {
  it('opens database and a scratchpad on the run’s environment', async () => {
    app = await mountDeploy();
    await openFailed(app);
    const ran = watchCommands(app, ['database.openConnection', 'code.newScratchpad']);
    await click('deploy.run.investigate.database');
    await click('deploy.run.investigate.scratchpad');
    const envelope = { projectId: PROJECT_IDS.shop, environmentKey: 'staging', payload: {} };
    expect(ran).toEqual([
      { id: 'database.openConnection', args: envelope },
      { id: 'code.newScratchpad', args: envelope },
    ]);
  });

  it('links a stack frame under the release to the editor, at its line, mapped from the release', async () => {
    app = await mountDeploy();
    await openFailed(app);
    const store = useRunStore();
    const shown = store.run!;
    const root = `${shown.path}/releases/${shown.releaseId}`;
    store.run = {
      ...shown,
      failedTail: `ErrorException\n  at ${root}/app/Http/Kernel.php:42\n  at /usr/share/php/PEAR.php:7\n`,
    };
    await waitFor('deploy.run.frame.0');
    expect(byTestId('deploy.run.frame.1')).toBeNull();
    expect(textOf('deploy.run.failedTail')).toContain('/usr/share/php/PEAR.php:7');
    const ran = watchCommands(app, ['shell.openInEditor']);
    await click('deploy.run.frame.0');
    expect(ran).toEqual([
      {
        id: 'shell.openInEditor',
        args: {
          projectId: PROJECT_IDS.shop,
          environmentKey: 'staging',
          payload: { path: `${root}/app/Http/Kernel.php`, line: 42, remoteRoot: root },
        },
      },
    ]);
  });

  it('hides each action whose command is missing, and leaves frames as text', async () => {
    app = await mountDeploy({ without: ['connections', 'workbench', 'handoffs'] });
    await openFailed(app);
    const store = useRunStore();
    const shown = store.run!;
    store.run = { ...shown, failedTail: `at ${shown.path}/releases/${shown.releaseId}/app/A.php:1` };
    await until(() => textOf('deploy.run.failedTail').includes('A.php:1'));
    expect(byTestId('deploy.run.investigate.database')).toBeNull();
    expect(byTestId('deploy.run.investigate.scratchpad')).toBeNull();
    expect(byTestId('deploy.run.frame.0')).toBeNull();
    expect(byTestId('deploy.run.investigate.envKeys')).not.toBeNull();
  });

  it('names the .env keys changed since the last good deploy, never their values', async () => {
    app = await mountDeploy();
    await openFailed(app);
    const asked = watchParams(app, 'deploy.env.changedSince');
    await click('deploy.run.investigate.envKeys');
    const list = await waitFor('deploy.run.investigate.envKeys.result');
    expect(asked).toEqual([{ deployId: 'dep_seed_staging_2' }]);
    const text = list.textContent ?? '';
    expect(text).toContain('Added: MAIL_HOST');
    expect(text).toContain('Changed: APP_KEY');
    expect(text).not.toContain('Removed');
    for (const value of ['smtp.example.com', 'base64:', 'staging-db-pass'])
      expect(byTestId('deploy.run')?.textContent).not.toContain(value);
  });

  it('shows no Investigate row on a run that didn’t fail', async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('deploy.openDeploy', { payload: { deployId: 'dep_seed_staging_1' } });
    await until(() => textOf('deploy.run.state') === 'Succeeded');
    expect(byTestId('deploy.run.investigate')).toBeNull();
  });
});

describe('Open in {applet.review} from a release gate (WP 15.8)', () => {
  const run = { projectId: 'p', environmentKey: 'production' };
  const sha = 'e'.repeat(40);
  const gate = (link: string | null): ReleaseGateResult => ({
    gate: 'review',
    mode: 'required',
    state: 'stale',
    summary: 'QA: #128 has new commits since @ana’s approval',
    link,
    data: {},
  });
  const link = (commandId: string, payload: unknown) =>
    formatDeepLink({ commandId, project: 'shop', env: 'production', payload }, brand.executableName);

  it("opens the approval view the result's link names, in the run's environment", () => {
    expect(gateHandoff(run, gate(link('review.approvalFor', { sha })))).toEqual({
      command: 'review.approvalFor',
      args: { projectId: 'p', environmentKey: 'production', payload: { sha } },
    });
  });

  it('offers nothing for no link, a malformed one, or one that opens anything but the approval view', () => {
    expect(gateHandoff(run, gate(null))).toBeNull();
    expect(gateHandoff(run, gate('https://github.com/acme/shop/pull/128'))).toBeNull();
    expect(gateHandoff(run, gate(`${brand.executableName}://review/approvalFor?p=%%%`))).toBeNull();
    expect(gateHandoff(run, gate(link('deploy.deploy', { ref: 'main' })))).toBeNull();
  });
});
