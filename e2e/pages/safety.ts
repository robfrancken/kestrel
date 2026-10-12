import { expect, type Locator, type Page } from '@playwright/test';

// Safety cues and controls (WP 2.6): the window accent, the environment badge, the safe-mode status and its menu,
// and the dialog that confirms lowering the level.

export class Safety {
  readonly accent: Locator;
  readonly badge: Locator;
  readonly statusLabel: Locator;

  constructor(readonly page: Page) {
    this.accent = page.getByTestId('shell.accent');
    this.badge = page.getByTestId('safety.environment.badge');
    this.statusLabel = page.getByTestId('safety.status.label');
  }

  /** The accent strip's colour, as the browser computed it. */
  async accentColor(): Promise<string> {
    return this.accent.evaluate((el) => getComputedStyle(el).backgroundColor);
  }

  /** Picks a level in the status bar's safe-mode menu (`off`, `readOnly`, `default`…). */
  async setLevel(level: string): Promise<void> {
    await this.page.getByTestId('safety.status.trigger').click();
    await this.page.getByTestId(`safety.status.level.${level}`).click();
  }

  readonly lowerDialog = (): Locator => this.page.getByTestId('safety.lower.dialog');

  /** Confirms lowering the level, typing the connection's name when asked. */
  async confirmLower(typedName?: string): Promise<void> {
    await expect(this.lowerDialog()).toBeVisible();
    if (typedName !== undefined) await this.page.getByTestId('safety.lower.typedName').fill(typedName);
    await this.page.getByTestId('safety.lower.confirm').click();
    await expect(this.lowerDialog()).toBeHidden();
  }
}
