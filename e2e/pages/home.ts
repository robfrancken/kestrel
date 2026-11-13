import { expect, type Locator, type Page } from '@playwright/test';

// Home (UI design pass §3): the start screen. With no Project, the welcome and its choices; with one, its header, the
// one notice, the stat tiles, a row per applet and Activity.

export class Home {
  readonly root: Locator;
  /** The sidebar's Home line. */
  readonly tile: Locator;
  /** The Project's name, in the header. */
  readonly title: Locator;
  readonly notice: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('shell.home');
    this.tile = page.getByTestId('shell.rail.home');
    this.title = page.getByTestId('home.title');
    this.notice = page.getByTestId('home.notice');
  }

  section(id: string): Locator {
    return this.page.getByTestId(`home.section.${id}`);
  }

  /** An applet's row: the whole row opens the applet. */
  tool(appletId: string): Locator {
    return this.page.getByTestId(`home.tool.${appletId}`);
  }

  /** The row's sentence. */
  toolState(appletId: string): Locator {
    return this.page.getByTestId(`home.tool.${appletId}.state`);
  }

  /** One of the welcome's choices: `project`, `connect` or `import`. */
  choice(key: string): Locator {
    return this.page.getByTestId(`home.empty.action.${key}`);
  }

  /** Makes `projectId` the window's Project through the sidebar's Project switcher. */
  async useProject(projectId: string): Promise<void> {
    await this.page.getByTestId('projects.picker.trigger').click();
    await this.page.getByTestId(`projects.picker.project.${projectId}`).click();
    await expect(this.page.getByTestId('home.header')).toBeVisible();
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
