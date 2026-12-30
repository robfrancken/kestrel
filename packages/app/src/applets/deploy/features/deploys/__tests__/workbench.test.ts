import { afterEach, describe, expect, it } from 'vitest';

import { whyNot } from '#app/shell/__tests__/harness';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';
import { useRunStore } from '../stores/run';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountDeploy,
  otherWindow,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  showDeploy,
  showTab,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// WP 15.5 (deploy applet design §4): the workbench against the mock's `deploy` scenario. The sidebar's environments,
// the empty states, the recipe approval (main's box, the coordinator's change to D3), a deploy from the sheet through
// prepare, its plan and approval to success, Releases with rollback, the Recipe form's validation and save, and Checks
// with Clear stale deploy lock.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const state = (): string => textOf('deploy.run.state');

describe('the sidebar', () => {
  it('lists the Project’s environments with their Server and path, and the last run in words', async () => {
    app = await mountDeploy();
    await showDeploy(app);
    await waitFor('deploy.sidebar.target.production');
    // UI design pass (board OrbEnv): each environment's state in words; where it deploys to is on its page.
    // v2 (board OrbEnv): a Failed badge, its sentence the tooltip; elsewhere a dot with the state for screen readers.
    expect(textOf('deploy.sidebar.target.staging.state')).toBe('Failed');
    expect(byTestId('deploy.sidebar.target.staging.state')?.getAttribute('title')).toBe('Last deploy failed');
    expect(textOf('deploy.sidebar.target.local.state')).toBe('No server');
    expect(byTestId('deploy.sidebar.target.local')).not.toBeNull();
  });

  // {applet.deploy} polish (from #603, board OrbEnv): a small coloured dot and the plain name, not a tinted pill.
  it('shows each environment by its plain name, with its icon in its colour on staging and production', async () => {
    app = await mountDeploy();
    await showDeploy(app);
    const staging = await waitFor('deploy.sidebar.target.staging');
    expect(staging.querySelector('[data-testid^="shared.environmentBadge"]')).toBeNull();
    expect(staging.querySelector('svg')?.getAttribute('style')).toContain('var(--env-staging)');
    expect(textOf('deploy.sidebar.target.staging')).toMatch(/^Staging/);
    expect(byTestId('deploy.sidebar.target.local')?.querySelector('svg')?.getAttribute('style')).toContain(
      'var(--color-text-3)',
    );
  });

  it('shows the window’s own environment first (the status bar’s rung is in the browser spec)', async () => {
    app = await mountDeploy({ environment: 'production' });
    await showDeploy(app, 'deploy.target.production');
    expect(byTestId('deploy.sidebar.target.production')?.getAttribute('aria-current')).toBe('true');
  });
});

// Hunt 4, finding 15: a Project is a workspace. Switching Project leaves another Project's Server page, and the
// window's saved state forgets it, so a reload doesn't bring it back.
describe('a Server page and the window’s Project', () => {
  it('goes when the window switches Project, and isn’t saved for the next reload', async () => {
    app = await mountDeploy({ project: null });
    await showDeploy(app);
    await click(`deploy.sidebar.server.${SAVED_SERVER_IDS.lockout1}`);
    await waitFor('deploy.server');
    expect(useDeployUiStore().server?.serverId).toBe(SAVED_SERVER_IDS.lockout1);
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
    await until(() => byTestId('deploy.server') === null);
    expect(useDeployUiStore().server).toBeNull();
    const saved = useWorkspaceStore().applets['deploy']?.data as { serverId?: unknown } | undefined;
    expect(saved?.serverId ?? null).toBeNull();
  });
});

