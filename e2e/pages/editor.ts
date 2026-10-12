import { expect, type Locator, type Page } from '@playwright/test';

// The SQL editor (WP 1.10, CodeMirror 6): typing, running and error markers.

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
}
