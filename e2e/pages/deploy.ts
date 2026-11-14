import { expect, type Locator, type Page } from '@playwright/test';

// The deploy applet (deploy applet design §4; UI design pass, boards OrbEnv and OrbPlan): the list of environments, an
// environment's page (its header with Deploy and the ··· menu's Roll back… and Run checks, the notice, Recent deploys)
// and its details page's tabs (Releases, Recipe, Checks, Environment, Logs, CI), the recipe's approval, the Deploy
// sheet, the plan page a run waits on, and a run's header, steps, log and Servers, approved through the safety ladder's
// dialog. Deploy Phase 2 (plan PR 17): the Environment
// tab's `.env` editor, and the Server page: its Overview, sections, managed files with their drift, Review changes and
// the job a change set starts.

export type DeployTab = 'activity' | 'releases' | 'recipe' | 'checks' | 'environment' | 'logs' | 'ci';
export type ServerTab =
  | 'overview'
  | 'sites'
  | 'php'
  | 'services'
  | 'workers'
  | 'cron'
  | 'firewall'
  | 'backups'
  | 'heartbeats'
  | 'audit'
  | 'activity'
  | 'provision';

export class DeployApplet {
  readonly workbench: Locator;
  readonly approval: Locator;
  readonly state: Locator;
  readonly log: Locator;
  readonly plan: Locator;
  readonly failure: Locator;
  readonly failedTail: Locator;
  readonly cancel: Locator;
  readonly breakLock: Locator;
  readonly server: Locator;
  readonly changes: Locator;
  readonly job: Locator;
  readonly jobState: Locator;
  readonly env: Locator;

  constructor(readonly page: Page) {
    this.workbench = page.getByTestId('deploy.workbench');
    this.approval = page.getByTestId('deploy.approval');
    this.state = page.getByTestId('deploy.run.state');
    this.log = page.getByTestId('deploy.run.log');
    this.plan = page.getByTestId('deploy.plan');
    this.failure = page.getByTestId('deploy.run.failure');
    this.failedTail = page.getByTestId('deploy.run.failedTail');
    this.cancel = page.getByTestId('deploy.run.cancel');
    this.breakLock = page.getByTestId('deploy.checks.breakLock');
    this.server = page.getByTestId('deploy.server');
    this.changes = page.getByTestId('deploy.changes');
    this.job = page.getByTestId('deploy.job');
    this.jobState = page.getByTestId('deploy.job.state');
    this.env = page.getByTestId('deploy.env');
  }

  /** Makes the Project active in the sidebar's Project switcher and shows the applet from the sidebar. */
  async show(projectId: string): Promise<void> {
    await this.page.getByTestId('projects.picker.trigger').click();
    await this.page.getByTestId(`projects.picker.project.${projectId}`).click();
    await this.page.getByTestId('shell.switcher.deploy').click();
    await expect(this.workbench).toBeVisible();
  }

  /** Shows an environment from the sidebar. */
  async openTarget(environmentKey: string): Promise<void> {
    await this.page.getByTestId(`deploy.sidebar.target.${environmentKey}`).click();
    await expect(this.page.getByTestId(`deploy.target.${environmentKey}`)).toBeVisible();
  }

  sidebarTarget(environmentKey: string): Locator {
    return this.page.getByTestId(`deploy.sidebar.target.${environmentKey}`);
  }

  /** An environment's empty state (`noRecipe`, `noServer`…) or, with `.action`, its one button. */
  empty(state: string): Locator {
    return this.page.getByTestId(`deploy.empty.${state}`);
  }

  /**
   * A tab of the environment's page (UI design pass, boards OrbEnv and OrbEnvFile): Overview (`activity`), Releases,
   * Recipe, Checks, Logs and Push to deploy (`ci`); `environment` is the .env page its ··· menu opens.
   */
  async tab(name: DeployTab): Promise<void> {
    if (name === 'environment') {
      await this.page.getByTestId('deploy.toolbar.more').click();
      await this.page.getByTestId('deploy.toolbar.envFile').click();
      await expect(this.page.getByTestId('deploy.environment')).toBeVisible();
      return;
    }
    await this.page.getByTestId(`deploy.tabs.${name}`).click();
    await expect(this.page.getByTestId(`deploy.tabs.${name}`)).toHaveAttribute('data-state', 'active');
  }

  /** A Recipe field by its test id (`repository`, `build`, `healthUrl`, `env.staging.path`…). */
  recipeField(field: string): Locator {
    return this.page.getByTestId(`deploy.recipe.${field}`);
  }

  /** Save to project file, and waits for its toast. */
  async saveRecipe(): Promise<void> {
    await this.page.getByTestId('deploy.recipe.save').click();
    await expect(this.page.getByText(/^Saved to .*project\.json$/)).toBeVisible();
  }