describe('the environment page', () => {
  // The hunt of 2026-11-19: under the environment's name, the badge says its kind, not the name again.
  it("says the environment's kind under its own name, and only when the name doesn't say it", async () => {
    app = await mountDeploy({ environment: 'fleet' });
    await showDeploy(app, 'deploy.target.fleet');
    expect(textOf('deploy.toolbar.kind')).toBe('Staging');
    expect(textOf('deploy.toolbar')).toContain('Fleet');
  });

  it('leaves the kind out when the name already says it', async () => {
    app = await mountDeploy({ environment: 'staging' });
    await showDeploy(app, 'deploy.target.staging');
    expect(textOf('deploy.toolbar')).toContain('Staging');
    expect(byTestId('deploy.toolbar.kind')).toBeNull();
  });

  it('says the last deploy failed, with See what happened, under its tabs, Overview first', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    expect(textOf('deploy.target.failed')).toContain('The last deploy failed at Build 2');
    expect(textOf('deploy.target.footer')).toContain('shop-staging · /var/www/shop-staging');
    const tabs = [...document.querySelectorAll('[data-testid^="deploy.tabs."]')].map((tab) =>
      tab.textContent?.trim(),
    );
    expect(tabs).toEqual(['Overview', 'Releases', 'Recipe', 'Checks', 'Logs', 'Push to deploy']);
    // {applet.deploy} polish (from #603): no "← Staging" on Staging's own page.
    expect(byTestId('deploy.target.back')).toBeNull();
    await showTab('releases');
    await waitFor('deploy.releases');
    await showTab('activity');
    await waitFor('deploy.activity');
    await click('deploy.target.failed.open');
    await waitFor('deploy.run');
    expect(useDeployUiStore().runId).toBe(useTargetsStore().target('staging')?.lastRun?.deployId);
  });
});

// UI design pass v2 (board OrbEnv): what is live and the checks, as the Overview's two cards. The checks ring fills only
// once Run checks has run: opening the page runs nothing on the server.
describe('the Overview’s cards', () => {
  it('shows what is live, and the checks only once they have run, then opens Checks', async () => {
    app = await mountDeploy({ environment: 'production' });
    await showDeploy(app, 'deploy.target.production');
    await waitFor('deploy.toolbar.live');
    expect(textOf('deploy.toolbar.live')).toContain('Live now');
    expect(textOf('deploy.overview.checks')).toContain('Not run yet');
    const inspected = watchParams(app, 'deploy.inspect');
    expect(inspected).toEqual([]);
    await click('deploy.toolbar.more');
    await click('deploy.toolbar.checks');
    await waitFor('deploy.checks.row.lock');
    await showTab('activity');
    await waitFor('deploy.overview.checks');
    expect(byTestId('deploy.overview.checks')?.querySelector('[data-slot="progress-ring"]')).not.toBeNull();
    expect(textOf('deploy.overview.checks.first')).toContain('Lock');
    await click('deploy.overview.checks.open');
    await waitFor('deploy.checks');
  });
});

describe('what waits to go out', () => {
  it('lists the commits on develop since the live release, with their authors, newest first', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.pending.list');
    expect(textOf('deploy.pending')).toContain('Waiting to go out');
    const rows = [...byTestId('deploy.pending.list')!.querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Show the shipping date on order pages');
    expect(rows[0]).toContain('Sam Rivera');
    expect(rows[1]).toContain('Drop the legacy sessions table');
    expect(byTestId('deploy.pending.more')).toBeNull();
    expect(textOf('deploy.pending.source')).toBe('Listed from this computer’s copy of develop.');
  });

  it('flags the destructive migration on its commit, naming it in the badge’s tooltip', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.pending.list');
    const flagged = byTestId('deploy.pending.list')!.querySelectorAll(
      '[data-testid="deploy.pending.destructive"]',
    );
    expect(flagged).toHaveLength(1);
    expect(flagged[0]?.closest('li')?.textContent).toContain('Drop the legacy sessions table');
    expect(flagged[0]?.textContent?.trim()).toBe('Deletes data');
    expect(flagged[0]?.getAttribute('title')).toBe(
      'Its migration 2026_10_19_084200_drop_legacy_sessions_table can delete data',
    );
  });
});

