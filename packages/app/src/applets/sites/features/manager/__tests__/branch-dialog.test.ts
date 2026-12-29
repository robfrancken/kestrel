import { CONNECTION_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { whyNot } from '#app/shell/__tests__/harness';
import { RUN_LOG } from '../composables/branch';
import { PLAN_DELAY_MS, useBranchStore } from '../stores/branch';
import { useSiteLogsStore } from '../stores/logs';
import {
  byTestId,
  click,
  inert,
  menuItem,
  mountSites,
  openMenu,
  otherWindow,
  PROJECT_IDS,
  settle,
  showPlan,
  showSites,
  sidebarIds,
  SITE_IDS,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 13.12a (local sites design §9, §11.1): the Run branch dialog against the mock's `sites` scenario. A sites.runBranch
// hand-off opens it pre-filled and runs nothing; Run applies the plan by its id and the dialog follows the run; a
// `fail-<step>` branch fails at that step with the run log one click away; Cancel stops a run; feature-x's dirty
// worktree is removed only with its name typed; Reset database goes through its own plan.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const PR_ARGS = {
  projectId: PROJECT_IDS.shop,
  environmentKey: 'local',
  payload: {
    branch: 'pr-128',
    remoteRef: 'refs/pull/128/head',
    pullRequest: { number: 128, author: 'ana-dev', fork: true },
  },
};

const value = (testId: string): string => (byTestId(testId) as HTMLInputElement | null)?.value ?? '';
const progressIds = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="sites.branch.progress."]')].map(
    (el) => el.dataset['testid'] ?? '',
  );

/** Opens the dialog from the shown main site's header and types a branch; resolves once its plan is in. */
async function planBranch(running: TestApp, branch: string): Promise<void> {
  await showSites(running);
  await menuItem('sites.header.runBranch');
  await waitFor('sites.branch.dialog');
  await type('sites.branch.branch', branch);
  await settle(PLAN_DELAY_MS + 50);
  await waitFor('sites.branch.plan');
  await showPlan();
}

const suggestions = (): string[] =>
  [...(byTestId('sites.branch.suggestions')?.querySelectorAll('option') ?? [])].map((option) => option.value);

// UI hunt 2026-11-15: the hint's placeholders came from the message itself, which vue-i18n read as HTML and warned about.
describe('the ref field’s hint', () => {
  it('names its placeholders, as the message and when the ref is invalid, without vue-i18n reading them as HTML', async () => {
    const warn = vi.spyOn(console, 'warn');
    app = await mountSites();
    await showSites(app);
    await menuItem('sites.header.runBranch');
    await waitFor('sites.branch.dialog');
    expect(textOf('sites.branch.hint')).toBe('A local branch, origin/<branch>, or a pull request as #<n>');
    await type('sites.branch.branch', 'a..b');
    await settle(PLAN_DELAY_MS + 50);
    expect(textOf('sites.branch.hint')).toBe(
      'Not a branch name, origin/<branch>, refs/heads/<branch> or a pull request (#<n>)',
    );
    expect(warn.mock.calls.flat().join('\n')).not.toContain('Detected HTML');
  });
});

describe('the ref field’s suggestions', () => {
  it("suggests the Project's branches and origin's, and plans the one picked", async () => {
    app = await mountSites();
    const listed = watchParams(app, 'sites.branches.refs');
    const plans = watchParams(app, 'sites.branches.plan');
    await planBranch(app, 'origin/feature-y');
    expect(listed).toEqual([{ projectId: PROJECT_IDS.shop }]);
    const list = byTestId('sites.branch.suggestions');
    expect(byTestId('sites.branch.branch')?.getAttribute('list')).toBe(list?.id);
    expect(suggestions()).toEqual([
      'feature-x',
      'main',
      'fix/checkout-totals',
      'origin/feature-y',
      'origin/release/2.4',
      'origin/dependabot/npm_and_yarn/vite-6.0.1',
    ]);
    expect(plans.at(-1)).toMatchObject({ branch: 'feature-y', remoteRef: 'refs/heads/feature-y' });
  });

  it("suggests nothing when the Project's branches can't be listed, says nothing of it, and still plans", async () => {
    // Without restarts, the scenario's crash-looping api stops at its first exit, with no notification of its own.
    app = await mountSites({ settings: { 'sites.autoRestart': false } });
    const toast = vi.spyOn(app.shell.toasts, 'show');
    const plans = watchParams(app, 'sites.branches.plan');
    await app.shell.commands.execute('sites.runBranch', {
      projectId: 'nope',
      payload: { branch: 'feature-x' },
    });
    await waitFor('sites.branch.problem');
    expect(suggestions()).toEqual([]);
    expect(toast).not.toHaveBeenCalled();
    expect(plans).toHaveLength(1);
  });
});

