import { expect, type Locator, type Page } from '@playwright/test';

// The sites applet (local sites design §11): the sites sidebar, the shown site's header and tabs, its processes, the
// Logs tab, Add site, the Run branch dialog with a branch site's line, and the Recipe tab and personal processes
// (Phase 2).

export class SitesApplet {
  readonly sidebar: Locator;
  readonly name: Locator;
  readonly state: Locator;
  readonly url: Locator;
  readonly start: Locator;
  readonly stop: Locator;
  readonly restart: Locator;
  readonly logView: Locator;
  readonly branchDialog: Locator;
  readonly branchField: Locator;
  readonly branchRun: Locator;
  readonly branchOutcome: Locator;

  constructor(readonly page: Page) {
    this.sidebar = page.getByTestId('sites.sidebar');
    this.name = page.getByTestId('sites.header.name');
    this.state = page.getByTestId('sites.header.state');
    this.url = page.getByTestId('sites.header.url');
    this.start = page.getByTestId('sites.header.start');
    this.stop = page.getByTestId('sites.header.stop');
    this.restart = page.getByTestId('sites.header.restart');
    this.logView = page.getByTestId('sites.logs.view');
    this.branchDialog = page.getByTestId('sites.branch.dialog');
    this.branchField = page.getByTestId('sites.branch.branch');
    this.branchRun = page.getByTestId('sites.branch.run');
    this.branchOutcome = page.getByTestId('sites.branch.outcome');
  }

  /** Shows the sites applet from the rail. */
  async show(): Promise<void> {
    await this.page.getByTestId('shell.switcher.sites').click();
    await expect(this.sidebar).toBeVisible();
  }

  /** Shows a site from the sidebar by its name. */
  async open(name: string): Promise<void> {
    await this.sidebar.locator('[data-testid^="sites.sidebar.site."]', { hasText: name }).click();
    await expect(this.name).toHaveText(name);
  }

  /**
   * Adds the active Project as a site from its empty state, after checking what detection found; `start` presses
   * Add and start.
   */
  async addActiveProject(expectKind: string, options: { start?: boolean } = {}): Promise<void> {
    await this.page.getByTestId('sites.empty.addProject').click();
    await expect(this.page.getByTestId('sites.add.kind')).toContainText(expectKind);
    await this.page.getByTestId(options.start ? 'sites.add.submitAndStart' : 'sites.add.submit').click();
    await expect(this.page.getByTestId('sites.add.dialog')).toBeHidden();
  }

  tab(name: 'overview' | 'logs' | 'settings' | 'recipe'): Locator {
    return this.page.getByTestId(`sites.tabs.${name}`);
  }

  /** A process's row in the Overview, or one of its parts (`state`, `port`, `restarts`, `lastLines`, `restart`, …). */
  process(key: string, part?: string): Locator {
    return this.page.getByTestId(
      part === undefined ? `sites.process.${key}` : `sites.process.${key}.${part}`,
    );
  }

  /**
   * Adds a process through the Add a process form of the Recipe tab (`recipe`, into the form, saved with Save to
   * repository) or of Settings (`settings`, saved at once as the user's own).
   */
  async addProcess(where: 'recipe' | 'settings', key: string, run: string): Promise<void> {
    await this.page.getByTestId(`sites.${where}.addProcess`).click();
    await this.page.getByTestId(`sites.${where}.newProcess.key`).fill(key);
    await this.page.getByTestId(`sites.${where}.newProcess.run`).fill(run);
    await this.page.getByTestId(`sites.${where}.newProcess.add`).click();
    await expect(this.page.getByTestId(`sites.${where}.newProcess`)).toBeHidden();
  }

  /** A step of the Run branch dialog's plan (`fetch`, `worktree`, `setup.1`, …). */
  planStep(id: string): Locator {
    return this.page.getByTestId(`sites.branch.plan.step.${id}`);
  }

  /** The dialog's progress rows, once Run was pressed. */
  progress(): Locator {
    return this.page.locator('[data-testid^="sites.branch.progress."]');
  }

  /** Opens Run branch from the shown main site's header and types a branch; resolves once its plan is shown. */
  async planBranch(branch: string): Promise<void> {
    await this.page.getByTestId('sites.header.runBranch').click();
    await expect(this.branchDialog).toBeVisible();
    await this.branchField.fill(branch);
    await expect(this.planStep('worktree')).toBeVisible({ timeout: 30_000 });
  }

  /**
   * Removes the shown branch site through its plan: the typed text a dirty worktree asks for, Remove branch site, and the
   * core's own confirmation; waits for the outcome and closes the dialog.
   */
  async removeBranch(typed?: string): Promise<void> {
    await this.page.getByTestId('sites.branch.line.remove').click();
    await expect(this.planStep('removeWorktree')).toBeVisible({ timeout: 30_000 });
    if (typed !== undefined) await this.page.getByTestId('sites.branch.typed').fill(typed);
    await this.branchRun.click();
    const confirm = this.page.getByTestId('projects.confirm.run');
    await confirm.or(this.branchOutcome).first().waitFor();
    if (await confirm.isVisible()) await confirm.click();
    await expect(this.branchOutcome).toContainText('is removed', { timeout: 60_000 });
    await this.page.getByTestId('sites.branch.close').click();
    await expect(this.branchDialog).toBeHidden();
  }

  /** Waits for the header's state pill to read `state` (Running, Stopped, …). */
  async expectState(state: string, timeout = 30_000): Promise<void> {
    await expect(this.state).toHaveText(state, { timeout });
  }
}