  /** Review and allow…: main's "Run a program?" box asks (the test answers it with stubMessageBoxes). */
  async allowRecipe(): Promise<void> {
    await expect(this.approval).toBeVisible();
    await this.page.getByTestId('deploy.approval.review').click();
    await expect(this.approval).toBeHidden({ timeout: 30_000 });
  }

  /** Run checks, in the environment header's ··· menu: shows the Checks tab and runs them on the server. */
  async runChecks(): Promise<void> {
    await this.page.getByTestId('deploy.toolbar.more').click();
    await this.page.getByTestId('deploy.toolbar.checks').click();
    await expect(this.page.getByTestId('deploy.checks')).toBeVisible();
  }

  check(id: string): Locator {
    return this.page.getByTestId(`deploy.checks.row.${id}`);
  }

  /** Opens the line the passing checks fold into, once the checks have run. */
  async showPassingChecks(): Promise<void> {
    await this.page.getByTestId('deploy.checks.passed.toggle').click({ timeout: 60_000 });
  }

  /**
   * Logs → the link card into {applet.monitor}'s Logs tab, the server logs' one home (MON-30): the tab itself shows
   * this computer's deploys, step by step.
   */
  async openLogsInMonitor(): Promise<void> {
    await this.tab('logs');
    await this.page.getByTestId('deploy.logs.openMonitor').click();
  }

  /** The Server page's Audit tab → the link card into {applet.monitor}'s Security tab, the audit's one home (MON-30). */
  async openAuditInMonitor(): Promise<void> {
    await this.serverTab('audit');
    await this.page.getByTestId('deploy.audit.openMonitor').click();
  }

  /**
   * Opens the Deploy sheet, with `ref` instead of the environment's branch when given, and starts the deploy. The sheet
   * closes on the run's tab; a refusal leaves it open beside its toast.
   */
  async startDeploy(ref?: string): Promise<void> {
    await this.page.getByTestId('deploy.toolbar.deploy').click();
    if (ref !== undefined) await this.page.getByTestId('deploy.sheet.ref').fill(ref);
    await this.page.getByTestId('deploy.sheet.start').click();
  }

  /** Cancel in the Deploy sheet. */
  async closeSheet(): Promise<void> {
    await this.page.getByTestId('deploy.sheet.cancel').click();
    await expect(this.page.getByTestId('deploy.sheet')).toBeHidden();
  }

  /**
   * Waits for the run's state to read `state` (Succeeded, Failed…). A run waiting for approval shows its plan page
   * instead, which has no state: wait for it with expectPlan.
   */
  async expectState(state: string, timeout = 180_000): Promise<void> {
    await expect(this.state).toHaveText(state, { timeout });
  }

  /** Waits for prepare to end in the plan page. */
  async expectPlan(timeout = 180_000): Promise<void> {
    await expect(this.plan).toBeVisible({ timeout });
  }

  /**
   * Approves the shown plan in the ladder's dialog, typing `typed` (the environment key) where the rung is typed, and
   * waits for the dialog to close.
   */
  async approve(typed?: string): Promise<void> {
    await this.page.getByTestId('deploy.plan.approve').click();
    await this.confirm(typed);
  }

  /** Answers the safety ladder's dialog: types `typed` where the rung is typed, and waits for the dialog to close. */
  async confirm(typed?: string): Promise<void> {
    const dialog = this.page.getByTestId('projects.confirm');
    await expect(dialog).toBeVisible();
    if (typed !== undefined) await this.page.getByTestId('projects.confirm.typed').fill(typed);
    await this.page.getByTestId('projects.confirm.run').click();
    await expect(dialog).toBeHidden();
  }

  /**
   * A run's step by its id (`fetch`, `build:1`, `switch`…); its `data-state` is pending, running, ok, failed…. On the
   * plan page the steps are folded under "The commits, and the build log": unfold it first (showPlanDetails).
   */
  step(id: string): Locator {
    return this.page.getByTestId(`deploy.run.step.${id}`);
  }

  /** Opens the plan page's Build log: the steps so far and the log, under the Commits card. */
  async showPlanDetails(): Promise<void> {
    if (!(await this.page.getByTestId('deploy.plan.log').isVisible()))
      await this.page.getByTestId('deploy.plan.buildLog').click();
  }

  /** Unfolds the SQL of the plan's migrations, under their step. */
  async showPlanSql(): Promise<void> {
    if (!(await this.statement(0).isVisible())) await this.page.getByTestId('deploy.plan.sql.toggle').click();
  }

  /** A migration statement in the plan, flagged ones first (showPlanSql unfolds them). */
  statement(n: number): Locator {
    return this.page.getByTestId(`deploy.plan.statement.${n}`);
  }

  warning(id: string): Locator {
    return this.page.getByTestId(`deploy.plan.warning.${id}`);
  }