describe('the sites.runBranch hand-off', () => {
  it('opens the Run branch dialog pre-filled from the pull request, with its plan, and runs nothing', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.branches.apply');
    const plans = watchParams(app, 'sites.branches.plan');
    await app.shell.commands.execute('sites.runBranch', PR_ARGS);
    await waitFor('sites.branch.plan');
    await showPlan();
    expect(app.shell.workspace.activeApplet).toBe('sites');
    expect(value('sites.branch.branch')).toBe('pr-128');
    expect(textOf('sites.branch.pullRequest')).toBe('Pull request #128 by @ana-dev');
    expect(plans).toEqual([
      {
        kind: 'create',
        projectId: PROJECT_IDS.shop,
        environmentKey: 'local',
        branch: 'pr-128',
        remoteRef: 'refs/pull/128/head',
        database: 'seed',
        pullRequest: { number: 128, author: 'ana-dev', fork: true },
      },
    ]);
    expect(textOf('sites.branch.plan.step.fetch')).toContain('git fetch -- origin refs/pull/128/head');
    expect(byTestId('sites.branch.plan.step.fetch.network')).not.toBeNull();
    expect(byTestId('sites.branch.plan.step.migrate.network')).toBeNull();
    expect(textOf('sites.branch.plan.warning.fork')).toBe(
      'This runs code from @ana-dev’s fork. It runs with your own access to this computer, so only run it if you trust it.',
    );
    expect(textOf('sites.branch.plan.head')).toContain('fetched when it runs');
    // A masked .env change shows no value; the others show what changes.
    expect(textOf('sites.branch.plan.env.DATABASE_URL')).toMatch(/^DATABASE_URL\s*••••\s*value hidden$/);
    expect(textOf('sites.branch.plan.env.SESSION_DOMAIN')).toContain('removed');
    // A fork's run gets a new APP_KEY and the main checkout's secrets withheld, as the core plans it.
    expect(textOf('sites.branch.plan.env.APP_KEY')).toContain('a new key, made for this run');
    expect(byTestId('sites.branch.plan.warning.secretsWithheld')).not.toBeNull();
    expect(byTestId('sites.branch.plan.sql')).not.toBeNull();
    expect(applied).toEqual([]);
    expect(progressIds()).toEqual([]);
    expect(
      await otherWindow(app).sites.branches.get({ projectId: PROJECT_IDS.shop, branch: 'pr-128' }),
    ).toBeNull();
  });

  it('asks again with the field read afresh once it is edited, offering copy only for SQLite', async () => {
    app = await mountSites();
    const plans = watchParams(app, 'sites.branches.plan');
    await app.shell.commands.execute('sites.runBranch', PR_ARGS);
    await waitFor('sites.branch.plan');
    await showPlan();
    // UI-6: two cards, the rest under More.
    await click('sites.branch.database.more.toggle');
    const modes = [
      ...document.querySelectorAll<HTMLElement>('[role="radio"][data-testid^="sites.branch.database."]'),
    ].map((radio) => radio.dataset['testid']?.slice('sites.branch.database.'.length));
    expect(modes).toEqual(['seed', 'migrate', 'empty']);
    // The fold names only what it holds: "from migrations only" is a card above it (UI polish 2026-12-24).
    expect(textOf('sites.branch.database.more.toggle')).toContain('More: empty');
    expect(textOf('sites.branch.database.more.toggle')).not.toContain('migrations');
    await type('sites.branch.branch', 'origin/feature-y');
    await settle(PLAN_DELAY_MS + 50);
    await until(() => plans.length === 2);
    expect(plans[1]).toEqual({
      kind: 'create',
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      branch: 'feature-y',
      remoteRef: 'refs/heads/feature-y',
      database: 'seed',
    });
    expect(byTestId('sites.branch.pullRequest')).toBeNull();
    await type('sites.branch.branch', 'a..b');
    await settle(PLAN_DELAY_MS + 50);
    expect(textOf('sites.branch.hint')).toContain('Not a branch name');
    expect(byTestId('sites.branch.plan')).toBeNull();
    expect(inert('sites.branch.run')).toBe(true);
    expect(plans).toHaveLength(2);
  });

  it('needs a Project to run a branch of', async () => {
    app = await mountSites({ project: null });
    const toast = vi.spyOn(app.shell.toasts, 'show');
    await app.shell.commands.execute('sites.runBranch', { payload: { branch: 'feature-x' } });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    expect(useBranchStore().open).toBe(false);
  });
});