describe('the empty states', () => {
  it('says deploys belong to a Project without one, and offers to open a folder when there are none', async () => {
    app = await mountDeploy({ project: null });
    app.mock.state.projectRecords.clear();
    await showDeploy(app, 'deploy.empty.noProject');
    expect(textOf('deploy.empty.noProject')).toContain('Deploys belong to a Project');
    // The applet's first screen (board PatEmpty): its icon over the heading, and no sentence. The title bar names the
    // applet, so the empty state doesn't (calm-UI pass 10).
    expect(
      byTestId('deploy.empty.noProject')?.querySelector('[data-slot="empty-state-icon"]'),
    ).not.toBeNull();
    expect(
      byTestId('deploy.empty.noProject')?.querySelector('[data-slot="empty-state-description"]'),
    ).toBeNull();
    expect(byTestId('deploy.empty.noProject.action')?.textContent).toContain('Open a project folder…');
    // The hunt of 2026-11-18: the empty list of environments says so, as the other applets' side panels do.
    expect(textOf('deploy.sidebar.empty')).toBe('No environments yet');
    // UI clarity audit 2, item 30: with no environment to deploy to, Deploy… is off, as Roll back is.
    expect(app.shell.commands.enabled('deploy.deploy')).toBe(false);
    expect(app.shell.commands.enabled('deploy.rollback')).toBe(false);
  });

  // UI clarity audit 2, item 21: with Projects there, the way in is choosing one, not making another.
  it('offers Choose a Project… when Projects exist but the window has none', async () => {
    app = await mountDeploy({ project: null });
    await showDeploy(app, 'deploy.empty.noProject');
    await until(
      () => byTestId('deploy.empty.noProject.action')?.textContent?.includes('Choose a Project…') === true,
    );
    await click('deploy.empty.noProject.action');
    await waitFor('projects.picker.menu');
  });

  // Review of #568: a Project whose folder is missing can't be chosen, so it doesn't count.
  it('offers to open a folder when the only Project left has a missing folder', async () => {
    app = await mountDeploy({ project: null });
    app.mock.state.projectRecords.delete(PROJECT_IDS.shop);
    app.mock.state.projectRecords.delete(PROJECT_IDS.broken);
    await showDeploy(app, 'deploy.empty.noProject');
    expect(byTestId('deploy.empty.noProject.action')?.textContent).toContain('Open a project folder…');
  });

  it('offers to add an environment the recipe has no entry for, in the Recipe tab', async () => {
    app = await mountDeploy({ environment: 'local' });
    await showDeploy(app, 'deploy.empty.noSettings');
    expect(textOf('deploy.empty.noSettings')).toContain('doesn’t say where Local deploys to');
    await click('deploy.empty.noSettings.action');
    expect(await waitFor('deploy.recipe.env.local.path')).not.toBeNull();
  });
});

describe('the recipe approval', () => {
  it('lists the commands of a recipe this machine hasn’t allowed, and Review and allow… asks main', async () => {
    app = await mountDeploy({ environment: 'production' });
    await showDeploy(app, 'deploy.approval');
    expect(textOf('deploy.approval.commands')).toContain('php artisan migrate --force');
    const asked = watchParams(app, 'deploy.recipe.approve');
    await click('deploy.approval.review');
    await until(() => byTestId('deploy.approval') === null);
    expect(asked).toEqual([{ projectId: PROJECT_IDS.shop, environmentKey: 'production' }]);
  });

  it('asks main when Deploy is refused for an unapproved recipe, then tries again', async () => {
    app = await mountDeploy({ environment: 'production' });
    await showDeploy(app, 'deploy.approval');
    const toasts = watchToasts(app);
    const asked = watchParams(app, 'deploy.recipe.approve');
    const started = watchParams(app, 'deploy.start');
    await click('deploy.toolbar.deploy');
    expect(((await waitFor('deploy.sheet.ref')) as HTMLInputElement).value).toBe('main');
    await click('deploy.sheet.start');
    await until(() => started.length === 2);
    expect(asked).toHaveLength(1);
    // Allowed, the second try meets the teammate's abandoned lock: worded from the refusal's data, the sheet stays.
    await until(() => toasts.length === 1);
    expect(toasts[0]?.reason).toMatch(/^Another deploy holds the server lock: sam,/);
    expect(byTestId('deploy.sheet')).not.toBeNull();
  });
});

