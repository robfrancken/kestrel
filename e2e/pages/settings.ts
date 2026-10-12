import { expect, type Locator, type Page } from '@playwright/test';

// Settings (WP 2.7, Mod+,): sections, a row per setting key, search.

export class Settings {
  readonly dialog: Locator;
  readonly search: Locator;

  constructor(readonly page: Page) {
    this.dialog = page.getByTestId('settings.dialog');
    this.search = page.getByTestId('settings.search');
  }

  async open(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+,');
    await expect(this.dialog).toBeVisible();
  }

  async close(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await expect(this.dialog).toBeHidden();
  }

  async section(id: string): Promise<Locator> {
    await this.page.getByTestId(`settings.sections.${id}`).click();
    const body = this.page.getByTestId(`settings.section.${id}`);
    await expect(body).toBeVisible();
    return body;
  }

  /** The control of one setting, e.g. `editor.tabSize`. */
  control(key: string): Locator {
    return this.page.getByTestId(`settings.setting.${key}.control`);
  }

  error(key: string): Locator {
    return this.page.getByTestId(`settings.setting.${key}.error`);
  }

  /** Types a value into a text or number setting and leaves the field so it saves. */
  async setText(key: string, value: string): Promise<void> {
    await this.control(key).fill(value);
    await this.control(key).press('Tab');
  }

  async select(key: string, value: string): Promise<void> {
    await this.control(key).selectOption(value);
  }

  async reset(key: string): Promise<void> {
    await this.page.getByTestId(`settings.setting.${key}.reset`).click();
  }

  /** A command's row in the keymap section (WP 2.7). */
  keymapRow(commandId: string): Locator {
    return this.page.getByTestId(`settings.keymap.row.${commandId}`);
  }

  /** Rebinds a command in the keymap section: record, then press the new keys. Returns the binding shown. */
  async rebind(commandId: string, keys: string): Promise<Locator> {
    await this.section('keymap');
    await this.page.getByTestId('settings.keymap.search').fill(commandId);
    await this.page.getByTestId(`settings.keymap.${commandId}.record`).click();
    await this.page.keyboard.press(keys);
    const binding = this.page.getByTestId(`settings.keymap.row.${commandId}.binding`);
    await expect(this.page.getByTestId(`settings.keymap.row.${commandId}.source`)).toBeVisible();
    return binding;
  }
}