describe('running a branch', () => {
  it('applies the plan by its id, follows each step, and shows the new branch site', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.branches.apply');
    await planBranch(app, 'feature-y');
    const planId = useBranchStore().plan?.planId;
    await click('sites.branch.run');
    await until(() => progressIds().length > 0);
    expect(applied).toEqual([{ planId }]);
    expect(byTestId('sites.branch.plan')).toBeNull();
    await until(() => textOf('sites.branch.outcome') === 'feature-y is ready.');
    // The hunt of 2026-11-19: once the branch site exists, the finished dialog still says what ran, not Update.
    expect(textOf('sites.branch.dialog')).toContain('Run a branch of shop');
    expect(textOf('sites.branch.dialog')).toContain('It runs beside shop');
    expect(textOf('sites.branch.dialog')).not.toContain('Update');
    const steps = useBranchStore().ran?.steps.map((s) => s.id) ?? [];
    expect(steps).toContain('setup.1');
    expect(progressIds()).toEqual(steps.map((id) => `sites.branch.progress.${id}`));
    expect(
      steps.every((id) => byTestId(`sites.branch.progress.${id}`)?.getAttribute('data-state') === 'done'),
    ).toBe(true);
    await click('sites.branch.showSite');
    await until(() => textOf('sites.header.name') === 'feature-y');
    expect(byTestId('sites.branch.dialog')).toBeNull();
    // Nested under its main site, after feature-x.
    const id = useBranchStore().run?.siteId ?? '';
    await until(() => sidebarIds('project').includes(id));
    expect(sidebarIds('project')).toEqual([SITE_IDS.shop, SITE_IDS.featureX, id]);
    // A row's title gives its full text; a branch row's names the branch (the hunt of 2026-11-19).
    expect(byTestId(`sites.sidebar.site.${id}`)?.getAttribute('title')).toBe(
      'feature-y, a branch site of shop',
    );
    expect(byTestId(`sites.sidebar.site.${SITE_IDS.shop}`)?.getAttribute('title')).toBe('shop');
    expect(textOf('sites.branch.line.branch')).toContain('feature-y');
    expect(textOf('sites.branch.line.worktree')).toContain('shop.worktrees/feature-y');
  });

  it('names a failed step with the core’s reason, and shows the run log in one click', async () => {
    app = await mountSites();
    await planBranch(app, 'fail-migrate');
    await click('sites.branch.run');
    await until(() => textOf('sites.branch.outcome') === 'Migrate failed.');
    expect(textOf('sites.branch.failure')).toBe('Migrate failed');
    expect(byTestId('sites.branch.progress.migrate')?.getAttribute('data-state')).toBe('failed');
    expect(byTestId('sites.branch.progress.seed')?.getAttribute('data-state')).toBe('pending');
    const siteId = useBranchStore().run?.siteId;
    await click('sites.branch.log');
    await waitFor('sites.logs.view');
    const logs = useSiteLogsStore();
    expect(logs.target).toEqual({ siteId, process: RUN_LOG });
    await until(() => logs.view.lines.some((line) => line.text.includes('Migrate failed: exit code 1')));
    expect(byTestId(`sites.logs.process.${RUN_LOG}`)?.getAttribute('data-state')).toBe('checked');
    // The branch line says where the run stopped.
    expect(textOf('sites.branch.line.run')).toBe('The run failed at Migrate');
  });

  it('cancels the run it applied, marking the step it stopped', async () => {
    app = await mountSites();
    await planBranch(app, 'slow-one');
    const cancels = watchParams(app, 'sites.branches.cancel');
    await click('sites.branch.run');
    await waitFor('sites.branch.cancel');
    await click('sites.branch.cancel');
    await until(() => textOf('sites.branch.outcome').startsWith('Cancelled at'));
    expect(cancels).toEqual([{ runId: useBranchStore().run?.runId }]);
    expect(byTestId('sites.branch.cancel')).toBeNull();
    expect(
      [...document.querySelectorAll('[data-testid^="sites.branch.progress."]')].some(
        (el) => el.getAttribute('data-state') === 'cancelled',
      ),
    ).toBe(true);
  });

  it('reviews the plan again when it changed before Run', async () => {
    app = await mountSites();
    await planBranch(app, 'feature-y');
    expect(byTestId('sites.branch.plan.warning.noConnection')).toBeNull();
    await otherWindow(app).projects.unlink({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.localSqlite,
    });
    await click('sites.branch.run');
    await waitFor('sites.branch.changed');
    await waitFor('sites.branch.plan.warning.noConnection');
    expect(progressIds()).toEqual([]);
  });
});