describe('a deploy', () => {
  it('prepares from the sheet, streams its steps, waits on its plan and goes live once approved', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await click('deploy.toolbar.deploy');
    expect(((await waitFor('deploy.sheet.ref')) as HTMLInputElement).value).toBe('develop');
    await click('deploy.sheet.start');
    await waitFor('deploy.run.step.fetch');
    await until(() => byTestId('deploy.plan') !== null);
    // UI design pass v2 (board OrbPlan): what happens, as a timeline of numbered steps; the steps so far and the log
    // open from the Commits card's Build log. No stat tiles: the steps and the Commits card say their counts (calm-UI
    // pass 11).
    expect(textOf('deploy.plan.steps')).toContain('Switch the site to the new release');
    expect(byTestId('deploy.plan.stats')).toBeNull();
    expect(byTestId('deploy.run.step.fetch')).toBeNull();
    await click('deploy.plan.buildLog');
    expect(textOf('deploy.run.step.build:1')).toContain('composer install');
    expect(byTestId('deploy.run.step.fetch')?.dataset['state']).toBe('ok');
    expect(textOf('deploy.plan')).toContain('Deploy develop to Staging');
    expect(textOf('deploy.plan.rung')).toBe('Deploys here: confirm (default)');
    // The log is virtualised (no rows in a DOM without layout): what it holds.
    expect(useRunStore().log.lines.join('\n')).toContain('$ composer install');
    const approved = watchParams(app, 'deploy.approve');
    await click('deploy.plan.approve');
    await click('projects.confirm.run');
    await until(() => state() === 'Succeeded');
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({ deployId: useRunStore().run?.deployId });
    expect(byTestId('deploy.run.step.switch')?.dataset['state']).toBe('ok');
    expect(byTestId('deploy.run.cancel')).toBeNull();
  });

  it('shows the release gates, and asks why before deploying past an unmet required one (WP 15.8)', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await click('deploy.toolbar.deploy');
    await waitFor('deploy.sheet.ref');
    await click('deploy.sheet.start');
    await until(() => byTestId('deploy.plan') !== null);
    expect(byTestId('deploy.plan.gates')).toBeNull();
    // What the core's plan carries when a required gate can't reach GitHub (the mock has no release gates).
    const store = useRunStore();
    const plan = store.run!.plan!;
    store.run = {
      ...store.run!,
      plan: {
        ...plan,
        warnings: [...plan.warnings, 'gateNotMet'],
        rung: { rung: 'typed', source: 'gate', team: null },
        gates: [
          {
            gate: 'review',
            mode: 'required',
            state: 'unknown',
            summary: 'QA: not signed in to github.com <b>x</b>',
            link: null,
            data: {},
          },
          {
            gate: 'other',
            mode: 'advisory',
            state: 'approved',
            summary: 'Other: fine',
            link: null,
            data: {},
          },
        ],
      },
    };
    await waitFor('deploy.plan.gates');
    expect(textOf('deploy.plan.gate.review')).toContain('Not met');
    expect(textOf('deploy.plan.gate.review')).toContain('required');
    // GitHub's text is shown as text, never as HTML.
    expect(textOf('deploy.plan.gate.review')).toContain('QA: not signed in to github.com <b>x</b>');
    expect(textOf('deploy.plan.gate.other')).toContain('Approved');
    expect(textOf('deploy.plan.warning.gateNotMet')).toContain('A required release gate isn’t met');
    expect(textOf('deploy.plan.rung')).toBe('Deploys here: type to confirm (release gate)');
    expect(inert('deploy.plan.approve')).toBe(true);
    await type('deploy.plan.overrideReason', '   ');
    expect(inert('deploy.plan.approve')).toBe(true);
    const approved = watchParams(app, 'deploy.approve');
    await type('deploy.plan.overrideReason', 'Hotfix for the outage');
    expect(inert('deploy.plan.approve')).toBe(false);
    await click('deploy.plan.approve');
    await click('projects.confirm.run');
    await until(() => approved.length === 1);
    expect(approved[0]).toMatchObject({ overrideReason: 'Hotfix for the outage' });
  });

  it('names a failed run’s step, exit code and last lines', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await waitFor('deploy.activity.row.dep_seed_staging_2');
    expect(textOf('deploy.activity.row.dep_seed_staging_2')).toContain('Failed · Build 2');
    // UI hunt 2026-11-15: a title cut short in a narrow card says itself on hover.
    expect(byTestId('deploy.activity.row.dep_seed_staging_2.title')?.getAttribute('title')).toBe(
      'Show the shipping date on order pages',
    );
    await click('deploy.activity.row.dep_seed_staging_2');
    await waitFor('deploy.run.failure');
    // v2 (board OrbDeployFail): "Failed at <step>", the exit code as a chip, and whether anything went live.
    expect(textOf('deploy.run.failure')).toContain('Failed at Build 2');
    expect(textOf('deploy.run.failure')).toContain('exit code 1');
    expect(byTestId('deploy.run.failedTail')).not.toBeNull();
    expect(byTestId('deploy.run.investigate')).not.toBeNull();
    expect(byTestId('deploy.run.log')).toBeNull();
    await click('deploy.run.showLog');
    expect(byTestId('deploy.run.log')).not.toBeNull();
    expect(byTestId('deploy.run.again')).not.toBeNull();
    await click('deploy.run.back');
    expect(await waitFor('deploy.target.staging')).not.toBeNull();
  });

  it('discards a plan waiting for approval', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    const id = (
      await otherWindow(app).deploy.start({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' })
    ).deployId;
    useDeployUiStore().openRun(id);
    await until(() => byTestId('deploy.plan') !== null, 15_000);
    // UI clarity audit 2, item 30: the header's button and the palette both say Discard plan while it waits.
    expect(textOf('deploy.plan.discard')).toContain('Discard plan');
    // UI design pass (board OrbPlan): the plan is the page, so Discard plan is its one Discard.
    expect(byTestId('deploy.run.cancel')).toBeNull();
    expect(app.shell.commands.enabled('deploy.discardPlan')).toBe(true);
    expect(app.shell.commands.enabled('deploy.cancel')).toBe(false);
    expect(app.shell.commands.enabled('deploy.deploy')).toBe(true);
    // The palette says why ⌘. isn't Cancel deploy here, and later why neither runs.
    // The reason names Discard plan by the command's own title (#573 follow-up).
    expect(whyNot(app, 'deploy.cancel')).toEqual({
      key: 'deploy.whyNot.awaitingApproval',
      params: { command: 'deploy.command.discardPlan' },
    });
    expect(whyNot(app, 'deploy.discardPlan')).toBeNull();
    await click('deploy.plan.discard');
    await until(() => state() === 'Discarded');
    expect(whyNot(app, 'deploy.cancel')).toBe('deploy.whyNot.finished');
    expect(whyNot(app, 'deploy.discardPlan')).toBe('deploy.whyNot.noPlan');
  });
});

