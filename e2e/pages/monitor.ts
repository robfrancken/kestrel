import { expect, type Locator, type Page } from '@playwright/test';

// The monitor applet (monitor applet design §5; boards PulsarOverview to PulsarUpdates): the overview with its servers
// and their states, Watch a server, a server's page (its header with Check now and the ··· menu's Stop watching…) and
// its tabs (Health, Services, Logs, Errors, Updates and Security, with its hardening findings and their Fix), an alert's
// page, and the shell's notification list that links to it. A log source's id is its path, a service's its unit
// (`nginx.service`) or `supervisor:<name>`.

export type MonitorTab = 'health' | 'services' | 'logs' | 'errors' | 'updates' | 'security';

export class MonitorApplet {
  readonly view: Locator;
  readonly overview: Locator;
  readonly server: Locator;
  readonly header: Locator;
  readonly alertPage: Locator;
  readonly logSearch: Locator;
  readonly errorGroup: Locator;
  readonly errorSample: Locator;
  readonly securityUpdates: Locator;
  readonly updateCommand: Locator;

  constructor(readonly page: Page) {
    this.view = page.getByTestId('monitor.view');
    this.overview = page.getByTestId('monitor.overview');
    this.server = page.getByTestId('monitor.server');
    this.header = page.getByTestId('monitor.server.header');
    this.alertPage = page.getByTestId('monitor.alert.page');
    this.logSearch = page.getByTestId('monitor.logs.search');
    this.errorGroup = page.getByTestId('monitor.errors.group');
    this.errorSample = page.getByTestId('monitor.errors.sample');
    this.securityUpdates = page.getByTestId('monitor.updates.securityList');
    this.updateCommand = page.getByTestId('monitor.updates.command');
  }

  /** Shows the monitor applet from the sidebar. */
  async show(): Promise<void> {
    await this.page.getByTestId('shell.switcher.monitor').click();
    await expect(this.view).toBeVisible();
  }

  /** Watch a server: the dialog, the saved Server picked, Watch. Its page opens while the first check runs. */
  async watch(serverId: string): Promise<void> {
    await this.page.getByTestId('monitor.overview.watch').click();
    await expect(this.page.getByTestId('monitor.watch.dialog')).toBeVisible();
    await this.page.getByTestId(`monitor.watch.server.${serverId}`).click();
    await this.page.getByTestId('monitor.watch.confirm').click();
    await expect(this.page.getByTestId('monitor.watch.dialog')).toBeHidden();
    await expect(this.header).toBeVisible();
  }

  /** The server's row on the overview. */
  serverRow(serverId: string): Locator {
    return this.page.getByTestId(`monitor.overview.server.${serverId}`);
  }

  /** The row's state badge: its `data-state` is the server's state (`ok`, `attention`, `problem`, `checking`…). */
  serverState(serverId: string): Locator {
    return this.page.getByTestId(`monitor.overview.server.${serverId}.state`);
  }

  /** Watch on a saved Server that isn't watched, in the overview's empty state. */
  watchButton(serverId: string): Locator {
    return this.page.getByTestId(`monitor.empty.noneWatched.watch.${serverId}`);
  }

  /** Back to the overview from a server's page. */
  async backToOverview(): Promise<void> {
    await this.page.getByTestId('monitor.server.back').click();
    await expect(this.overview).toBeVisible();
  }

  /** Check now, on a server's page. */
  async checkNow(): Promise<void> {
    await this.page.getByTestId('monitor.server.checkNow').click();
  }

  /** A tab of the server's page, shown. */
  async tab(tab: MonitorTab): Promise<void> {
    await this.page.getByTestId(`monitor.server.tabs.${tab}`).click();
    await expect(this.page.getByTestId(`monitor.${tab}`)).toBeVisible();
  }

  /** A tab's count pill: services down, open error groups, security updates. */
  tabCount(tab: MonitorTab): Locator {
    return this.page.getByTestId(`monitor.server.tabs.${tab}.count`);
  }

  /** A Health stat tile: `cpu.busy`, `mem.used`, `disk.used` or `load.1`. */
  healthTile(id: string): Locator {
    return this.page.getByTestId(`monitor.health.tile.${id}`);
  }

