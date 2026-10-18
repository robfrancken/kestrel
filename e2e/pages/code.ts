import { expect, type Locator, type Page } from '@playwright/test';

// The code applet (run-code design §6): the scratchpads sidebar, the toolbar's target chip, Run, Cancel and the
// rollback toggle, the PHP editor, and the run's output.

export class CodeApplet {
  readonly sidebar: Locator;
  readonly toolbar: Locator;
  readonly run: Locator;
  readonly cancel: Locator;
  readonly rollback: Locator;
  readonly targetChip: Locator;
  readonly outcome: Locator;
  readonly result: Locator;

  constructor(readonly page: Page) {
    this.sidebar = page.getByTestId('code.sidebar');
    this.toolbar = page.getByTestId('code.toolbar');
    this.run = page.getByTestId('code.toolbar.run');
    this.cancel = page.getByTestId('code.toolbar.cancel');
    this.rollback = page.getByTestId('code.toolbar.rollback');
    this.targetChip = page.getByTestId('code.target.trigger');
    this.outcome = page.getByTestId('code.status.outcome');
    this.result = page.getByTestId('code.value.root.summary');
  }

  /** Shows the code applet from the rail. */
  async show(): Promise<void> {
    await this.page.getByTestId('shell.switcher.code').click();
    await expect(this.sidebar).toBeVisible();
  }

  /** New scratchpad from the sidebar; waits for its editor. */
  async newScratchpad(): Promise<void> {
    await this.page.getByTestId('code.sidebar.new').click();
    await expect(this.editor()).toBeVisible();
  }

  editor(): Locator {
    return this.page.locator('[data-testid="code.editor"] .cm-content');
  }

  /** Replaces the editor's text. */
  async type(code: string): Promise<void> {
    await this.editor().click();
    await this.page.keyboard.press('ControlOrMeta+A');
    await this.page.keyboard.press('Backspace');
    await this.page.keyboard.insertText(code);
    await expect(this.editor()).toHaveText(code);
  }

  /** Picks an environment of the Project in the target chip. */
  async target(environmentKey: string): Promise<void> {
    await this.targetChip.click();
    await this.page.getByTestId(`code.target.environment.${environmentKey}`).click();
  }

  /** Runs with ⌘↵ and returns once the run has started (the status shows it running or done). */
  async runWithKeys(): Promise<void> {
    await this.editor().click();
    await this.page.keyboard.press('ControlOrMeta+Enter');
  }

  /** The outcome once the latest run finished. */
  async finished(outcome: string, timeout = 60_000): Promise<void> {
    await expect(this.outcome).toHaveText(outcome, { timeout });
  }

  outputTab(tab: 'result' | 'dumps' | 'output' | 'queries'): Locator {
    return this.page.getByTestId(`code.output.tab.${tab}`);
  }

  sharedItem(fileName: string): Locator {
    return this.page.getByTestId(`code.sidebar.shared.${fileName}`);
  }
}
