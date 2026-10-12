import { expect, type Locator, type Page } from '@playwright/test';

// The table browser's tab (WP 2.2): toolbar, status line and pager around the grid (see grid.ts for the cells).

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

  /** The SQL the current page ran (the status line's title). */
  async ranSql(): Promise<string> {
    return (await this.sql.getAttribute('title')) ?? '';
  }

  /** Opens "Review & commit" for the staged changes. */
  async review(): Promise<void> {
    await this.page.getByTestId('tableBrowser.toolbar.review').click();
  }
}