  serviceRow(serviceId: string): Locator {
    return this.page.getByTestId(`monitor.services.row.${serviceId}`);
  }

  /** The services whose unit starts with `prefix` (`php` finds PHP-FPM, whatever its version). */
  servicesStartingWith(prefix: string): Locator {
    return this.page.locator(`[data-testid^="monitor.services.row.${prefix}"]`);
  }

  /** A log source's switch: on (`aria-checked`) while it is read. */
  logSource(sourceId: string): Locator {
    return this.page.getByTestId(`monitor.logs.source.${sourceId}`);
  }

  /** The source's No access badge, shown while the login can't read it. */
  logSourceBlocked(sourceId: string): Locator {
    return this.page.getByTestId(`monitor.logs.source.${sourceId}.blocked`);
  }

  /** Opens the blocked source's fold (why, and the fix) and presses its copy button. */
  async copyFix(sourceId: string): Promise<void> {
    await this.page.getByTestId(`monitor.logs.source.${sourceId}.more.toggle`).click();
    await this.page.getByTestId(`monitor.logs.source.${sourceId}.copyFix`).click();
  }

  async searchLogs(text: string): Promise<void> {
    await this.logSearch.fill(text);
  }

  /** The nth line the Logs tab lists, newest first. */
  logEntry(n: number): Locator {
    return this.page.getByTestId(`monitor.logs.entry.${n}`);
  }

  errorRow(groupId: string): Locator {
    return this.page.getByTestId(`monitor.errors.row.${groupId}`);
  }

  /** How many times the group was seen, as its row shows it. */
  errorCount(groupId: string): Locator {
    return this.page.getByTestId(`monitor.errors.row.${groupId}.count`);
  }

  /** The row's badge: its `data-badge` is `new`, `regressed` or `resolved`. */
  errorBadge(groupId: string): Locator {
    return this.page.getByTestId(`monitor.errors.row.${groupId}.badge`);
  }

  /** Opens the group's page beside the list. */
  async openErrorGroup(groupId: string): Promise<void> {
    await this.errorRow(groupId).click();
    await expect(this.errorGroup).toBeVisible();
  }

  async resolveErrorGroup(): Promise<void> {
    await this.page.getByTestId('monitor.errors.resolve').click();
    await expect(this.page.getByTestId('monitor.errors.reopen')).toBeVisible();
  }

  /** A hardening finding's row, by check id (`noFail2ban`, `firewallOff`…). */
  hardeningRow(id: string): Locator {
    return this.page.getByTestId(`monitor.hardening.row.${id}`);
  }

  /** Fix in {applet.deploy}: its Provision tab with the module set, nothing planned or applied. */
  async fixHardening(id: string): Promise<void> {
    await this.page.getByTestId(`monitor.hardening.fix.${id}`).click();
  }

  /** A pending update's row, by package name. */
  updateRow(name: string): Locator {
    return this.page.getByTestId(`monitor.updates.row.${name}`);
  }

  async copyUpdateCommand(): Promise<void> {
    await this.page.getByTestId('monitor.updates.copyCommand').click();
  }

  /** Stop watching…, from the server page's ··· menu, deleting its local data or keeping it. */
  async stopWatching(options: { deleteData: boolean }): Promise<void> {
    await this.page.getByTestId('monitor.server.header.more').click();
    await this.page.getByTestId('monitor.server.unwatch').click();
    const dialog = this.page.getByTestId('monitor.unwatch.dialog');
    await expect(dialog).toBeVisible();
    if (options.deleteData) await this.page.getByTestId('monitor.unwatch.deleteData').click();
    await this.page.getByTestId('monitor.unwatch.confirm').click();
    await expect(dialog).toBeHidden();
    await expect(this.overview).toBeVisible();
  }

  /** Opens a notification from the shell's list; one that links to an alert shows the alert's page. */
  async openNotification(notificationId: string): Promise<void> {
    await this.page.getByTestId('shell.nav.notifications').click();
    await expect(this.page.getByTestId('notifications.popover')).toBeVisible();
    await this.page.getByTestId(`notifications.item.${notificationId}`).click();
  }
}
