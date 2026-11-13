import { expect, type Locator, type Page } from '@playwright/test';

// The row detail panel's foreign keys (database 1.x §3.1): Pick… on a foreign-key field, and the Referenced by
// section with Open and Count; bulk mode's header (§4.1). The fields themselves are TableBrowser.rowField.

export class RowDetail {
  readonly root: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('rowDetail.panel');
  }

  /** Bulk mode's "Editing 12 rows". */
  readonly bulkCount = (): Locator => this.page.getByTestId('rowDetail.bulk.count');

  /** Sets a text field's value and leaves it, which commits it (on every selected row in bulk mode). */
  async setText(column: string, value: string): Promise<void> {
    const field = this.page.getByTestId(`rowDetail.field.${column}.value`);
    await field.fill(value);
    await field.press('Tab');
  }

  /** The Pick… button of a foreign-key field, by column key. */
  pickButton(column: string): Locator {
    return this.page.getByTestId(`rowDetail.pick.${column}`);
  }

  /** A Referenced by line, by its label (`suite_orders.customer_id`, from "suite_orders.customer_id points here"). */
  referencedBy(label: string | RegExp): Locator {
    return this.page.getByTestId('rowDetail.referencedBy').getByRole('listitem').filter({ hasText: label });
  }

  /** Counts a Referenced by line's rows and returns the line's result ("2 rows"). */
  async count(label: string | RegExp): Promise<Locator> {
    const line = this.referencedBy(label);
    await line.locator('[data-testid$=".count"]').click();
    const result = line.locator('[data-testid$=".result"]');
    await expect(result).toBeVisible();
    return result;
  }

  async open(label: string | RegExp): Promise<void> {
    await this.referencedBy(label).locator('[data-testid$=".open"]').click();
  }
}
