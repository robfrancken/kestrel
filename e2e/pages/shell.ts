import { expect, type Locator, type Page } from '@playwright/test';

import { Editor } from './editor';
import { Grid } from './grid';

// The app shell (03 §2): tabs, the command palette, the sidebar and panels, and the status bar.

export type PanelLocation = 'right' | 'bottom';

export class Shell {
  readonly root: Locator;
  readonly tabStrip: Locator;
  readonly palette: Locator;
  readonly paletteInput: Locator;
  readonly sidebar: Locator;
  readonly statusBar: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('shell.root');
    this.tabStrip = page.getByTestId('shell.tabs');
    this.palette = page.getByTestId('shell.palette');
    this.paletteInput = page.getByTestId('shell.palette.input');
    this.sidebar = page.getByTestId('shell.sidebar');
    this.statusBar = page.getByTestId('shell.statusbar');
  }

  /** A pane, numbered 1–4 in reading order (WP 5.14); with split panes, scope tab and content lookups to one. */
  pane(n: number): Locator {
    return this.page.getByTestId(`shell.pane.${n}`);
  }

  /** Every open tab, in order. */
  tabs(): Locator {
    return this.tabStrip.getByRole('tab');
  }

  /** The ids of the open tabs, in order (from their `shell.tab.<id>` test ids). */
  async tabIds(): Promise<string[]> {
    const testIds = await this.tabs().evaluateAll((tabs) =>
      tabs.map((tab) => tab.getAttribute('data-testid') ?? ''),
    );
    return testIds.map((testId) => testId.slice('shell.tab.'.length));
  }

  tab(title: string | RegExp): Locator {
    return this.tabStrip.getByRole('tab', { name: title });
  }

  activeTab(): Locator {
    return this.tabStrip.getByRole('tab', { selected: true });
  }

  async activateTab(title: string | RegExp): Promise<void> {
    await this.tab(title).click();
    await expect(this.tab(title)).toHaveAttribute('aria-selected', 'true');
  }

  async closeTab(title: string | RegExp): Promise<void> {
    const tab = this.tab(title);
    const testId = await tab.getAttribute('data-testid');
    if (!testId) throw new Error(`The tab "${String(title)}" has no test id.`);
    await tab.hover();
    await this.page.getByTestId(`${testId}.close`).click();
    await expect(tab).toHaveCount(0);
  }

  /** Runs an action of a tab's context menu: `close`, `closeOthers`, `closeToRight`… */
  async tabMenu(tab: Locator, action: string): Promise<void> {
    const testId = await tab.getAttribute('data-testid');
    if (!testId) throw new Error('The tab has no test id.');
    await tab.click({ button: 'right' });
    await this.page.getByTestId(`${testId}.menu.${action}`).click();
  }

  /** Drags a tab onto another, reordering them. */
  async dragTab(tab: Locator, onto: Locator): Promise<void> {
    await tab.dragTo(onto);
  }

  /** The palette's items whose text matches, after typing `query`. */
  async paletteItems(query: string): Promise<Locator> {
    await this.openPalette();
    await this.paletteInput.fill(query);
    return this.palette.locator('[data-testid^="shell.palette.item."]');
  }

  async openPalette(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+K');
    await expect(this.paletteInput).toBeFocused();
  }

  paletteItem(commandId: string): Locator {
    return this.page.getByTestId(`shell.palette.item.${commandId}`);
  }

  /** Runs a command from the palette by typing its title (or part of it) and pressing Enter. */
  async runCommand(title: string, commandId?: string): Promise<void> {
    await this.openPalette();
    await this.paletteInput.fill(title);
    if (commandId) await expect(this.paletteItem(commandId)).toBeVisible();
    await this.page.keyboard.press('Enter');
    await expect(this.palette).toBeHidden();
  }

  async toggleSidebar(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+B');
  }

  sidebarPanel(panelId: string): Locator {
    return this.page.getByTestId(`shell.sidebar.${panelId}`);
  }

  panel(location: PanelLocation): Locator {
    return this.page.getByTestId(`shell.panel.${location}`);
  }

  /** Shows a panel's body, opening its tab in the right or bottom panel first. */
  async openPanel(location: PanelLocation, panelId: string): Promise<Locator> {
    const body = this.page.getByTestId(`shell.panel.${location}.${panelId}`);
    if (!(await this.panel(location).isVisible())) {
      await this.page.keyboard.press(location === 'bottom' ? 'ControlOrMeta+J' : 'ControlOrMeta+Alt+B');
    }
    await this.page.getByTestId(`shell.panel.${location}.tab.${panelId}`).click();
    await expect(body).toBeVisible();
    return body;
  }

  async closePanel(location: PanelLocation): Promise<void> {
    await this.page.getByTestId(`shell.panel.${location}.close`).click();
    await expect(this.panel(location)).toBeHidden();
  }

  statusItem(itemId: string): Locator {
    return this.page.getByTestId(`shell.statusbar.${itemId}`);
  }

  /** The query tab on screen (WP 2.3a); inactive tabs stay mounted but hidden. */
  queryTab(): Locator {
    return this.page.getByTestId('query.tab').filter({ visible: true });
  }

  /** A file tab's bar: its path, encoding and line endings (database 1.x §6.1). */
  fileBar(): Locator {
    return this.queryTab().getByTestId('query.file.bar');
  }

  /** The banner a file tab shows when the disk disagrees; `data-banner` says which. */
  fileBanner(): Locator {
    return this.queryTab().getByTestId('query.file.banner');
  }

  async fileBannerAction(action: 'reload' | 'keep' | 'save' | 'saveAs' | 'close' | 'overwrite' | 'cancel') {
    await this.fileBanner().getByTestId(`query.file.banner.${action}`).click();
  }

  /** A tab's modified dot. */
  modifiedDot(tab: Locator): Locator {
    return tab.locator('[data-testid$=".modified"]');
  }

  /** Answers "Save changes to …?" when a modified file tab closes. */
  async answerSaveChanges(choice: 'save' | 'discard' | 'cancel'): Promise<void> {
    const dialog = this.page.getByTestId('query.file.saveChanges');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId(`query.file.saveChanges.${choice}`).click();
    await expect(dialog).toBeHidden();
  }

  /** A toast (Sonner) whose text matches. */
  toast(text: string | RegExp): Locator {
    return this.page.locator('[data-sonner-toast]').filter({ hasText: text });
  }

  /** Opens a file from Open recent SQL file, by its name. */
  async openRecentFile(name: string): Promise<void> {
    await this.runCommand('Open recent SQL file', 'query.openRecentFile');
    await this.page.getByTestId('query.file.recent.list').getByText(name, { exact: true }).click();
  }

  /** The editor of the query tab on screen. */
  queryEditor(): Editor {
    return new Editor(this.page, this.queryTab().getByTestId('sql-editor'));
  }

  /** The grid of the result on screen in the query tab on screen. */
  resultGrid(): Grid {
    return new Grid(this.page, this.queryTab().getByTestId('grid.root').filter({ visible: true }));
  }

  /**
   * The row count of the result on screen ("1,000,000 rows"): the result tab's own, live while it streams, or once one
   * result finishes, the results' header ("1,000,000 rows in 3.2 s"), which then counts it in place of the tab (#1027).
   */
  resultCount(): Locator {
    const tab = this.queryTab();
    return tab
      .locator('[data-testid^="query.result."][data-testid$=".count"]')
      .filter({ visible: true })
      .or(tab.getByTestId('query.results.summary').filter({ hasText: / rows? in / }));
  }

  /** The result sub-tabs of the query tab on screen, without the messages tab. */
  resultTabs(): Locator {
    return this.queryTab()
      .locator(
        '[data-testid^="query.results.tab."]:not([data-testid="query.results.tab.messages"]):not([data-testid="query.results.tab.plan"])',
      )
      .filter({ visible: true });
  }

  messagesTab(): Locator {
    return this.queryTab().getByTestId('query.results.tab.messages');
  }

  /** The messages tab's rows (one per statement), after opening it. */
  async messages(): Promise<Locator> {
    await this.messagesTab().click();
    return this.queryTab().locator('[data-testid^="query.messages.row."]');
  }

  /** The run's summary ("Finished", "Cancelled"…). */
  querySummary(): Locator {
    return this.queryTab().getByTestId('query.results.summary');
  }

  queryProgress(): Locator {
    return this.queryTab().getByTestId('query.results.progress');
  }

  /** The error a run failed with, shown above the results. */
  queryRunError(): Locator {
    return this.queryTab().getByTestId('query.runError');
  }

  /** A query control on the page: `run`, `cancel` (while a run goes), `database`, `schema`, `transaction`… */
  queryToolbar(control: string): Locator {
    return this.queryTab().getByTestId(`query.toolbar.${control}`);
  }

  /** Opens the query header's ··· menu (UI-4b) and returns one of its items: `runAll`, `explain`, `askAi`,
   *  `explainAi`, `format`, `saveAs`. The menu renders outside the tab. Save is the header's own button (UI-21). */
  async queryMenuItem(control: string): Promise<Locator> {
    await this.queryTab().getByTestId('query.header.more').click();
    const item = this.page.getByTestId(`query.toolbar.${control}`);
    await expect(item).toBeVisible();
    return item;
  }

  /** The quick filter of the result on screen. */
  resultFilter(): Locator {
    return this.queryTab()
      .locator('[data-testid^="query.result."][data-testid$=".filter"]')
      .filter({ visible: true });
  }

  // History (WP 2.4, Mod+Shift+H), saved queries and the console log (Mod+Shift+L).

  async openHistory(): Promise<Locator> {
    const panel = this.page.getByTestId('history.panel');
    if (!(await panel.isVisible())) await this.page.keyboard.press('ControlOrMeta+Shift+H');
    await expect(panel).toBeVisible();
    return panel;
  }

  /** History entries whose text matches. */
  historyEntries(text?: string | RegExp): Locator {
    const rows = this.page.getByTestId('history.list').getByRole('listitem');
    return text === undefined ? rows : rows.filter({ hasText: text });
  }

  historySearch(): Locator {
    return this.page.getByTestId('history.search');
  }

  historyConnectionFilter(): Locator {
    return this.page.getByTestId('history.filter.connection');
  }

  /** Reopens a history entry (its "open" action) in a query tab. */
  async reopenHistory(text: string | RegExp): Promise<void> {
    const entry = this.historyEntries(text).first();
    await entry.hover();
    await entry.locator('[data-testid$=".open"]').click();
  }

  async openSavedQueries(): Promise<Locator> {
    const panel = this.page.getByTestId('saved-queries.panel');
    if (!(await panel.isVisible())) await this.runCommand('Show saved queries', 'savedQueries.show');
    await expect(panel).toBeVisible();
    return panel;
  }

  /** Saves the query tab on screen (Mod+S): name, folder (by its name) and scope. */
  async saveQuery(
    name: string,
    options: { folder?: string; scope?: 'global' | 'connection' } = {},
  ): Promise<void> {
    // Save is a button in the query header since UI-21, beside Run; Save as… stays in the ··· menu.
    await this.queryToolbar('save').click();
    const dialog = this.page.getByTestId('saved-queries.save');
    await expect(dialog).toBeVisible();
    await this.page.getByTestId('saved-queries.save.name').fill(name);
    if (options.folder)
      await this.page.getByTestId('saved-queries.save.folder').selectOption({ label: options.folder });
    if (options.scope) await this.page.getByTestId('saved-queries.save.scope').selectOption(options.scope);
    await this.page.getByTestId('saved-queries.save.confirm').click();
    await expect(dialog).toBeHidden();
  }

  /** Saved queries and folders in the panel, by their text. */
  savedItem(text: string | RegExp): Locator {
    return this.page.getByTestId('saved-queries.panel').getByRole('treeitem').filter({ hasText: text });
  }

  async openConsoleLog(): Promise<Locator> {
    const panel = this.page.getByTestId('console-log.panel');
    if (!(await panel.isVisible())) await this.page.keyboard.press('ControlOrMeta+Shift+L');
    await expect(panel).toBeVisible();
    return panel;
  }

  consoleEntries(text?: string | RegExp): Locator {
    const entries = this.page.getByTestId('console-log.entry');
    return text === undefined ? entries : entries.filter({ hasText: text });
  }

  /** Shows only the console entries of one origin (`editor`, `app`, `startup`…); '' shows every origin. */
  async filterConsole(origin: string): Promise<void> {
    await this.page.getByTestId('console-log.filter.origin').selectOption(origin);
  }

  /** An action of the result toolbar on screen, by its command id (`transfer.export`…). */
  resultAction(commandId: string): Locator {
    return this.queryTab()
      .locator(`[data-testid^="query.result."][data-testid$=".action.${commandId}"]`)
      .filter({ visible: true });
  }
}
