import { expect, type Locator, type Page } from '@playwright/test';

// Safety cues and controls (WP 2.6, design language D3): the title bar (tinted on production, always red, and on
// staging), the environment badge, the safe-mode status and its menu, and the dialog that confirms lowering the level.

export class Safety {
  /** The title bar: its own surface, except on production and staging, where the whole bar is tinted (#859). */
  readonly titleBar: Locator;
  readonly badge: Locator;
  readonly statusLabel: Locator;

  constructor(readonly page: Page) {
    this.titleBar = page.getByTestId('shell.titlebar');
    this.badge = page.getByTestId('safety.environment.badge');
    this.statusLabel = page.getByTestId('safety.status.label');
  }

  /** The colour the title bar computes to when tinted in `cue`, as the ui-kit's [data-env-tint] mixes it. */
  async tintOf(cue: string): Promise<string> {
    return this.cssColor(`color-mix(in oklab, ${cue} var(--env-tint-amount), var(--sidebar))`);
  }

  /** The colour a CSS colour expression computes to here, e.g. var(--env-production) → 'rgb(255, 90, 106)'. */
  async cssColor(css: string): Promise<string> {
    return this.page.evaluate((value) => {
      const probe = document.createElement('div');
      probe.style.color = value;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, css);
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
