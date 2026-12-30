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

/** The review of staged edits (WP 2.2; UI-4b): each change in words, the exact statements behind "Show the SQL that
 *  runs", then save. */
export class EditsReview {
  readonly root: Locator;
  readonly sql: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('edits.review');
    this.sql = page.getByTestId('edits.review.sql');
  }

  /** Opens "Show the SQL that runs" when the dialog lists the changes in words (UI-4b), so the statements show. */
  async showSql(): Promise<void> {
    await expect(this.root).toBeVisible();
    const toggle = this.page.getByTestId('edits.review.sqlFold.toggle');
    // The dialog loads its words first: wait for the fold or the bare SQL, or a count would find neither.
    await expect(toggle.or(this.sql).first()).toBeVisible();
    if ((await toggle.count()) > 0 && (await toggle.getAttribute('aria-expanded')) !== 'true')
      await toggle.click();
  }

  /**
   * One entry per line of the read-only editor (one statement per line). CodeMirror draws only the lines near the view,
   * so when it has drawn fewer than the dialog's "N statements" chip counts (25 wrapped INSERTs, DATA-15), the rest are
   * read by scrolling down, each line kept once.
   */
  async statementTexts(): Promise<string[]> {
    await this.showSql();
    const lines = this.sql.locator('.cm-line');
    await expect(lines.first()).toBeVisible();
    const drawn = async (): Promise<string[]> =>
      (await lines.allInnerTexts()).map((text) => text.trim()).filter(Boolean);
    const first = await drawn();
    const chip = this.root.getByTestId('edits.review.statements');
    const total = (await chip.count()) > 0 ? Number((await chip.innerText()).replace(/\D/g, '')) : 0;
    if (first.length >= total) return first;
    const seen = [...new Set(first)];
    for (let tries = 0; seen.length < total && tries < 50; tries++) {
      await lines.last().scrollIntoViewIfNeeded();
      // Let CodeMirror finish drawing what the scroll brought into view: a line read mid-draw can come back cut short
      // ("… 'new')" without "RETURNING *"), which then counts as a statement of its own.
      await this.page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      );
      for (const line of await drawn()) if (!seen.includes(line)) seen.push(line);
    }
    return seen;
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

  /** Answers the host-key prompt on screen and waits for that prompt's dialog to go. */
  async answerHostKey(decision: 'acceptOnce' | 'acceptAndSave' | 'cancel'): Promise<string> {
    await expect(this.hostKey).toBeVisible();
    const shown = await this.hostKey.innerText();
    await this.clickAndWaitGone(
      this.hostKey,
      this.page.getByTestId(`connections.prompt.hostKey.${decision}`),
    );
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
   * "Verification code:"…), and waits for that round's dialog to go. The next round's dialog may already be showing.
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
    await this.clickAndWaitGone(
      this.keyboardInteractive,
      this.page.getByTestId('connections.prompt.keyboardInteractive.submit'),
    );
  }

  /**
   * Clicks `button` and waits for the prompt dialog on screen to go. Each prompt gets a dialog of its own (PromptHost
   * keys them by prompt id), and the core can ask the next prompt as soon as this one is answered (the next hop's host
   * key, the server's next keyboard-interactive round), so waiting for "no such dialog" could see the next one.
   */
  private async clickAndWaitGone(dialog: Locator, button: Locator): Promise<void> {
    const shown = await dialog.elementHandle();
    await button.click();
    await shown.waitForElementState('hidden');
    await shown.dispose();
  }
}