  /** A part of the plan page: the commit (under showPlanDetails), the migrations' step, the steps, the rung. */
  planPart(part: 'commit' | 'migrations' | 'rung' | 'steps'): Locator {
    return this.page.getByTestId(part === 'migrations' ? 'deploy.plan.step.migrate' : `deploy.plan.${part}`);
  }

  /** Back from a run, or from the plan page, to its environment. */
  async back(): Promise<void> {
    await this.page.getByTestId('deploy.run.back').click();
    await expect(this.page.getByTestId('deploy.run')).toHaveCount(0);
  }

  release(releaseId: string): Locator {
    return this.page.getByTestId(`deploy.releases.row.${releaseId}`);
  }

  /** The server's history line of a deploy, from every machine; it folds under "More" on Releases. */
  historyEntry(deployId: string): Locator {
    return this.page.getByTestId(`deploy.releases.history.${deployId}`);
  }

  async showHistory(): Promise<void> {
    await this.page.getByTestId('deploy.releases.historyFold.toggle').click();
  }

  /** Releases → Roll back on a kept release, which prepares its plan. */
  async rollBackTo(releaseId: string): Promise<void> {
    await this.tab('releases');
    await this.page.getByTestId(`deploy.releases.rollback.${releaseId}`).click();
  }

  activityRow(deployId: string): Locator {
    return this.page.getByTestId(`deploy.activity.row.${deployId}`);
  }

  /** Recent deploys → Show in timeline: the Project overview's Timeline, on the deploy entries. */
  async showTimeline(): Promise<void> {
    await this.tab('activity');
    await this.page.getByTestId('deploy.activity.timeline').click();
    await expect(this.page.getByTestId('projects.timeline')).toBeVisible();
  }

  // ── Deploy Phase 2: the Environment tab and a run's Servers ──────────────────────────────────────────────────

  /** A key of the environment's `.env`: its row, or with `.set`, `.value` or `.remove`, its controls. */
  envKey(name: string): Locator {
    return this.page.getByTestId(`deploy.env.key.${name}`);
  }

  /** Adds a key with its value in the `.env` editor and saves it, which asks at the `write` rung. */
  async setEnv(name: string, value: string, typed?: string): Promise<void> {
    await this.page.getByTestId('deploy.env.add').click();
    await this.page.getByTestId('deploy.env.new.name').fill(name);
    await this.page.getByTestId('deploy.env.new.value').fill(value);
    await this.page.getByTestId('deploy.env.bar.action').click();
    await this.confirm(typed);
  }

  /** One Server's leg of a run on several, by its Server's id. */
  runServer(serverId: string): Locator {
    return this.page.getByTestId(`deploy.run.server.${serverId}`);
  }

  // ── Deploy Phase 2: the Server page ──────────────────────────────────────────────────────────────────────────

  /** Opens a saved Server's page from the Servers at the foot of the list of environments. */
  async openServer(serverId: string): Promise<void> {
    await this.page.getByTestId(`deploy.sidebar.server.${serverId}`).click();
    await expect(this.server).toBeVisible();
  }

  async serverTab(name: ServerTab): Promise<void> {
    await this.page.getByTestId(`deploy.server.tabs.${name}`).click();
    await expect(this.page.getByTestId(`deploy.server.tabs.${name}`)).toHaveAttribute('data-state', 'active');
  }

  /** An Overview row: `os`, `uptime`, `load`, `memory`, `disk`, `privilege`; or `php`, `services`, `tools`. */
  overview(row: string): Locator {
    return this.page.getByTestId(`deploy.server.overview.${row}`);
  }

  /** One of the Provision tab's preconditions: `os`, `systemd`, `apt`, `privilege`, `login` (data-status ok or fail). */
  precondition(id: string): Locator {
    return this.page.getByTestId(`deploy.provision.precondition.${id}`);
  }

  /** A section's action for an environment: `site.staging.apply`, `workers.staging.apply`, `cron.staging.apply`… */
  sectionAction(action: string): Locator {
    return this.page.getByTestId(`deploy.server.${action}`);
  }

  /** The managed file shown at `path`, with its drift badge and, for a hand edit, Apply and Keep live. */
  managedFile(path: string): Locator {
    return this.page.locator('[data-testid^="deploy.server.drift."]').filter({ hasText: path }).first();
  }

  /** Clicks a button that plans a change set, and waits for Review changes to show it. */
  async review(button: Locator): Promise<void> {
    await button.click();
    await expect(this.changes).toBeVisible({ timeout: 60_000 });
  }

  /** Applies the change set on screen through the safety ladder's dialog, and waits for its job to end `state`. */
  async applyChanges(state = 'Succeeded', typed?: string): Promise<void> {
    await this.page.getByTestId('deploy.changes.apply').click();
    await this.confirm(typed);
    await expect(this.job).toBeVisible({ timeout: 60_000 });
    await expect(this.jobState).toHaveText(state, { timeout: 300_000 });
  }
}