describe('releases', () => {
  it('lists the server’s releases with the live one marked, and rolls back to a kept one', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    const { releases } = await otherWindow(app).deploy.releases.list({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    });
    const [live, older] = releases.items;
    await showTab('releases');
    await waitFor(`deploy.releases.row.${live!.releaseId}`);
    expect(textOf(`deploy.releases.row.${live!.releaseId}`)).toContain('Live');
    expect(byTestId(`deploy.releases.rollback.${live!.releaseId}`)).toBeNull();
    // v2 (board OrbEnv): what is live is the Overview's first card; here, the live release's row names its branch.
    expect(textOf(`deploy.releases.row.${live!.releaseId}`)).toContain('develop');
    await click(`deploy.releases.rollback.${older!.releaseId}`);
    await until(() => byTestId('deploy.plan') !== null);
    expect(textOf('deploy.plan')).toContain(`Roll Staging back to ${older!.releaseId}`);
    // v2 (board OrbRollback): what is live → what goes live, the steps, and that migrations stay; no stat tiles.
    expect(textOf('deploy.plan.rollbackFrom')).toContain(live!.releaseId);
    expect(textOf('deploy.plan.rollbackFrom')).toContain('Goes live');
    expect(byTestId('deploy.plan.stats')).toBeNull();
    expect(byTestId('deploy.plan.step.switch')?.textContent).toContain('Instant');
    expect(byTestId('deploy.plan.warning.migrationsNotUndone')).not.toBeNull();
  });
});

