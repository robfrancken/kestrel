import { expect, type Locator, type Page } from '@playwright/test';

// Paste as new rows (database 1.x §4.1, DATA-15): the mapping preview that ⇧⌘V (Ctrl+Shift+V) opens over an editable
// grid. Clipboard text is set with `recordClipboard` and `navigator.clipboard.writeText` in the page.

export class PasteRows {
  readonly root: Locator;
  readonly title: Locator;
  readonly add: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('edits.pasteRows');
    this.title = page.getByTestId('edits.pasteRows.title');
    this.add = page.getByTestId('edits.pasteRows.add');
  }

  /** Opens the preview with the shortcut, with the grid focused. */
  async open(grid: Locator): Promise<void> {
    await grid.focus();
    await this.page.keyboard.press('ControlOrMeta+Shift+V');
    await expect(this.root).toBeVisible();
  }

  /** The column a clipboard column (0-based) goes into; '' is Skip. */
  mapping(index: number): Locator {
    return this.page.getByTestId(`edits.pasteRows.map.${index}`);
  }

  /** Accepts with Enter, the fast path: Add is the default button. */
  async accept(): Promise<void> {
    await expect(this.add).toBeFocused();
    await this.page.keyboard.press('Enter');
    await expect(this.root).toBeHidden();
  }
}
