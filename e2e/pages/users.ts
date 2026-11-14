import { expect, type Locator, type Page } from '@playwright/test';

// The Users & roles tab (WP 5.11): the account list, the detail's views, the privileges matrix, the template dialog,
// the drop dialog and the review of the staged changes.

export class Users {
  readonly tab: Locator;
  readonly list: Locator;
  readonly review: Locator;

  constructor(readonly page: Page) {
    this.tab = page.getByTestId('users.tab');
    this.list = page.getByTestId('users.list.list');
    this.review = page.getByTestId('users.review.dialog');
  }

  /** Opens the tab from the palette and waits for its accounts. */
  async open(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+K');
    await this.page.getByTestId('shell.palette.input').fill('Users & roles');
    await expect(this.page.getByTestId('shell.palette.item.users.open')).toBeVisible();
    await this.page.keyboard.press('Enter');
    await expect(this.list).toBeVisible();
  }

  /** The account's row: `name`, or `name@host` where accounts have hosts. */
  row(account: string): Locator {
    return this.page.getByTestId('users.list.row').filter({ hasText: account });
  }

  async select(account: string): Promise<void> {
    await this.row(account).first().click();
  }

  async view(name: 'attributes' | 'membership' | 'settings' | 'privileges'): Promise<void> {
    await this.page.getByTestId(`users.detail.${name}`).click();
  }

  /**
   * Stages a preset from From template… for a new account, in the scope the privileges view shows. `host` is for the
   * engines whose accounts have one.
   */
  async fromTemplate(
    template: string,
    account: { name: string; host?: string; password: string },
  ): Promise<void> {
    await this.page.getByTestId('users.header.more').click();
    await this.page.getByTestId('users.toolbar.template').click();
    const dialog = this.page.getByTestId('users.template.dialog');
    await expect(dialog).toBeVisible();
    await this.page.getByTestId('users.template.list').selectOption(template);
    await this.page.getByTestId('users.template.name').fill(account.name);
    if (account.host !== undefined) await this.page.getByTestId('users.template.host').fill(account.host);
    await this.page.getByTestId('users.template.password').fill(account.password);
    await this.page.getByTestId('users.template.confirm').fill(account.password);
    await this.page.getByTestId('users.template.stage').click();
    await expect(dialog).toBeHidden();
  }

  /** A matrix cell: the row of the target `key` names (the matrix's own row key) and one privilege. */
  cell(target: string, privilege: string): Locator {
    return this.page.locator(
      `[data-testid="users.matrix.cell"][data-object='${target}'][data-privilege="${privilege}"]`,
    );
  }

  /** Toggles a matrix cell from the keyboard: a grant or a revoke staged, or unstaged. */
  async toggle(target: string, privilege: string): Promise<void> {
    await this.cell(target, privilege).click();
    await this.page.keyboard.press('Space');
  }

  /**
   * Stages the selected account's drop. `dropOwned` ticks "drop what it owns" where the driver offers it (Postgres),
   * which also revokes the role's privileges, so the drop doesn't fail on what it still holds.
   */
  async drop(options: { dropOwned?: boolean } = {}): Promise<void> {
    await this.page.getByTestId('users.attributes.drop').click();
    await expect(this.page.getByTestId('users.drop.dialog')).toBeVisible();
    const dropOwned = this.page.getByTestId('users.drop.dropOwned');
    if (options.dropOwned === true && (await dropOwned.count()) > 0) await dropOwned.click();
    await this.page.getByTestId('users.drop.confirm').click();
  }

  /** Opens the review and waits for its statements. */
  async openReview(): Promise<Locator> {
    await this.page.getByTestId('users.toolbar.review').click();
    const statements = this.page.getByTestId('users.review.statements');
    await expect(statements).not.toBeEmpty();
    return statements;
  }

  /** Applies the reviewed changes; the caller answers any confirmation, then waits for the tray to empty. */
  async apply(): Promise<void> {
    await this.page.getByTestId('users.review.apply').click();
  }

  tray(): Locator {
    return this.page.getByTestId('users.changes.tray');
  }
}
