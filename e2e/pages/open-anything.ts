import { expect, type Locator, type Page } from '@playwright/test';

// Open Anything (WP 2.1, Mod+P): objects, recent items, saved queries and connections in one list.

export class OpenAnything {
  readonly dialog: Locator;
  readonly input: Locator;
  readonly list: Locator;

  constructor(readonly page: Page) {
    this.dialog = page.getByTestId('openAnything.dialog');
    this.input = page.getByTestId('openAnything.input');
    this.list = page.getByTestId('openAnything.list');
  }

  async open(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+P');
    await expect(this.input).toBeFocused();
  }

  async search(text: string): Promise<void> {
    await this.input.fill(text);
  }

  /** An item by its key: `object.<scope>.<name>`, `connection.<id>`, `savedQuery.<id>`, `recent.…`. */
  item(key: string): Locator {
    return this.page.getByTestId(`openAnything.item.${key}`);
  }

  /** Every item whose text matches. */
  items(text?: string | RegExp): Locator {
    const all = this.list.getByRole('option');
    return text === undefined ? all : all.filter({ hasText: text });
  }

  /** Searches and runs the default action of the first item matching `text`. */
  async choose(text: string): Promise<void> {
    await this.open();
    await this.search(text);
    await expect(this.items(text).first()).toBeVisible();
    await this.items(text).first().click();
    await expect(this.dialog).toBeHidden();
  }
}