describe('the recipe', () => {
  it('validates inline from the contract and saves to the project file', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('recipe');
    await click('deploy.recipe.edit');
    await type('deploy.recipe.php', 'eight');
    expect(textOf('deploy.recipe.php.error')).toBe('A PHP version such as 8.3.');
    expect(inert('deploy.recipe.save')).toBe(true);
    await type('deploy.recipe.php', '8.4');
    expect(byTestId('deploy.recipe.php.error')).toBeNull();
    expect(textOf('deploy.recipe.file')).toContain('project.json');
    const saved = watchParams(app, 'deploy.recipe.save');
    await click('deploy.recipe.save');
    await until(() => saved.length === 1);
    const section = (saved[0] as { section: { recipe: { php: string; site?: unknown } } }).section;
    expect(section.recipe.php).toBe('8.4');
    // Saved, the tab goes back to the summary.
    await waitFor('deploy.recipe.summary');
  });

  // 2.66.0: migration previews beyond Laravel's, each with what it shows and its limits.
  it('previews a Prisma or Doctrine app’s migrations too, and saves the choice with its command', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('recipe');
    await click('deploy.recipe.edit');
    await waitFor('deploy.recipe.migratePreview');
    await click('deploy.recipe.migratePreview.doctrine');
    expect(textOf('deploy.recipe.migratePreview.hint')).toContain('read-only session');
    await click('deploy.recipe.migratePreview.prisma');
    expect(textOf('deploy.recipe.migratePreview.hint')).toContain('migration.sql');
    await type('deploy.recipe.migrateRun', 'npx prisma migrate deploy');
    const saved = watchParams(app, 'deploy.recipe.save');
    await click('deploy.recipe.save');
    await until(() => saved.length === 1);
    const { recipe } = (saved[0] as { section: { recipe: { migrate?: unknown } } }).section;
    expect(recipe.migrate).toEqual({ run: 'npx prisma migrate deploy', preview: 'prisma' });
  });

  // UI design pass v2 (board OrbRecipe): the saved recipe reads as a summary first, and the form is behind Edit recipe.
  it('shows the saved recipe as a read-only summary, and Edit recipe opens the form; Cancel goes back', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('recipe');
    await waitFor('deploy.recipe.summary');
    expect(byTestId('deploy.recipe.form')).toBeNull();
    expect(textOf('deploy.recipe.summary.code')).toContain('Getting the code');
    expect(textOf('deploy.recipe.summary.live')).toContain('Going live');
    expect(textOf('deploy.recipe.summary.smoke')).toMatch(/\d+ checks?/);

    await click('deploy.recipe.edit');
    await waitFor('deploy.recipe.php');
    await click('deploy.recipe.cancel');
    await waitFor('deploy.recipe.summary');
    await click('deploy.recipe.addStep');
    await waitFor('deploy.recipe.form');
  });
});

