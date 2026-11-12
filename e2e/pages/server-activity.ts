import { expect, type Locator, type Page } from '@playwright/test';

// The Server activity tab (WP 5.10): the Sessions treegrid and its details, the Locks and Server views.

export class ServerActivity {
  readonly tab: Locator;
  readonly tree: Locator;
  readonly detail: Locator;

  constructor(readonly page: Page) {
    this.tab = page.getByTestId('serverActivity.tab');
    this.tree = page.getByTestId('serverActivity.sessions.tree');
    this.detail = page.getByTestId('serverActivity.detail');
  }

  /** Opens the tab from the palette and waits for its sessions. */
  async open(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+K');
    await this.page.getByTestId('shell.palette.input').fill('Server activity');
    await expect(this.page.getByTestId('shell.palette.item.serverActivity.open')).toBeVisible();
    await this.page.keyboard.press('Enter');
    await expect(this.tree).toBeVisible();
  }

  rows(): Locator {
    return this.tree.locator('[data-testid="serverActivity.sessions.row"]');
  }

  /** The session whose row reads `text` (its statement, user or application). */
  row(text: string | RegExp): Locator {
    return this.rows().filter({ hasText: text });
  }

  /** The session with backend id `id`: an idle MySQL thread shows no statement to find it by. */
  rowById(id: string): Locator {
    return this.tree.locator(`[data-testid="serverActivity.sessions.row"][data-process-id="${id}"]`);
  }

  /** A detail pane action: copy, open, explain, cancelQuery, endSession. */
  action(name: 'copy' | 'open' | 'explain' | 'cancelQuery' | 'endSession'): Locator {
    return this.page.getByTestId(`serverActivity.detail.${name}`);
  }

  async view(name: 'sessions' | 'locks' | 'server'): Promise<void> {
    await this.page.getByTestId(`serverActivity.view.${name}`).click();
  }

  interval(): Locator {
    return this.page.getByTestId('serverActivity.toolbar.interval');
  }

  async refresh(): Promise<void> {
    await this.page.getByTestId('serverActivity.toolbar.refresh').click();
  }
}
