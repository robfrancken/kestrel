import { expect, type Locator, type Page } from '@playwright/test';

import type { Settings } from './settings';

// Settings → Network (suite principles §3.4): the ledger's rows, grouped by applet.

export class Network {
  readonly section: Locator;
  readonly rows: Locator;
  readonly refreshButton: Locator;

  constructor(readonly page: Page) {
    this.section = page.getByTestId('network.section');
    this.rows = page.getByTestId('network.row');
    this.refreshButton = page.getByTestId('network.refresh');
  }

  /** Opens Settings at the Network section and waits for the ledger to load. */
  async open(settings: Settings): Promise<void> {
    await settings.open();
    await settings.section('network');
    await expect(this.section).toBeVisible();
    await expect(this.refreshButton).toBeEnabled();
  }

  async refresh(): Promise<void> {
    await this.refreshButton.click();
    await expect(this.refreshButton).toBeEnabled();
  }

  /** Each row's host:port and what configured it, as shown. */
  async entries(): Promise<{ hostPort: string; owner: string }[]> {
    return Promise.all(
      (await this.rows.all()).map(async (row) => ({
        hostPort: (await row.getByTestId('network.row.host').innerText()).trim(),
        owner: (await row.getByTestId('network.row.owner').innerText()).trim(),
      })),
    );
  }
}
