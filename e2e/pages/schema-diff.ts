import { expect, type Locator, type Page } from '@playwright/test';

// The Schema diff tab (WP 5.12): the source picker, Compare, the difference tree, the script pane and the review
// before Apply. Rows are found by the object name they show.

export class SchemaDiff {
  readonly tab: Locator;
  readonly tree: Locator;
  readonly summary: Locator;
  readonly script: Locator;
  readonly review: Locator;

  constructor(readonly page: Page) {
    this.tab = page.getByTestId('schemaDiff.tab').filter({ visible: true });
    this.tree = page.getByTestId('schemaDiff.tree');
    this.summary = page.getByTestId('schemaDiff.summary');
    this.script = page.getByTestId('schemaDiff.script.text');
    this.review = page.getByTestId('schemaDiff.review');
  }

  /** Picks the source connection by id; its database and schema stay the defaults. */
  async pickSource(connectionId: string): Promise<void> {
    await this.page.getByTestId('schemaDiff.source.connection').selectOption(connectionId);
  }

  /** Compare, then waits for the summary of the result. */
  async compare(options: { timeout?: number } = {}): Promise<void> {
    await this.page.getByTestId('schemaDiff.compare').click();
    await expect(this.summary).toBeVisible(options);
    // UI-27: the result opens on Changes; the tree, DDL and script are under Details.
    await this.page.getByTestId('schemaDiff.view.details').click();
  }

  /** The tree row that shows `name`. */
  row(name: string | RegExp): Locator {
    return this.tree.locator('[data-testid^="schemaDiff.tree.row."]').filter({ hasText: name });
  }

  async selectAll(): Promise<void> {
    await this.page.getByTestId('schemaDiff.tree.selectAll').click();
  }

  /** Save as file: the save dialog opens (stub it first). */
  async saveScript(): Promise<void> {
    await this.page.getByTestId('schemaDiff.script.save').click();
  }

  /** Apply, then the review's Apply: the safety gate may still ask. */
  async apply(): Promise<void> {
    await this.page.getByTestId('schemaDiff.script.apply').click();
    await expect(this.review).toBeVisible();
    await this.page.getByTestId('schemaDiff.review.confirm').click();
  }
}
