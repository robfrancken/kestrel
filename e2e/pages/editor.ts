import { expect, type Locator, type Page } from '@playwright/test';

// The SQL editor (WP 1.10, CodeMirror 6): typing, running and error markers; Vim mode (WP 10.3).

export class Editor {
  readonly root: Locator;
  /** CodeMirror's content element, which has the textbox role. */
  readonly content: Locator;

  constructor(
    readonly page: Page,
    root?: Locator,
  ) {
    this.root = root ?? page.getByTestId('sql-editor').first();
    this.content = this.root.getByRole('textbox');
  }

  async text(): Promise<string> {
    return (await this.content.innerText()).replaceAll('\u00a0', ' ');
  }

  async focus(): Promise<void> {
    await this.content.focus();
  }

  /** Replaces the editor's text by typing it, so autocomplete and the like see real keystrokes. */
  async type(text: string): Promise<void> {
    await this.focus();
    await this.page.keyboard.press('ControlOrMeta+A');
    await this.page.keyboard.press('Delete');
    await this.page.keyboard.type(text);
  }

  /** Runs the statement at the cursor (Mod+Enter). */
  async run(): Promise<void> {
    await this.focus();
    await this.page.keyboard.press('ControlOrMeta+Enter');
  }

  /** Runs every statement (Mod+Shift+Enter). */
  async runAll(): Promise<void> {
    await this.focus();
    await this.page.keyboard.press('ControlOrMeta+Shift+Enter');
  }

  /**
   * The error markers CodeMirror's lint layer draws. The editor exposes no test id or role for them, so this is the
   * one place the e2e suite reads a CodeMirror class; specs only call this method.
   */
  errorMarkers(): Locator {
    return this.root.locator('.cm-lintRange-error');
  }

  async expectErrorMarker(): Promise<void> {
    await expect(this.errorMarkers().first()).toBeVisible();
  }

  /** Moves the cursor to the start or end of the text (Mod+Home / Mod+End). */
  async cursorTo(where: 'start' | 'end'): Promise<void> {
    await this.focus();
    await this.page.keyboard.press(where === 'start' ? 'ControlOrMeta+Home' : 'ControlOrMeta+End');
  }

  /** Selects the line the cursor is on, from its end back to its start. */
  async selectLineBackwards(): Promise<void> {
    await this.page.keyboard.press('End');
    await this.page.keyboard.press('Shift+Home');
  }

  /** The autocomplete list CodeMirror shows (role listbox), and its options. */
  completions(): Locator {
    return this.page.getByRole('listbox').getByRole('option');
  }

  /**
   * The text colour of the first token whose text is exactly `token`. CodeMirror's highlighter names its classes at
   * run time, so the colour is the stable thing to compare: a keyword's differs from an identifier's.
   */
  async tokenColor(token: string): Promise<string> {
    return this.content.evaluate((root, text) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.textContent?.indexOf(text) ?? -1;
        if (start >= 0 && node.parentElement) return getComputedStyle(node.parentElement).color;
      }
      return '';
    }, token);
  }

  /** Find and replace through CodeMirror's search panel (Mod+F): replaces every match, then closes the panel. */
  async replaceAll(find: string, replace: string): Promise<void> {
    await this.focus();
    await this.page.keyboard.press('ControlOrMeta+F');
    const findField = this.root.getByRole('textbox', { name: /find/i });
    await expect(findField).toBeVisible();
    await findField.fill(find);
    await this.root.getByRole('textbox', { name: /replace/i }).fill(replace);
    await this.root.getByRole('button', { name: /replace all/i }).click();
    await this.page.keyboard.press('Escape');
    await expect(findField).toBeHidden();
  }

  /** Vim mode's status line (WP 10.3): the mode and pending keys. */
  vimStatus(): Locator {
    return this.root.getByTestId('sql-editor.vimStatus');
  }

  /** Vim mode: types `keys` in normal mode (Escape first), e.g. `ggdd`. */
  async normal(keys: string): Promise<void> {
    await this.focus();
    await this.page.keyboard.press('Escape');
    await this.page.keyboard.type(keys);
  }

  /** Vim mode: runs an ex command (`w`, `q`) on Vim's command line. */
  async ex(command: string): Promise<void> {
    await this.normal(':');
    await this.page.keyboard.type(command);
    await this.page.keyboard.press('Enter');
  }

  /** The editor text's computed font size and family. */
  async font(): Promise<{ size: string; family: string }> {
    return this.content.evaluate((el) => {
      const style = getComputedStyle(el);
      return { size: style.fontSize, family: style.fontFamily };
    });
  }
}
