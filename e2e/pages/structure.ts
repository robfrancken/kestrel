import { expect, type Locator, type Page } from '@playwright/test';

// The structure editor (WP 2.4): a table's sections, staged changes, the review of the exact DDL, and the object
// dialogs (create, rename, truncate, drop) that share its review. Rows are found by their row id: an existing
// object's name, or `newN` for one added in this session.

export class Structure {
  readonly tab: Locator;
  readonly review: Locator;
  readonly statements: Locator;

  constructor(readonly page: Page) {
    this.tab = page.getByTestId('structure.tab').filter({ visible: true });
    this.review = page.getByTestId('structure.review');
    this.statements = page.getByTestId('structure.review.statements');
  }

  /** Waits for the structure of `table` to load, then opens its editor ("Change the structure…", UI-15) if it has one. */
  async expectLoaded(table: string): Promise<void> {
    // A hidden marker inside the structure tab on screen.
    await expect(this.tab.getByTestId('structure.loaded')).toHaveAttribute('data-ref', table);
    const edit = this.tab.getByTestId('structure.edit');
    if (await edit.isVisible()) await edit.click();
  }

  /** Shows a section: `columns`, `indexes`, `foreignKeys`, `constraints`, `triggers`, `info`, `ddl`… */
  async section(id: string): Promise<Locator> {
    const tab = this.page.getByTestId(`structure.section.${id}`).filter({ visible: true });
    if ((await tab.count()) > 0) await tab.first().click();
    return this.tab;
  }

  /** A part of a row: `column`, `index`, `foreignKey`, `check`, `unique`; field `name`, `type.base`, `nullable`… */
  field(kind: string, rowId: string, field?: string): Locator {
    return this.page
      .getByTestId(`structure.${kind}.${rowId}${field ? `.${field}` : ''}`)
      .filter({ visible: true });
  }

  /** Every row id of a kind that the editor added in this session (`new1`…). */
  private async newIds(kind: string): Promise<string[]> {
    const testIds = await this.page
      .locator(`[data-testid^="structure.${kind}.new"]`)
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
    return [...new Set(testIds.map((id) => id.slice(`structure.${kind}.`.length).split('.')[0] ?? ''))];
  }

  /** Clicks an "add" button and returns the id of the row it added. */
  async add(kind: string, button: string): Promise<string> {
    const before = new Set(await this.newIds(kind));
    await this.page.getByTestId(button).filter({ visible: true }).click();
    let id = '';
    await expect
      .poll(async () => {
        id = (await this.newIds(kind)).find((candidate) => !before.has(candidate)) ?? '';
        return id;
      })
      .not.toBe('');
    return id;
  }

  /** Adds a column with a name and a base type; returns its row id. */
  async addColumn(name: string, type: string): Promise<string> {
    const id = await this.add('column', 'structure.columns.add');
    await this.field('column', id, 'name').fill(name);
    await this.field('column', id, 'type.base').selectOption(type);
    return id;
  }

  /** The staged changes, one entry each. */
  pending(): Locator {
    return this.page.getByTestId('structure.pending.item').filter({ visible: true });
  }

  /** Opens the review of the staged changes and returns the exact statements. */
  async openReview(): Promise<string> {
    await this.page.getByTestId('structure.toolbar.review').filter({ visible: true }).click();
    return this.reviewText();
  }

  /** The statements of the review on screen. */
  async reviewText(): Promise<string> {
    await expect(this.review).toBeVisible();
    await expect(this.statements).not.toBeEmpty();
    return (await this.statements.innerText()).replace(/\u00a0/g, ' ');
  }

  warnings(): Locator {
    return this.page.getByTestId('structure.review.warnings');
  }

  applyButton(): Locator {
    return this.page.getByTestId('structure.review.apply');
  }

  async cancel(): Promise<void> {
    await this.page.getByTestId('structure.review.cancel').click();
    await expect(this.review).toBeHidden();
  }

  /** Applies the reviewed statements; `typedName` when the review asks for the connection's name. */
  async apply(typedName?: string): Promise<void> {
    if (typedName !== undefined) await this.page.getByTestId('structure.review.typedName').fill(typedName);
    await this.page.getByTestId('structure.review.apply').click();
    await expect(this.review).toBeHidden();
  }

  /** The create-table editor's name field (`structure.create`). */
  async createTableNamed(name: string): Promise<void> {
    await expect(this.page.getByTestId('structure.create')).toBeVisible();
    await this.page.getByTestId('structure.create.name').fill(name);
  }

  /** The name field of the rename, create-schema or create-database dialog. */
  dialogName(kind: 'rename' | 'createSchema' | 'createDatabase'): Locator {
    return this.page.getByTestId(`structure.${kind}.name`);
  }
}
