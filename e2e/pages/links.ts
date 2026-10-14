import { expect, type Locator, type Page } from '@playwright/test';

// The link confirmation sheet (suite principles §5.2, F4): a link from outside the app shows it; only Open runs it.

export class LinkSheet {
  readonly root: Locator;
  readonly message: Locator;
  readonly openButton: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('handoffs.sheet');
    this.message = page.getByTestId('handoffs.sheet.message');
    this.openButton = page.getByTestId('handoffs.sheet.open');
  }

  async open(): Promise<void> {
    await this.openButton.click();
    await expect(this.root).toBeHidden();
  }

  async close(): Promise<void> {
    await this.page.getByTestId('handoffs.sheet.close').click();
    await expect(this.root).toBeHidden();
  }
}
