import { expect, type Locator, type Page } from '@playwright/test';

import { ConnectionForm } from './connection-form';

// The welcome view (WP 1.11): saved connections, recents, and the way into the connection form.

export class Welcome {
  readonly root: Locator;
  readonly search: Locator;
  readonly tree: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('connections.welcome');
    this.search = page.getByTestId('connections.welcome.search');
    this.tree = page.getByTestId('connections.tree');
  }

  async newConnection(): Promise<ConnectionForm> {
    await this.page.getByTestId('connections.welcome.new').click();
    const form = new ConnectionForm(this.page);
    await expect(form.body).toBeVisible();
    return form;
  }

  /** A saved connection's row, by its name. */
  connection(name: string): Locator {
    return this.tree.getByRole('treeitem').filter({ hasText: name }).first();
  }

  /** Opens a saved connection in this window, as a double-click on its row does. */
  async connect(name: string): Promise<void> {
    await this.connection(name).dblclick();
  }

  /** Focuses a connection's row and presses Delete; the confirmation dialog follows. */
  async deleteConnection(name: string): Promise<void> {
    await this.connection(name).focus();
    await this.page.keyboard.press('Delete');
  }

  /** The "Connecting…" dialog shown while a connection opens. */
  opening(): Locator {
    return this.page.getByTestId('connections.opening');
  }
}
