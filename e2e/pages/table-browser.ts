import { expect, type Locator, type Page } from '@playwright/test';

// The table browser's tab (WP 2.2): the page header (UI-4b), toolbar, status line and pager around the grid (see
// grid.ts for the cells).

export class TableBrowser {
  readonly root: Locator;
  readonly pending: Locator;
  readonly sql: Locator;
  readonly range: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('tableBrowser.tab');
    this.pending = page.getByTestId('tableBrowser.toolbar.pending');
    this.sql = page.getByTestId('tableBrowser.status.sql');
    this.range = page.getByTestId('tableBrowser.status.range');
  }

  async expectOpen(): Promise<void> {
    await expect(this.root).toBeVisible();
    await expect(this.range).toContainText('Rows');
  }

  /**
   * The bar of staged changes shows `count` of them. Checks the number only: the sentence around it ("1 unsaved
   * change") is the locale's and has changed before.
   */
  async expectPending(count: number): Promise<void> {
    await expect(this.pending).toHaveText(new RegExp(`(^|\\D)${count.toLocaleString('en')}(\\D|$)`));
  }

  /** The SQL the current page ran (the status line's title). */
  async ranSql(): Promise<string> {
    return (await this.sql.getAttribute('title')) ?? '';
  }

  /** Opens the review of the staged changes ("Review N changes"). */
  async review(): Promise<void> {
    await this.page.getByTestId('tableBrowser.changes.action').click();
  }

  readonly count = (): Locator => this.page.getByTestId('tableBrowser.status.count');

  async countExactly(): Promise<void> {
    await this.page.getByTestId('tableBrowser.status.countExactly').click();
  }

  async nextPage(): Promise<void> {
    await this.page.getByTestId('tableBrowser.pager.next').click();
  }

  async lastPage(): Promise<void> {
    await this.page.getByTestId('tableBrowser.pager.last').click();
  }

  async pageSize(size: number): Promise<void> {
    await this.page.getByTestId('tableBrowser.pager.size').selectOption(String(size));
  }

  /** The page sizes offered. */
  async pageSizes(): Promise<string[]> {
    return this.page
      .getByTestId('tableBrowser.pager.size')
      .getByRole('option')
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  }

  /** Waits until the SQL the page ran matches. */
  async expectSql(pattern: RegExp): Promise<void> {
    await expect(this.sql).toHaveAttribute('title', pattern, { timeout: 30_000 });
  }

  // Toolbar.

  async addRow(): Promise<void> {
    await this.page.getByTestId('tableBrowser.toolbar.addRow').click();
  }

  addRowButton(): Locator {
    return this.page.getByTestId('tableBrowser.toolbar.addRow');
  }

  async duplicateRows(): Promise<void> {
    await this.page.getByTestId('tableBrowser.toolbar.duplicate').click();
  }

  async deleteRows(): Promise<void> {
    await this.page.getByTestId('tableBrowser.toolbar.delete').click();
  }

  /** Discard, then the confirmation naming how many changes go. */
  async discard(): Promise<void> {
    await this.page.getByTestId('tableBrowser.changes.undo').click();
    await this.page.getByTestId('shell.dialog.confirm').click();
  }

  /** Why the table is read-only (`noKey`…), when it is. */
  banner(reason: string): Locator {
    return this.page.getByTestId(`tableBrowser.banner.${reason}`);
  }

  // Filters (DATA-4).

  readonly filterBar = (): Locator => this.page.getByTestId('tableBrowser.filters');

  async openFilters(): Promise<void> {
    if (!(await this.filterBar().isVisible()))
      await this.page.getByTestId('tableBrowser.toolbar.filters').click();
    await expect(this.filterBar()).toBeVisible();
  }

  private async ids(prefix: string): Promise<string[]> {
    const testIds = await this.page
      .locator(`[data-testid^="${prefix}"]`)
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
    return testIds.map((id) => id.slice(prefix.length));
  }

  private async added(prefix: string, add: () => Promise<void>): Promise<string> {
    const before = new Set(await this.ids(prefix));
    await add();
    let id: string | undefined;
    await expect
      .poll(async () => {
        id = (await this.ids(prefix)).find((candidate) => !before.has(candidate));
        return id;
      })
      .toBeTruthy();
    return id ?? '';
  }

  /** Adds a condition (to the top level, or to a group) and fills it; returns its id. Doesn't apply it. */
  async addCondition(column: string, operator: string, value?: string, groupId?: string): Promise<string> {
    const id = await this.added('tableBrowser.filters.condition.', () =>
      this.page
        .getByTestId(groupId ? `tableBrowser.filters.addTo.${groupId}` : 'tableBrowser.filters.add')
        .click(),
    );
    await this.page.getByTestId(`tableBrowser.filters.column.${id}`).selectOption(column);
    await this.page.getByTestId(`tableBrowser.filters.operator.${id}`).selectOption(operator);
    if (value !== undefined) await this.page.getByTestId(`tableBrowser.filters.value.${id}`).fill(value);
    return id;
  }

  /** Adds a raw SQL condition; returns its id. */
  async addRawCondition(sql: string): Promise<string> {
    const id = await this.added('tableBrowser.filters.condition.', () =>
      this.page.getByTestId('tableBrowser.filters.addRaw').click(),
    );
    await this.page.getByTestId(`tableBrowser.filters.value.${id}`).fill(sql);
    return id;
  }

  /** Adds a nested group; returns its id. */
  async addGroup(operator: 'and' | 'or'): Promise<string> {
    const id = await this.added('tableBrowser.filters.group.', () =>
      this.page.getByTestId('tableBrowser.filters.addGroup').click(),
    );
    await this.page.getByTestId(`tableBrowser.filters.groupOp.${id}`).selectOption(operator);
    return id;
  }

  /** Turns a condition or group on or off. */
  async setEnabled(id: string, on: boolean): Promise<void> {
    const toggle = this.page.getByTestId(`tableBrowser.filters.enabled.${id}`);
    if (((await toggle.getAttribute('aria-checked')) === 'true') !== on) await toggle.click();
  }

  async applyFilters(): Promise<void> {
    await this.page.getByTestId('tableBrowser.filters.applyAll').click();
  }

  /** The SQL the filters generate, from "Show SQL". */
  async filterSql(): Promise<string> {
    await this.page.getByTestId('tableBrowser.filters.showSql').click();
    const preview = this.page.getByTestId('tableBrowser.filters.sqlPreview');
    await expect(preview).toBeVisible();
    const text = (await preview.getByRole('textbox').innerText()).replace(/\s+/g, ' ').trim();
    await this.page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    return text;
  }

  // Columns (DATA-5).

  async toggleColumn(key: string): Promise<void> {
    await this.page.getByTestId('tableBrowser.toolbar.columns').click();
    await this.page.getByTestId(`tableBrowser.columns.show.${key}`).click();
    await this.page.keyboard.press('Escape');
  }

  async pinColumn(key: string): Promise<void> {
    await this.page.getByTestId('tableBrowser.toolbar.columns').click();
    await this.page.getByTestId('tableBrowser.columns.pinMenu').click();
    await this.page.getByTestId(`tableBrowser.columns.pin.${key}`).click();
    await this.page.keyboard.press('Escape');
  }

  // Row detail (DATA-8).

  readonly rowDetail = (): Locator => this.page.getByTestId('rowDetail.panel');

  /** Shows the row detail panel for the active row (rowDetail.toggle, Mod+Shift+D). */
  async showRowDetail(): Promise<void> {
    if (await this.rowDetail().isVisible()) return;
    await this.page.getByTestId('grid.viewport').filter({ visible: true }).focus();
    await this.page.keyboard.press('ControlOrMeta+Shift+D');
    await expect(this.rowDetail()).toBeVisible();
  }

  /** A field of the row detail panel by column key; `.value`, `.type`, `.hex`, `.size`, `.save` are its parts. */
  rowField(key: string, part?: string): Locator {
    return this.page.getByTestId(`rowDetail.field.${key}${part ? `.${part}` : ''}`);
  }

  /** Opens the header's ··· menu (UI-4b) and returns an item another feature contributes, by command id
   *  (`transfer.export`…). */
  async contribution(commandId: string): Promise<Locator> {
    await this.root.getByTestId('tableBrowser.header.more').filter({ visible: true }).click();
    const item = this.page.getByTestId(`tableBrowser.toolbar.contribution.${commandId}`);
    await expect(item).toBeVisible();
    return item;
  }
}
