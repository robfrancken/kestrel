import { expect, type Locator, type Page } from '@playwright/test';

// The data grid (WP 1.9, `@suite/grid`): cell access, selection, editing and copy. Rows and cells are found by
// their ARIA roles and the ARIA row and column indexes the grid sets (the header is row 1, data row 0 is row 2);
// the grid gives individual cells no test ids of their own.

export class Grid {
  readonly root: Locator;
  readonly viewport: Locator;
  readonly editor: Locator;
  readonly editorInput: Locator;

  constructor(
    readonly page: Page,
    root?: Locator,
  ) {
    this.root = root ?? page.getByTestId('grid.root').first();
    this.viewport = this.root.getByTestId('grid.viewport');
    this.editor = page.getByTestId('grid.editor');
    this.editorInput = page.getByTestId('grid.editor.input');
  }

  /** Resolves once the grid has painted its first rows (the `grid-first-rows` mark, 04 §6). */
  async waitForRows(): Promise<void> {
    await this.page.waitForFunction(() => performance.getEntriesByName('grid-first-rows').length > 0);
    await expect(this.viewport).toBeVisible();
  }

  /** A column's header cell, by column key (its name; `name#index` for a repeated name). The header's accessible
   * name also holds the type and its buttons, so it is found by the grid's `data-column` instead. */
  header(column: string): Locator {
    return this.root.getByTestId('grid.header.cell').and(this.page.locator(`[data-column="${column}"]`));
  }

  /** The 1-based ARIA column index of a column, by its header text. */
  async columnIndex(column: string): Promise<string> {
    const index = await this.header(column).getAttribute('aria-colindex');
    if (!index) throw new Error(`No column "${column}" in the grid.`);
    return index;
  }

  /** A data cell: `row` is 0-based, `column` is the header text. */
  async cell(row: number, column: string): Promise<Locator> {
    const colIndex = await this.columnIndex(column);
    return this.viewport
      .getByRole('row')
      .and(this.page.locator(`[aria-rowindex="${row + 2}"]`))
      .getByRole('gridcell')
      .and(this.page.locator(`[aria-colindex="${colIndex}"]`));
  }

  async cellText(row: number, column: string): Promise<string> {
    return ((await (await this.cell(row, column)).textContent()) ?? '').trim();
  }

  /** Clicks a cell, making it the active cell and the selection. */
  async select(row: number, column: string, modifiers?: ('Shift' | 'ControlOrMeta')[]): Promise<void> {
    const cell = await this.cell(row, column);
    await cell.click(modifiers ? { modifiers } : undefined);
    await expect(cell).toHaveAttribute('aria-selected', 'true');
  }

  /** Edits a cell from the keyboard: Enter opens the editor, the value replaces the text, Enter stages it. */
  async edit(row: number, column: string, value: string): Promise<void> {
    await this.select(row, column);
    await this.page.keyboard.press('Enter');
    await expect(this.editorInput).toBeFocused();
    await this.editorInput.fill(value);
    await this.page.keyboard.press('Enter');
    await expect(this.editor).toBeHidden();
  }

  /** Cells whose edits are staged but not committed. */
  async isDirty(row: number, column: string): Promise<boolean> {
    return (await (await this.cell(row, column)).getAttribute('data-dirty')) !== null;
  }

  /** Copies the selection (Mod+C). The table browser writes it from the renderer: read it with navigator.clipboard. */
  async copy(): Promise<void> {
    await this.viewport.focus();
    await this.page.keyboard.press('ControlOrMeta+C');
  }

  /** Opens a cell's context menu and picks an item (`grid.copy`, `grid.setNull`, `grid.copyAs.csv`…). */
  async menu(row: number, column: string, itemId: string): Promise<void> {
    await (await this.cell(row, column)).click({ button: 'right' });
    await this.page
      .getByTestId('grid.menu.item')
      .and(this.page.locator(`[data-id="${itemId}"]`))
      .click();
  }
}
