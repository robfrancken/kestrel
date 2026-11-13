import { expect, type Locator, type Page } from '@playwright/test';

import { Shell } from './shell';

// The ER diagram tab (WP 5.8): the canvas and how its layout ran, the table list's search, a table's node and edges,
// and the focused table's details.

export class ErDiagram {
  readonly root: Locator;
  readonly canvas: Locator;
  readonly search: Locator;
  readonly details: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('erDiagram.root').filter({ visible: true });
    this.canvas = page.getByTestId('erDiagram.canvas');
    this.search = page.getByTestId('erDiagram.list.search');
    this.details = page.getByTestId('erDiagram.details');
  }

  /** Show ER diagram from the palette (the connection's current scope), waiting for the laid-out diagram. */
  async open(): Promise<void> {
    await new Shell(this.page).runCommand('Show ER diagram', 'erDiagram.open');
    await expect(this.root).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
  }

  /** Finds a table by its name in the list and focuses it on the canvas. */
  async find(name: string): Promise<void> {
    await this.search.fill(name);
    await expect(this.page.getByTestId(`erDiagram.list.item.${name}`)).toBeVisible();
    await this.search.press('Enter');
    await expect(this.page.getByTestId('erDiagram.details.name')).toHaveText(name);
  }

  node(name: string): Locator {
    return this.page.getByTestId(`erDiagram.node.${name}`);
  }

  /** A key's edge, by its table and the constraint's name (SQLite's driver names its keys `<table>_fk_<n>`). */
  edge(table: string, constraint: string): Locator {
    return this.page.getByTestId(`erDiagram.edge.${table}.${constraint}`);
  }
}
