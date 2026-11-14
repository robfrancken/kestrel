import { expect, type Locator, type Page } from '@playwright/test';

// Settings (WP 2.7, Mod+,): pages of sections, a row per setting key, search. A suite-wide section is a page of its
// own; an applet's sections share its page (UI design pass §2), and rarely changed settings fold under "More: …". It is
// a page in the main area: Escape goes back.

export class Settings {
  readonly view: Locator;
  readonly search: Locator;

  constructor(readonly page: Page) {
    this.view = page.getByTestId('settings.view');
    this.search = page.getByTestId('settings.search');
  }

  async open(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+,');
    await expect(this.view).toBeVisible();
  }

  async close(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await expect(this.view).toBeHidden();
  }

  /** Opens the page that holds a section, and the section's "More" folds. */
  async section(id: string): Promise<Locator> {
    await this.page
      .locator(
        `[data-testid="settings.sections.${id}"], [data-testid^="settings.sections."][data-sections~="${id}"]`,
      )
      .first()
      .click();
    const body = this.page.getByTestId(`settings.section.${id}`);
    await expect(body).toBeVisible();
    await this.openFolds(body);
    return body;
  }

  /** Opens every closed "More: …" fold inside `scope`. */
  async openFolds(scope: Locator): Promise<void> {
    const closed = scope.locator('[data-testid$=".more.toggle"][aria-expanded="false"]');
    while ((await closed.count()) > 0) await closed.first().click();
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

  /**
   * Picks a setting's choice: from a select, or (Settings v2) from a segmented control for a choice of two or three,
   * whose options' test ids are the control's plus `.<value>` (theme, density, editor keys, keyword case).
   */
  async select(key: string, value: string): Promise<void> {
    const control = this.control(key);
    if ((await control.getAttribute('role')) !== 'radiogroup') {
      await control.selectOption(value);
      return;
    }
    const option = this.page.getByTestId(`settings.setting.${key}.control.${value}`);
    await option.click();
    await expect(option).toHaveAttribute('aria-checked', 'true');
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

  /** Every setting key some section edits (`data-setting-key`), visiting each page in turn. */
  async keysShown(): Promise<string[]> {
    const pages = await this.page
      .locator('[data-testid^="settings.sections."]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
    const keys = new Set<string>();
    const content = this.page.getByTestId('settings.content');
    for (const entry of pages) {
      await this.page.getByTestId(entry).click();
      const id = entry.slice('settings.sections.'.length);
      await expect(this.page.getByTestId(`settings.page.${id}`)).toBeVisible();
      // Some sections are lazy components (safety, keymap): wait for their first setting before reading the keys.
      // A page with no settings of its own times out quietly.
      await expect(content.locator('[data-setting-key]').first())
        .toBeAttached({ timeout: 5_000 })
        .catch(() => undefined);
      await this.openFolds(content);
      const shown = await this.view
        .locator('[data-setting-key]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-setting-key') ?? ''));
      for (const key of shown) keys.add(key);
    }
    return [...keys].sort();
  }

  /** Searches the settings and returns the rows found. */
  async find(text: string): Promise<Locator> {
    await this.search.fill(text);
    return this.view.locator('[data-setting-key]');
  }

  async copyDiagnostics(): Promise<void> {
    await this.section('privacy');
    await this.page.getByTestId('settings.privacy.copyDiagnostics').click();
  }

  /** A theme's card radio in Settings → Appearance (theming design §3, §5), e.g. `nord` or `custom:midnight`. */
  themeCard(id: string): Locator {
    return this.page.getByTestId(`settings.themes.card.${id}`);
  }

  /** Imports a VS Code theme through the preview dialog; the file dialog must be stubbed to answer the file. */
  async importTheme(): Promise<void> {
    await this.section('appearance');
    await this.page.getByTestId('settings.themes.import').click();
    const dialog = this.page.getByTestId('settings.themes.importDialog');
    await expect(dialog).toBeVisible();
    await this.page.getByTestId('settings.themes.importDialog.save').click();
    await expect(dialog).toBeHidden();
  }

  /** The keys of the settings a search finds. */
  async foundKeys(text: string): Promise<string[]> {
    const rows = await this.find(text);
    await expect(rows.first()).toBeVisible();
    return rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-setting-key') ?? ''));
  }
}