describe('the recipe’s smoke checks', () => {
  it('adds, edits and removes checks, validated by the contract before save', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('recipe');
    await click('deploy.recipe.edit');
    expect(((await waitFor('deploy.recipe.smoke.0.name')) as HTMLInputElement).value).toBe(
      'Users table answers',
    );
    expect(((await waitFor('deploy.recipe.smoke.0.value')) as HTMLInputElement).value).toBe('0');
    await click('deploy.recipe.smoke.1.remove');
    await click('deploy.recipe.smoke.add');
    await type('deploy.recipe.smoke.2.id', 'Not an id');
    expect(textOf('deploy.recipe.smoke.2.id.error')).not.toBe('');
    expect(inert('deploy.recipe.save')).toBe(true);
    await type('deploy.recipe.smoke.2.id', 'config');
    await type('deploy.recipe.smoke.2.name', 'Config cached');
    await click('deploy.recipe.smoke.2.kind.code');
    expect(((await waitFor('deploy.recipe.smoke.2.expect')) as HTMLSelectElement).value).toBe('noException');
    await type('deploy.recipe.smoke.2.expect', 'truthy');
    await type('deploy.recipe.smoke.2.text', 'return app()->configurationIsCached();');
    expect(byTestId('deploy.recipe.smoke.2.id.error')).toBeNull();
    const saved = watchParams(app, 'deploy.recipe.save');
    await click('deploy.recipe.save');
    await until(() => saved.length === 1);
    const { recipe } = (saved[0] as { section: { recipe: { smoke?: { checks: { id: string }[] } } } })
      .section;
    expect(recipe.smoke?.checks.map((check) => check.id)).toEqual(['users', 'orders-today', 'config']);
    expect(recipe.smoke?.checks[2]).toEqual({
      id: 'config',
      name: 'Config cached',
      kind: 'code',
      code: 'return app()->configurationIsCached();',
      expect: 'truthy',
    });
  });

  it('stops adding at the contract’s limit, saying why', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('recipe');
    await click('deploy.recipe.edit');
    for (let i = 3; i < 20; i++) await click('deploy.recipe.smoke.add');
    expect(inert('deploy.recipe.smoke.add')).toBe(true);
    expect(reasonOf('deploy.recipe.smoke.add')).toContain('20');
  });
});

describe('the recipe’s environment overrides', () => {
  it('shows each environment’s overrides in its fold, and saves the ones set', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('recipe');
    await click('deploy.recipe.edit');
    expect(textOf('deploy.recipe.env.staging.overrides')).toBe('Overrides for Staging');
    expect(((await waitFor('deploy.recipe.overrides.staging.health')) as HTMLSelectElement).value).toBe('on');
    expect(((await waitFor('deploy.recipe.overrides.staging.healthUrl')) as HTMLInputElement).value).toBe(
      'https://staging.shop.example.com/up',
    );
    await type('deploy.recipe.overrides.staging.build', 'composer install');
    await type('deploy.recipe.overrides.staging.health', 'off');
    expect(byTestId('deploy.recipe.overrides.staging.healthUrl')).toBeNull();
    await type('deploy.recipe.overrides.production.afterSwitch', 'php artisan up\u0007');
    expect(textOf('deploy.recipe.overrides.production.afterSwitch.error')).not.toBe('');
    await type('deploy.recipe.overrides.production.afterSwitch', '');
    const saved = watchParams(app, 'deploy.recipe.save');
    await click('deploy.recipe.save');
    await until(() => saved.length === 1);
    const { environments } = (
      saved[0] as { section: { environments: Record<string, { overrides?: unknown }> } }
    ).section;
    expect(environments['staging']?.overrides).toEqual({ build: ['composer install'], healthCheck: null });
    expect(environments['production']?.overrides).toBeUndefined();
  });
});

describe('checks', () => {
  it('runs the read-only checks and breaks an abandoned lock', async () => {
    app = await mountDeploy({ environment: 'production' });
    await showDeploy(app, 'deploy.target.production');
    await click('deploy.toolbar.more');
    await click('deploy.toolbar.checks');
    await waitFor('deploy.checks.row.lock');
    // UI design pass v2 (board OrbChecks): the ones that don't pass first as cards; the first four that pass in a list
    // card, the rest folded into "N more pass".
    expect(textOf('deploy.checks.summary')).toMatch(/^\d+ of \d+ pass$/);
    expect(textOf('deploy.checks.checked')).toContain('Checked just now.');
    expect(textOf('deploy.checks.row.git')).toContain('git');
    expect(byTestId('deploy.checks.row.disk')).toBeNull();
    await click('deploy.checks.passed.toggle');
    expect(textOf('deploy.checks.row.disk')).toContain('Free disk');
    expect(textOf('deploy.checks.row.lock.lock')).toContain('prepared');
    const broken = watchParams(app, 'deploy.lock.break');
    await click('deploy.checks.breakLock');
    await click('projects.confirm.run').catch(() => undefined);
    await until(() => broken.length === 1);
    expect(broken[0]).toEqual({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
      deployId: 'dep_seed_sam_5',
    });
  });
});
