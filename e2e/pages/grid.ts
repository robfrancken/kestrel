import { expect, type Locator, type Page } from '@playwright/test';

// The data grid (WP 1.9, `@suite/grid`): cell access, selection, editing and copy. Rows and cells are found by
// their ARIA roles and the ARIA row and column indexes the grid sets (the header is row 1, data row 0 is row 2);
// the grid gives individual cells no test ids of their own.

export class Grid {
  readonly root: Locator;
  readonly viewport: Locator;
  readonly editor: Locator;
  readonly editorInput: Locator;
  /** The foreign-key picker an edit of a foreign-key column opens instead of the plain editor (DATA-12). */
  readonly picker: Locator;
  readonly pickerInput: Locator;

  constructor(
    readonly page: Page,
    root?: Locator,
  ) {
    this.root = root ?? page.getByTestId('grid.root').first();
    this.viewport = this.root.getByTestId('grid.viewport');
    this.editor = page.getByTestId('grid.editor');
    this.editorInput = page.getByTestId('grid.editor.input');
    this.picker = page.getByTestId('foreignKeys.picker');
    this.pickerInput = page.getByTestId('foreignKeys.picker.input');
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

  /**
   * Picks a referenced row for a foreign-key cell from the keyboard: Enter opens the picker, `search` replaces its
   * text, and Enter picks the first row once it shows `expected`.
   */
  async pickForeignKey(
    row: number,
    column: string,
    search: string,
    expected: string | RegExp,
  ): Promise<void> {
    await this.select(row, column);
    await this.page.keyboard.press('Enter');
    await expect(this.pickerInput).toBeFocused();
    await this.pickerInput.fill(search);
    await expect(this.page.getByTestId('foreignKeys.picker.option.0')).toContainText(expected);
    await this.page.keyboard.press('Enter');
    await expect(this.picker).toBeHidden();
  }

  /** Opens a cell's Referenced by submenu and picks a referencing key by its label (`suite_orders · customer_id`). */
  async referencedBy(row: number, column: string, label: string | RegExp): Promise<void> {
    await (await this.cell(row, column)).click({ button: 'right' });
    await this.page.getByTestId('grid.menu.submenu').filter({ hasText: 'Referenced by' }).click();
    await this.page.getByTestId('grid.menu.item').filter({ hasText: label }).click();
  }

  /** Selects rows `from` to `to` (0-based, inclusive) through `column`: a click, then a Shift+click. */
  async selectRows(from: number, to: number, column: string): Promise<void> {
    await this.select(from, column);
    await this.select(to, column, ['Shift']);
  }

  /** Opens the context menu at the active cell (Shift+F10, so the selection stays) and picks an item. */
  async menuAtActive(itemId: string): Promise<void> {
    await this.viewport.focus();
    await this.page.keyboard.press('Shift+F10');
    await this.page
      .getByTestId('grid.menu.item')
      .and(this.page.locator(`[data-id="${itemId}"]`))
      .click();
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

  /** Sorts by a column (a header click); `add` adds it to the current sort (Shift+click). */
  async sortBy(column: string, add = false): Promise<void> {
    // Near the left edge: the header's buttons sit on the right.
    await this.header(column).click({ position: { x: 8, y: 8 }, ...(add ? { modifiers: ['Shift'] } : {}) });
  }

  /** The header's quick-filter button. */
  async headerFilter(column: string): Promise<void> {
    await this.header(column).hover();
    await this.header(column).getByTestId('grid.header.filter').click();
  }

  /** Hides a column from its header menu. */
  async hideFromHeader(column: string): Promise<void> {
    await this.header(column).hover();
    await this.header(column).getByTestId('grid.header.menu').click();
    await this.page.getByTestId('grid.columnMenu.hide').click();
  }

  /** Drags a column's resize handle by `dx` pixels; returns the new width. */
  async resize(column: string, dx: number): Promise<number> {
    const handle = this.header(column).getByTestId('grid.header.resize');
    const box = await handle.boundingBox();
    if (!box) throw new Error(`No resize handle for ${column}.`);
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await this.page.mouse.down();
    await this.page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 5 });
    await this.page.mouse.up();
    return this.width(column);
  }

  async width(column: string): Promise<number> {
    return (await this.header(column).boundingBox())?.width ?? 0;
  }

  /** The visible column keys, in order. */
  async columns(): Promise<string[]> {
    return this.root
      .getByTestId('grid.header.cell')
      .evaluateAll((cells) => cells.map((cell) => cell.getAttribute('data-column') ?? ''));
  }

  /**
   * Drags a column's header onto the leading half of another's, so it lands before that column. The grid picks the side
   * from the pointer's half of the target; a drop on the exact centre (dragTo's default) could land either side.
   */
  async moveColumn(column: string, onto: string): Promise<void> {
    const target = this.header(onto);
    const box = await target.boundingBox();
    if (!box) throw new Error(`The ${onto} column's header is not on screen`);
    await this.header(column).dragTo(target, {
      targetPosition: { x: Math.min(8, box.width / 4), y: box.height / 2 },
    });
  }

  /** A data row (0-based), for its inserted and deleted markers. */
  row(index: number): Locator {
    return this.viewport.getByRole('row').and(this.page.locator(`[aria-rowindex="${index + 2}"]`));
  }

  /** The follow-foreign-key button of a cell. */
  async followForeignKey(row: number, column: string): Promise<void> {
    const cell = await this.cell(row, column);
    await cell.hover();
    await cell.getByTestId('grid.cell.followFk').click();
  }

  /** The number of data rows the grid has in the DOM (it renders only a window of them). */
  async renderedRows(): Promise<number> {
    return this.viewport.getByRole('row').count();
  }

  /** Scrolls the viewport to its bottom. */
  async scrollToEnd(): Promise<void> {
    await this.viewport.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  }

  /** Whether a cell shows NULL (not the text "NULL"): the grid marks NULL values with its `is-null` class. */
  async isNull(row: number, column: string): Promise<boolean> {
    return (await this.cell(row, column))
      .locator('.is-null')
      .count()
      .then((count) => count > 0);
  }

  /** Opens a cell's context menu, opens a submenu by its label ("Copy as") and picks an item in it. */
  async submenu(row: number, column: string, label: string | RegExp, itemId: string): Promise<void> {
    await (await this.cell(row, column)).click({ button: 'right' });
    await this.page.getByTestId('grid.menu.submenu').filter({ hasText: label }).click();
    await this.page
      .getByTestId('grid.menu.item')
      .and(this.page.locator(`[data-id="${itemId}"]`))
      .click();
  }

  /** Moves to the last row with the keyboard (Mod+End), from the selected cell. */
  async toLastRow(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+End');
  }

  /** The 0-based indexes of the data rows in the DOM, in order. */
  async visibleRowIndexes(): Promise<number[]> {
    const indexes = await this.viewport
      .getByRole('row')
      .evaluateAll((rows) => rows.map((row) => Number(row.getAttribute('aria-rowindex'))));
    return indexes.filter((index) => index >= 2).map((index) => index - 2);
  }

  /** A data cell's computed font size, and its row's height. */
  async metrics(row: number, column: string): Promise<{ fontSize: string; rowHeight: number }> {
    const cell = await this.cell(row, column);
    const fontSize = await cell.evaluate((el) => getComputedStyle(el).fontSize);
    return { fontSize, rowHeight: (await this.row(row).boundingBox())?.height ?? 0 };
  }
}
