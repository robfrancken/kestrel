import { expect, type Locator, type Page } from '@playwright/test';

import { Editor } from './editor';
import { Grid } from './grid';

// The app shell (03 §2): tabs, the command palette, the sidebar and panels, and the status bar.

export type PanelLocation = 'right' | 'bottom';

export class Shell {
  readonly root: Locator;
  readonly tabStrip: Locator;
  readonly palette: Locator;
  readonly paletteInput: Locator;
  readonly sidebar: Locator;
  readonly statusBar: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('shell.root');
    this.tabStrip = page.getByTestId('shell.tabs');
    this.palette = page.getByTestId('shell.palette');
    this.paletteInput = page.getByTestId('shell.palette.input');
    this.sidebar = page.getByTestId('shell.sidebar');
    this.statusBar = page.getByTestId('shell.statusbar');
  }

  /** Every open tab, in order. */
  tabs(): Locator {
    return this.tabStrip.getByRole('tab');
  }

  tab(title: string | RegExp): Locator {
    return this.tabStrip.getByRole('tab', { name: title });
  }

  activeTab(): Locator {
    return this.tabStrip.getByRole('tab', { selected: true });
  }

  async activateTab(title: string | RegExp): Promise<void> {
    await this.tab(title).click();
    await expect(this.tab(title)).toHaveAttribute('aria-selected', 'true');
  }

  async closeTab(title: string | RegExp): Promise<void> {
    const tab = this.tab(title);
    const testId = await tab.getAttribute('data-testid');
    if (!testId) throw new Error(`The tab "${String(title)}" has no test id.`);
    await tab.hover();
    await this.page.getByTestId(`${testId}.close`).click();
    await expect(tab).toHaveCount(0);
  }

  async openPalette(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+Shift+P');
    await expect(this.paletteInput).toBeFocused();
  }

  paletteItem(commandId: string): Locator {
    return this.page.getByTestId(`shell.palette.item.${commandId}`);
  }

  /** Runs a command from the palette by typing its title (or part of it) and pressing Enter. */
  async runCommand(title: string, commandId?: string): Promise<void> {
    await this.openPalette();
    await this.paletteInput.fill(title);
    if (commandId) await expect(this.paletteItem(commandId)).toBeVisible();
    await this.page.keyboard.press('Enter');
    await expect(this.palette).toBeHidden();
  }

  async toggleSidebar(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+B');
  }

  sidebarPanel(panelId: string): Locator {
    return this.page.getByTestId(`shell.sidebar.${panelId}`);
  }

  panel(location: PanelLocation): Locator {
    return this.page.getByTestId(`shell.panel.${location}`);
  }

  /** Shows a panel's body, opening its tab in the right or bottom panel first. */
  async openPanel(location: PanelLocation, panelId: string): Promise<Locator> {
    const body = this.page.getByTestId(`shell.panel.${location}.${panelId}`);
    if (!(await this.panel(location).isVisible())) {
      await this.page.keyboard.press(location === 'bottom' ? 'ControlOrMeta+J' : 'ControlOrMeta+Alt+B');
    }
    await this.page.getByTestId(`shell.panel.${location}.tab.${panelId}`).click();
    await expect(body).toBeVisible();
    return body;
  }

  async closePanel(location: PanelLocation): Promise<void> {
    await this.page.getByTestId(`shell.panel.${location}.close`).click();
    await expect(this.panel(location)).toBeHidden();
  }

  statusItem(itemId: string): Locator {
    return this.page.getByTestId(`shell.statusbar.${itemId}`);
  }

  /** The query tab on screen (WP 2.3a); inactive tabs stay mounted but hidden. */
  queryTab(): Locator {
    return this.page.getByTestId('query.tab').filter({ visible: true });
  }

  /** The editor of the query tab on screen. */
  queryEditor(): Editor {
    return new Editor(this.page, this.queryTab().getByTestId('sql-editor'));
  }

  /** The grid of the result on screen in the query tab on screen. */
  resultGrid(): Grid {
    return new Grid(this.page, this.queryTab().getByTestId('grid.root').filter({ visible: true }));
  }

  /** The row count of the result on screen ("1,000,000 rows"), live while it streams. */
  resultCount(): Locator {
    return this.queryTab()
      .locator('[data-testid^="query.result."][data-testid$=".count"]')
      .filter({ visible: true });
  }
}
