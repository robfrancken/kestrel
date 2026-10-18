import { expect, type Locator, type Page } from '@playwright/test';

// Dialogs: the shell's confirmation and prompt dialog, the safety gate's review-SQL confirmation (WP 2.6), and the
// core's prompts for host keys, secrets and keyboard-interactive logins (WP 1.11).

export class ConfirmDialog {
  readonly root: Locator;
  readonly input: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('shell.dialog');
    this.input = page.getByTestId('shell.dialog.input');
  }

  async confirm(options: { typedName?: string; input?: string } = {}): Promise<void> {
    await expect(this.root).toBeVisible();
    if (options.typedName !== undefined)
      await this.page.getByTestId('shell.dialog.typedName').fill(options.typedName);
    if (options.input !== undefined) await this.input.fill(options.input);
    await this.page.getByTestId('shell.dialog.confirm').click();
    await expect(this.root).toBeHidden();
  }

  async cancel(): Promise<void> {
    await this.page.getByTestId('shell.dialog.cancel').click();
    await expect(this.root).toBeHidden();
  }
}

/** The safety gate's confirmation: the statements about to run, for review, then confirm or cancel. */
export class ReviewSqlDialog {
  readonly root: Locator;
  readonly statements: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('safety.confirm.dialog');
    this.statements = page.getByTestId('safety.confirm.statement');
  }

  async statementTexts(): Promise<string[]> {
    await expect(this.root).toBeVisible();
    return (await this.statements.allInnerTexts()).map((text) => text.trim());
  }

  /** The confirm button: disabled until the typed name matches, on production. */
  confirmButton(): Locator {
    return this.page.getByTestId('safety.confirm.confirm');
  }

  typedName(): Locator {
    return this.page.getByTestId('safety.confirm.typedName');
  }

  /** Each statement's classification label, in order. */
  kinds(): Locator {
    return this.root.getByTestId('safety.confirm.kind');
  }

  async confirm(typedName?: string): Promise<void> {
    await expect(this.root).toBeVisible();
    if (typedName !== undefined) await this.page.getByTestId('safety.confirm.typedName').fill(typedName);
    await this.page.getByTestId('safety.confirm.confirm').click();
    await expect(this.root).toBeHidden();
  }

  async cancel(): Promise<void> {
    await this.page.getByTestId('safety.confirm.cancel').click();
    await expect(this.root).toBeHidden();
  }
}

/** The table browser's "Review and commit" dialog (WP 2.2): the exact statements of the staged edits, then commit. */
export class EditsReview {
  readonly root: Locator;
  readonly sql: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('edits.review');
    this.sql = page.getByTestId('edits.review.sql');
  }

  /** One entry per line of the read-only editor (one statement per line). */
  async statementTexts(): Promise<string[]> {
    await expect(this.sql.locator('.cm-line').first()).toBeVisible();
    return (await this.sql.locator('.cm-line').allInnerTexts()).map((text) => text.trim()).filter(Boolean);
  }

  async commit(): Promise<void> {
    await expect(this.root).toBeVisible();
    await this.page.getByTestId('edits.review.commit').click();
    await expect(this.root).toBeHidden();
  }

  /** Commits from the keyboard: focus the button, press Enter. */
  async commitWithKeyboard(): Promise<void> {
    await expect(this.root).toBeVisible();
    await this.page.getByTestId('edits.review.commit').focus();
    await this.page.keyboard.press('Enter');
    await expect(this.root).toBeHidden();
  }

  async discard(): Promise<void> {
    await this.page.getByTestId('edits.review.discard').click();
    await expect(this.root).toBeHidden();
  }
}

export class Prompts {
  readonly hostKey: Locator;
  readonly secret: Locator;
  readonly keyboardInteractive: Locator;

  constructor(readonly page: Page) {
    this.hostKey = page.getByTestId('connections.prompt.hostKey');
    this.secret = page.getByTestId('connections.prompt.secret');
    this.keyboardInteractive = page.getByTestId('connections.prompt.keyboardInteractive');
  }

  /**
   * Answers the host-key prompt on screen and waits for that prompt's dialog to go. Each prompt gets a dialog of its
   * own (PromptHost keys them by prompt id), and a two-hop connection asks the next hop's key as soon as the first is
   * answered, so waiting for "no host-key dialog" could see the next hop's dialog and wait forever.
   */
  async answerHostKey(decision: 'acceptOnce' | 'acceptAndSave' | 'cancel'): Promise<string> {
    await expect(this.hostKey).toBeVisible();
    const dialog = await this.hostKey.elementHandle();
    const shown = await this.hostKey.innerText();
    await this.page.getByTestId(`connections.prompt.hostKey.${decision}`).click();
    await dialog.waitForElementState('hidden');
    await dialog.dispose();
    return shown;
  }

  async answerSecret(value: string, options: { remember?: boolean } = {}): Promise<void> {
    await expect(this.secret).toBeVisible();
    await this.page.getByTestId('connections.prompt.secret.input').fill(value);
    if (options.remember) await this.page.getByTestId('connections.prompt.secret.remember').click();
    await this.page.getByTestId('connections.prompt.secret.submit').click();
    await expect(this.secret).toBeHidden();
  }

  /**
   * Answers one keyboard-interactive round, choosing each answer from its prompt's text ("Password:",
   * "Verification code:"…). Returns without waiting for the dialog to close: a server may ask another round at once.
   */
  async answerKeyboardInteractiveBy(answer: (prompt: string) => string): Promise<void> {
    await expect(this.keyboardInteractive).toBeVisible();
    const answers = this.keyboardInteractive.locator(
      '[data-testid^="connections.prompt.keyboardInteractive.answer."]',
    );
    for (let index = 0; index < (await answers.count()); index++) {
      const input = this.page.getByTestId(`connections.prompt.keyboardInteractive.answer.${index}`);
      const label = await input.evaluate((el) => (el as HTMLInputElement).labels?.[0]?.textContent ?? '');
      await input.fill(answer(label));
    }
    await this.page.getByTestId('connections.prompt.keyboardInteractive.submit').click();
  }

  async answerKeyboardInteractive(answers: string[]): Promise<void> {
    await expect(this.keyboardInteractive).toBeVisible();
    for (const [index, answer] of answers.entries())
      await this.page.getByTestId(`connections.prompt.keyboardInteractive.answer.${index}`).fill(answer);
    await this.page.getByTestId('connections.prompt.keyboardInteractive.submit').click();
    await expect(this.keyboardInteractive).toBeHidden();
  }
}
