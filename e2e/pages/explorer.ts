import { expect, type Locator, type Page } from '@playwright/test';

// The schema explorer (WP 2.1): the sidebar tree of the open connection, its filter, context menu and DDL tab.

export class Explorer {
  readonly panel: Locator;
  readonly connectionName: Locator;
  readonly filterBox: Locator;
  readonly tree: Locator;

  constructor(readonly page: Page) {
    this.panel = page.getByTestId('explorer.panel');
    this.connectionName = page.getByTestId('explorer.header.name');
    this.filterBox = page.getByTestId('explorer.filter');
    this.tree = page.getByTestId('explorer.tree');
  }

  /** "← Databases": shows the start page's list, the connection still open. */
  async backToDatabases(): Promise<void> {
    await this.page.getByTestId('explorer.back').click();
  }

  /** Waits for the explorer of the connection called `name`. */
  async expectConnected(name: string): Promise<void> {
    await expect(this.connectionName).toHaveText(name);
  }

  /** The tree is virtualised: filtering brings a node into view. */
  async filter(text: string): Promise<void> {
    await this.filterBox.fill(text);
  }

  /** A tree row by its visible name (`suite_customers`, `public`…). */
  node(name: string | RegExp): Locator {
    return this.tree.getByRole('treeitem', { name }).first();
  }

  async expand(name: string | RegExp): Promise<void> {
    const node = this.node(name);
    if ((await node.getAttribute('aria-expanded')) !== 'true') await node.click();
    await expect(node).toHaveAttribute('aria-expanded', 'true');
  }

  /** Runs an object's default action (opens a table; the DDL until the table browser exists). */
  async open(name: string | RegExp): Promise<void> {
    await this.filter(typeof name === 'string' ? name : '');
    await this.node(name).dblclick();
  }

  /** Opens a node's context menu and picks a command. */
  async menu(name: string | RegExp, commandId: string): Promise<void> {
    await this.node(name).click({ button: 'right' });
    await this.page.getByTestId(`explorer.menu.item.${commandId}`).click();
  }

  /** The DDL tab's read-only editor. */
  ddl(): Locator {
    return this.page.getByTestId('explorer.ddl');
  }

  /** A row by its tree id: `table.public.suite_orders`, `group.public.view`, `schema.public`… */
  nodeById(id: string): Locator {
    return this.page.getByTestId(`explorer.node.${id}`);
  }

  /** Opens a node's context menu and returns it. */
  async openMenu(name: string | RegExp): Promise<Locator> {
    await this.node(name).click({ button: 'right' });
    const menu = this.page.getByTestId('explorer.menu');
    await expect(menu).toBeVisible();
    return menu;
  }

  /** An item of the open context menu, by its command id. */
  menuItem(commandId: string): Locator {
    return this.page.getByTestId(`explorer.menu.item.${commandId}`);
  }

  /** The database the window shows (the header). */
  database(): Locator {
    return this.page.getByTestId('explorer.header.database');
  }

  /** Switches the window's database with Mod+Shift+O. */
  async switchDatabase(name: string): Promise<void> {
    await this.tree.focus();
    await this.page.keyboard.press('ControlOrMeta+Shift+O');
    await expect(this.page.getByTestId('explorer.switcher')).toBeVisible();
    await this.page.getByTestId(`explorer.switcher.item.${name}`).click();
    await expect(this.database()).toContainText(name);
  }

  /** Shows or hides one schema with the visible-schemas filter. */
  async toggleSchema(name: string): Promise<void> {
    await this.page.getByTestId('explorer.schemaFilter.trigger').click();
    await this.page.getByTestId(`explorer.schemaFilter.item.${name}`).click();
    await this.page.keyboard.press('Escape');
  }

  /** The DDL tab's editor text. */
  ddlText(): Locator {
    return this.page.getByTestId('explorer.ddl.editor').filter({ visible: true });
  }
}