describe('a branch site', () => {
  it('shows its branch, the commit it serves and its worktree', async () => {
    app = await mountSites();
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.featureX}`);
    await waitFor('sites.branch.line');
    expect(textOf('sites.branch.line.branch')).toContain('feature-x');
    expect(textOf('sites.branch.line.head')).toContain('3f2a1c0');
    expect(textOf('sites.branch.line.head')).toContain('Add the refunds page');
    expect(textOf('sites.branch.line.worktree')).toContain('/Users/dev/Code/shop.worktrees/feature-x');
    expect(byTestId('sites.branch.line.run')).toBeNull();
    await openMenu();
    expect(byTestId('sites.header.openFolder')).not.toBeNull();
    expect(byTestId('sites.header.runBranch')).toBeNull();
  });

  it('is removed only once its dirty worktree’s name is typed, and keeps its git branch', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.branches.apply');
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.featureX}`);
    await click('sites.branch.line.remove');
    await waitFor('sites.branch.plan');
    await showPlan();
    expect(textOf('sites.branch.plan.warning.dirtyWorktree')).toContain('aren’t committed');
    expect(textOf('sites.branch.plan.keepsBranch')).toContain('never deletes a branch');
    expect(textOf('sites.branch.plan.step.removeWorktree')).toContain('--force');
    expect(inert('sites.branch.run')).toBe(true);
    await type('sites.branch.typed', 'feature');
    expect(inert('sites.branch.run')).toBe(true);
    await type('sites.branch.typed', 'feature-x');
    expect(inert('sites.branch.run')).toBe(false);
    const planId = useBranchStore().plan?.planId;
    await click('sites.branch.run');
    await click('projects.confirm.run');
    await until(() => textOf('sites.branch.outcome') === 'feature-x is removed. The git branch stays.');
    expect(applied).toEqual([{ planId, typed: 'feature-x' }]);
    await until(() => !sidebarIds('project').includes(SITE_IDS.featureX));
    expect(byTestId('sites.branch.showSite')).toBeNull();
  });

  // Review Phase 2 plan §1.2 item 1: run branch on a branch that runs already plans an update to its new head.
  it('updates it to its new head when its branch is run again, keeping its database', async () => {
    app = await mountSites();
    const plans = watchParams(app, 'sites.branches.plan');
    await app.shell.commands.execute('sites.runBranch', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      payload: { branch: 'feature-x' },
    });
    await waitFor('sites.branch.plan');
    await showPlan();
    expect(plans).toEqual([{ kind: 'update', siteId: SITE_IDS.featureX }]);
    expect(textOf('sites.branch.dialog')).toContain('Update feature-x');
    expect(byTestId('sites.branch.database')).toBeNull();
    expect(textOf('sites.branch.plan.step.checkout')).toContain('Check out the new commit');
    expect(textOf('sites.branch.plan.step.restart')).toContain('Restart the site');
    expect(textOf('sites.branch.run')).toBe('Update branch site');
    await click('sites.branch.run');
    await until(() => textOf('sites.branch.outcome') === 'feature-x runs the new commit.');
  });

  it('resets its database through the reset plan, from review’s hand-off', async () => {
    app = await mountSites();
    await app.shell.commands.execute('sites.resetBranchDatabase', { payload: { siteId: SITE_IDS.featureX } });
    await waitFor('sites.branch.plan');
    await showPlan();
    expect(textOf('sites.header.name')).toBe('feature-x');
    expect(textOf('sites.branch.plan.step.database')).toContain('Recreate the database');
    expect(byTestId('sites.branch.typed')).toBeNull();
    await click('sites.branch.run');
    await click('projects.confirm.run');
    await until(() => textOf('sites.branch.outcome') === 'The database of feature-x is reset.');
  });

  it('removes the shown branch site from the palette command', async () => {
    app = await mountSites();
    await showSites(app);
    // On a site that isn't a branch's, the palette says why it's off (the follow-up to UI clarity audit 2, item 33).
    await click(`sites.sidebar.site.${SITE_IDS.shop}`);
    expect(whyNot(app, 'sites.removeBranch')).toBe('sites.whyNot.notBranch');
    await click(`sites.sidebar.site.${SITE_IDS.featureX}`);
    expect(whyNot(app, 'sites.removeBranch')).toBeNull();
    await app.shell.commands.execute('sites.removeBranch');
    await waitFor('sites.branch.plan');
    await showPlan();
    await waitFor('sites.branch.plan.step.removeWorktree');
    expect(useBranchStore().subject).toEqual({ kind: 'remove', siteId: SITE_IDS.featureX });
  });
});
