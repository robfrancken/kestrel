import { expect, type Locator, type Page } from '@playwright/test';

// The deploy applet (deploy applet design §4): the environments sidebar, an environment's toolbar and sub-tabs
// (Activity, Releases, Recipe, Checks), the recipe's approval, the Deploy sheet, and a run's header, steps, log and
// plan, approved through the safety ladder's dialog.

export type DeployTab = 'activity' | 'releases' | 'recipe' | 'checks';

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
  }

  /** Makes the Project active in the title bar's picker and shows the applet from the rail. */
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

  async tab(name: DeployTab): Promise<void> {
    await this.page.getByTestId(`deploy.tabs.${name}`).click();
    await expect(this.page.getByTestId(`deploy.tabs.${name}`)).toHaveAttribute('data-state', 'active');
  }

  /** A Recipe field by its test id (`repository`, `build`, `healthUrl`, `env.staging.path`…). */
  recipeField(field: string): Locator {
    return this.page.getByTestId(`deploy.recipe.${field}`);
  }

  /** Save to repository, and waits for its toast. */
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

  /** The toolbar's Checks: shows the Checks tab and runs them on the server. */
  async runChecks(): Promise<void> {
    await this.page.getByTestId('deploy.toolbar.checks').click();
    await expect(this.page.getByTestId('deploy.checks')).toBeVisible();
  }

  check(id: string): Locator {
    return this.page.getByTestId(`deploy.checks.row.${id}`);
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

  /** Waits for the run's state pill to read `state` (Waiting for approval, Succeeded, Failed…). */
  async expectState(state: string, timeout = 180_000): Promise<void> {
    await expect(this.state).toHaveText(state, { timeout });
  }

  /** Waits for prepare to end in the plan. */
  async expectPlan(timeout = 180_000): Promise<void> {
    await this.expectState('Waiting for approval', timeout);
    await expect(this.plan).toBeVisible();
  }

  /**
   * Approves the shown plan in the ladder's dialog, typing `typed` (the environment key) where the rung is typed, and
   * waits for the dialog to close.
   */
  async approve(typed?: string): Promise<void> {
    await this.page.getByTestId('deploy.plan.approve').click();
    const dialog = this.page.getByTestId('projects.confirm');
    await expect(dialog).toBeVisible();
    if (typed !== undefined) await this.page.getByTestId('projects.confirm.typed').fill(typed);
    await this.page.getByTestId('projects.confirm.run').click();
    await expect(dialog).toBeHidden();
  }

  /** A run's step by its id (`fetch`, `build:1`, `switch`…); its `data-state` is pending, running, ok, failed… */
  step(id: string): Locator {
    return this.page.getByTestId(`deploy.run.step.${id}`);
  }

  /** A migration statement in the plan, flagged ones first. */
  statement(n: number): Locator {
    return this.page.getByTestId(`deploy.plan.statement.${n}`);
  }

  warning(id: string): Locator {
    return this.page.getByTestId(`deploy.plan.warning.${id}`);
  }

  planPart(part: 'commit' | 'migrations' | 'rung' | 'then'): Locator {
    return this.page.getByTestId(`deploy.plan.${part}`);
  }

  /** Back from a run to its environment. */
  async back(): Promise<void> {
    await this.page.getByTestId('deploy.run.back').click();
    await expect(this.page.getByTestId('deploy.run')).toHaveCount(0);
  }

  release(releaseId: string): Locator {
    return this.page.getByTestId(`deploy.releases.row.${releaseId}`);
  }

  /** The server's history line of a deploy, from every machine. */
  historyEntry(deployId: string): Locator {
    return this.page.getByTestId(`deploy.releases.history.${deployId}`);
  }

  /** Releases → Roll back on a kept release, which prepares its plan. */
  async rollBackTo(releaseId: string): Promise<void> {
    await this.tab('releases');
    await this.page.getByTestId(`deploy.releases.rollback.${releaseId}`).click();
  }

  activityRow(deployId: string): Locator {
    return this.page.getByTestId(`deploy.activity.row.${deployId}`);
  }

  /** Activity → Show in timeline: the Project overview's Timeline, on the deploy entries. */
  async showTimeline(): Promise<void> {
    await this.tab('activity');
    await this.page.getByTestId('deploy.activity.timeline').click();
    await expect(this.page.getByTestId('projects.timeline')).toBeVisible();
  }
}
