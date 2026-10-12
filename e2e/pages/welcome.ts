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

  /** Every row whose text matches `name`. */
  connections(name: string): Locator {
    return this.tree.getByRole('treeitem').filter({ hasText: name });
  }

  /** Imports a {brand} connection file through the welcome view's button (the file dialog is stubbed by the test). */
  async importFile(): Promise<void> {
    await this.page.getByTestId('connections.welcome.import').click();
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

  /** The error the "Connecting…" dialog shows when opening fails. */
  openingError(): Locator {
    return this.page.getByTestId('connections.opening.error');
  }

  /** The "Connecting…" dialog shown while a connection opens. */
  opening(): Locator {
    return this.page.getByTestId('connections.opening');
  }

  /** Opens a row's menu from the keyboard (Shift+F10) and picks an item: `duplicate`, `export`, `delete`… */
  async rowMenu(name: string, item: string): Promise<void> {
    await this.connection(name).focus();
    await this.page.keyboard.press('Shift+F10');
    await this.page.getByTestId(`connections.tree.menuItem.${item}`).click();
  }

  /** Opens the connection form for a saved connection (F2 on its row). */
  async edit(name: string): Promise<ConnectionForm> {
    await this.connection(name).focus();
    await this.page.keyboard.press('F2');
    const form = new ConnectionForm(this.page);
    await expect(form.body).toBeVisible();
    return form;
  }

  /** A recent connection's entry, by its id. */
  recent(connectionId: string): Locator {
    return this.page.getByTestId(`connections.recent.${connectionId}`);
  }

  /** The drop position on a row is taken from the pointer: the middle of a group row drops inside it. */
  async drag(name: string, onto: string): Promise<void> {
    await this.connection(name).dragTo(this.connection(onto));
  }

  /**
   * Runs the "import connections from other apps" wizard (WP 2.8) for one source with its defaults: every candidate,
   * no group. Returns the summary, still on screen; `finishImport` closes it.
   */
  async importFromApp(source: 'tableplus' | 'dbeaver' | 'beekeeper' | 'sequelAce'): Promise<Locator> {
    const wizard = this.page.getByTestId('import-connections.wizard');
    await expect(wizard).toBeVisible();
    await this.page.getByTestId(`import-connections.source.${source}`).click();
    await this.page.getByTestId('import-connections.next').click();
    await this.page.getByTestId('import-connections.next').click();
    await this.page.getByTestId('import-connections.import').click();
    const summary = this.page.getByTestId('import-connections.summary');
    await expect(summary).toBeVisible();
    return summary;
  }

  async finishImport(): Promise<void> {
    await this.page.getByTestId('import-connections.done').click();
    await expect(this.page.getByTestId('import-connections.wizard')).toBeHidden();
  }
}
