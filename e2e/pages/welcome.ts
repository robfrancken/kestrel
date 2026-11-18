import { expect, type Locator, type Page } from '@playwright/test';

import { ConnectionForm } from './connection-form';

// The database applet's start page (WP 1.11; the list of databases since UI-4a, board NebList): saved connections,
// grouped by project, and the way into the connection form. With no connection and no group yet it is the first-run
// page instead (UI-12 item 3, board PatEmpty v2), whose one action, Add a database, opens the same form.

/** A connection row's name, which opens it on a click. */
const NAME_CELL = '[data-testid^="connections.tree.name."]';

/** A pattern for `text` and nothing more. */
const exactly = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

export class Welcome {
  readonly root: Locator;
  readonly search: Locator;
  readonly tree: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('connections.welcome');
    this.search = page.getByTestId('connections.welcome.search');
    this.tree = page.getByTestId('connections.tree');
  }

  /** The list's New connection, or the first run's Add a database while there is no connection yet. */
  async newConnection(): Promise<ConnectionForm> {
    await this.page
      .getByTestId('connections.welcome.new')
      .or(this.page.getByTestId('connections.firstRun.add'))
      .click();
    const form = new ConnectionForm(this.page);
    await expect(form.body).toBeVisible();
    return form;
  }

  /** Every row whose text matches `name`. */
  connections(name: string): Locator {
    return this.tree.getByRole('treeitem').filter({ hasText: name });
  }

  /** Imports a {brand} connection file through the header's ··· menu (the file dialog is stubbed by the test). */
  async importFile(): Promise<void> {
    await this.page.getByTestId('connections.welcome.header.more').click();
    await this.page.getByTestId('connections.welcome.importFile').click();
  }

  /** A row, a connection's or a group's, whose text has `name`: its target and badges count too. */
  connection(name: string): Locator {
    return this.tree.getByRole('treeitem').filter({ hasText: name }).first();
  }

  /**
   * A saved connection's row by its name alone. The row also shows the connection's target, and a SQLite file's path
   * can hold any word: in a run whose output folder is `devtest`, every SQLite row has `dev` in it (ROB-135).
   */
  named(name: string): Locator {
    const nameCell = this.page.locator(NAME_CELL).filter({ hasText: exactly(name) });
    return this.tree.getByRole('treeitem').filter({ has: nameCell }).first();
  }

  /**
   * Opens a saved connection in this window, as a double-click on its card does. A double-click on the name works too:
   * its first click opens the connection, and the opening dialog ignores the second.
   */
  async connect(name: string): Promise<void> {
    await this.named(name).locator(NAME_CELL).dblclick();
  }

  /** Opens a saved connection with a click on its name in the list. */
  async openFromList(name: string): Promise<void> {
    await this.named(name).locator(NAME_CELL).click();
  }

  /** Focuses a connection's row and presses Delete; the confirmation dialog follows. */
  async deleteConnection(name: string): Promise<void> {
    await this.named(name).focus();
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
    await this.named(name).focus();
    await this.page.keyboard.press('Shift+F10');
    await this.page.getByTestId(`connections.tree.menuItem.${item}`).click();
  }

  /** Opens the connection form for a saved connection (F2 on its row). */
  async edit(name: string): Promise<ConnectionForm> {
    await this.named(name).focus();
    await this.page.keyboard.press('F2');
    const form = new ConnectionForm(this.page);
    await expect(form.body).toBeVisible();
    return form;
  }

  /** When a connection's row says it was last opened ("Opened just now"), by its id. */
  lastOpened(connectionId: string): Locator {
    return this.page
      .getByTestId(`connections.tree.row.${connectionId}`)
      .getByTestId('connections.tree.lastUsed');
  }

  /**
   * Drags the connection `name` onto the row `onto`, a group's or a connection's. The drop position on a row is taken
   * from the pointer: the middle of a group row drops inside it.
   */
  async drag(name: string, onto: string): Promise<void> {
    await this.named(name).dragTo(this.connection(onto));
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
