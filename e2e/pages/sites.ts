import { expect, type Locator, type Page } from '@playwright/test';

// The sites applet (local sites design §11): the sites sidebar, the shown site's header and tabs, its processes, the
// Logs tab, Add site, the Run branch dialog with a branch site's line, the Recipe tab and personal processes
// (Phase 2), and the Requests tab of the request inspector (capture and snapshot design §8.4). Since UI-6 the Overview
// is the site page, the other tabs open from its footer's "Logs, requests and details", the header's secondary actions
// sit in its ··· menu, and Run branch folds its plan's steps under "What it will do".

export class SitesApplet {
  readonly sidebar: Locator;
  readonly name: Locator;
  readonly state: Locator;
  readonly url: Locator;
  readonly start: Locator;
  readonly stop: Locator;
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
    this.logView = page.getByTestId('sites.logs.view');
    this.branchDialog = page.getByTestId('sites.branch.dialog');
    this.branchField = page.getByTestId('sites.branch.branch');
    this.branchRun = page.getByTestId('sites.branch.run');
    this.branchOutcome = page.getByTestId('sites.branch.outcome');
  }

  /** Shows the sites applet from the sidebar. */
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

  /** Shows a tab (board OutSite v2: the tabs always show, the Overview first). */
  async tab(name: 'overview' | 'logs' | 'settings' | 'recipe' | 'requests' | 'snapshots'): Promise<void> {
    await this.page.getByTestId(`sites.tabs.${name}`).click();
    if (name === 'overview') await expect(this.page.getByTestId('sites.overview')).toBeVisible();
  }

  /** Picks an item of the shown site's ··· menu (`share`, `compare`, `runBranch`, `tinker`, `restart`, …). */
  async menu(item: string): Promise<void> {
    await this.page.getByTestId('sites.header.more').click();
    await this.page.getByTestId(`sites.header.${item}`).click();
  }

  /** Opens the Run branch plan's "What it will do": its steps, .env changes and SQL. */
  async showPlan(): Promise<void> {
    const toggle = this.page.getByTestId('sites.branch.plan.more.toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  }

  /** A process's row in the Overview, or one of its parts (`state`, `restart`, …; `port`, `restarts` and `lastLines`
   * once showProcessDetails opened its Details). */
  process(key: string, part?: string): Locator {
    return this.page.getByTestId(
      part === undefined ? `sites.process.${key}` : `sites.process.${key}.${part}`,
    );
  }

  /** Opens a process row's Details: its command, port, uptime, restarts and a crash's last lines (UI-12 item 7). */
  async showProcessDetails(key: string): Promise<void> {
    const toggle = this.process(key, 'details.toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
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

  /**
   * Run, then the dialog closed while the run goes on: Close, once the progress shows. Escape right after Run closes
   * the busy Run button's tooltip instead (the topmost layer), which leaves the dialog over the page.
   */
  async runAndClose(): Promise<void> {
    await this.branchRun.click();
    await expect(this.progress().first()).toBeVisible();
    await this.page.getByTestId('sites.branch.close').click();
    await expect(this.branchDialog).toBeHidden();
  }

  /** Opens Run branch from the shown main site's ··· menu and types a branch; resolves once its plan is shown. */
  async planBranch(branch: string): Promise<void> {
    await this.menu('runBranch');
    await expect(this.branchDialog).toBeVisible();
    await this.branchField.fill(branch);
    await expect(this.page.getByTestId('sites.branch.plan.more.toggle')).toBeVisible({ timeout: 30_000 });
    await this.showPlan();
    await expect(this.planStep('worktree')).toBeVisible();
  }

  /**
   * Removes the shown branch site through its plan: the typed text a dirty worktree asks for, Remove branch site, and the
   * core's own confirmation; waits for the outcome and closes the dialog.
   */
  async removeBranch(typed?: string): Promise<void> {
    await this.page.getByTestId('sites.branch.line.remove').click();
    await expect(this.page.getByTestId('sites.branch.plan.more.toggle')).toBeVisible({ timeout: 30_000 });
    await this.showPlan();
    await expect(this.planStep('removeWorktree')).toBeVisible();
    if (typed !== undefined) await this.page.getByTestId('sites.branch.typed').fill(typed);
    await this.branchRun.click();
    const confirm = this.page.getByTestId('projects.confirm.run');
    await confirm.or(this.branchOutcome).first().waitFor();
    if (await confirm.isVisible()) await confirm.click();
    await expect(this.branchOutcome).toContainText('is removed', { timeout: 60_000 });
    await this.page.getByTestId('sites.branch.close').click();
    await expect(this.branchDialog).toBeHidden();
  }

  /** A recorded request's row on the Requests tab, by its path. */
  request(path: string): Locator {
    return this.page.locator(`[data-testid^="sites.requests.row."][data-path="${path}"]`);
  }

  /** Turns on the app side (Record queries, logs and mail) and confirms; the site's PHP processes restart. */
  async recordApp(): Promise<void> {
    await this.page.getByTestId('sites.requests.recordApp').click();
    await expect(this.page.getByTestId('sites.requests.recordApp.dialog')).toBeVisible();
    await this.page.getByTestId('sites.requests.recordApp.confirm').click();
    await expect(this.page.getByTestId('sites.requests.stopApp')).toBeVisible({ timeout: 30_000 });
  }

  /** A tab of the picked request (`request`, `response`, `queries`, `logs`, …). */
  requestTab(name: 'request' | 'response' | 'queries' | 'logs' | 'exceptions' | 'mail' | 'jobs'): Locator {
    return this.page.getByTestId(`sites.requests.detail.tab.${name}`);
  }

  /** The picked request's query `index`, or one of its parts (`origin`, `copy`). */
  query(index: number, part?: 'origin' | 'copy'): Locator {
    return this.page.getByTestId(
      part === undefined ? `sites.requests.query.${index}` : `sites.requests.query.${index}.${part}`,
    );
  }

  /** Waits for the header's state pill to read `state` (Running, Stopped, …). */
  async expectState(state: string, timeout = 30_000): Promise<void> {
    await expect(this.state).toHaveText(state, { timeout });
  }
}
