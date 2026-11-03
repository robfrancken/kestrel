import { expect, type Locator, type Page } from '@playwright/test';

// The snippets panel (WP 5.13): its toolbar, the new-snippet dialog, import and export. Rows are found by the name
// they show.

export class Snippets {
  readonly panel: Locator;
  readonly dialog: Locator;
  readonly importDialog: Locator;

  constructor(readonly page: Page) {
    this.panel = page.getByTestId('snippets.panel');
    this.dialog = page.getByTestId('snippets.dialog');
    this.importDialog = page.getByTestId('snippets.import.dialog');
  }

  /** The row that shows `name`. */
  item(name: string | RegExp): Locator {
    return this.panel.locator('[data-testid^="snippets.item."][role="listitem"]').filter({ hasText: name });
  }

  /** New snippet, filled in and saved; `scope` is 'global' (every connection, the default) or 'connection'. */
  async create(snippet: {
    name: string;
    prefix?: string;
    body: string;
    scope?: 'global' | 'connection';
  }): Promise<void> {
    await this.panel.getByTestId('snippets.panel.new').click();
    await expect(this.dialog).toBeVisible();
    await this.dialog.getByTestId('snippets.dialog.name').fill(snippet.name);
    if (snippet.prefix) await this.dialog.getByTestId('snippets.dialog.prefix').fill(snippet.prefix);
    if (snippet.scope) await this.dialog.getByTestId('snippets.dialog.scope').selectOption(snippet.scope);
    await this.dialog.getByTestId('snippets.dialog.body').fill(snippet.body);
    await this.dialog.getByTestId('snippets.dialog.save').click();
    await expect(this.dialog).toBeHidden();
    await expect(this.item(snippet.name)).toBeVisible();
  }

  /** Deletes the snippet named `name`, confirming. */
  async remove(name: string): Promise<void> {
    await this.item(name).locator('[data-testid^="snippets.item."][data-testid$=".delete"]').click();
    await this.page.getByTestId('shell.dialog.confirm').click();
    await expect(this.item(name)).toHaveCount(0);
  }

  /** Export…: the test answers the save dialog first (stubFileDialogs). */
  async exportListed(): Promise<void> {
    await this.panel.getByTestId('snippets.panel.export').click();
  }

  /** Import…: the test answers the open dialog first (stubFileDialogs); then the scope, and Import. */
  async importFile(scope: 'global' | 'connection' = 'global'): Promise<void> {
    await this.panel.getByTestId('snippets.panel.import').click();
    await expect(this.importDialog).toBeVisible();
    await this.importDialog.getByTestId('snippets.import.scope').selectOption(scope);
    await this.importDialog.getByTestId('snippets.import.confirm').click();
    await expect(this.importDialog).toBeHidden();
  }
}
