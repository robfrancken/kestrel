import { expect, type Locator, type Page } from '@playwright/test';

// Home (home design §2–§3): the start screen, its sections and their cards and actions.

export class Home {
  readonly root: Locator;
  /** The rail's top tile: the brand's mark. */
  readonly tile: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('shell.home');
    this.tile = page.getByTestId('shell.rail.home');
  }

  section(id: string): Locator {
    return this.page.getByTestId(`home.section.${id}`);
  }

  /** A card: `connection`, `project`, `server` or `event`, by its id. */
  card(kind: string, id: string): Locator {
    return this.page.getByTestId(`home.card.${kind}.${id}`);
  }

  action(id: string): Locator {
    return this.page.getByTestId(`home.action.${id}`);
  }

  /** Goes Home with ⌘⌥0 / Ctrl+Alt+0. */
  async show(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+Alt+0');
    await expect(this.root).toBeVisible();
  }

  /** Leaves Home for the first applet with ⌘⌥1 / Ctrl+Alt+1. */
  async leave(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+Alt+1');
    await expect(this.root).toHaveCount(0);
  }
}
