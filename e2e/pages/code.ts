import { expect, type Locator, type Page } from '@playwright/test';

// The code applet (run-code design §6, query-lens design §8): the scratchpads sidebar, the toolbar's target chip, Run,
// Cancel and the level control, the PHP editor, and the run's output.

export class CodeApplet {
  readonly sidebar: Locator;
  readonly toolbar: Locator;
  readonly run: Locator;
  readonly cancel: Locator;
  readonly targetChip: Locator;
  readonly outcome: Locator;
  readonly result: Locator;

  constructor(readonly page: Page) {
    this.sidebar = page.getByTestId('code.sidebar');
    this.toolbar = page.getByTestId('code.toolbar');
    this.run = page.getByTestId('code.toolbar.run');
    this.cancel = page.getByTestId('code.toolbar.cancel');
    this.targetChip = page.getByTestId('code.target.trigger');
    this.outcome = page.getByTestId('code.status.outcome');
    this.result = page.getByTestId('code.value.root.summary');
  }

  /** Shows the code applet from the sidebar. */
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

  /** The level control's item for a level: `data-state` is `on` for the level the next run uses. */
  level(level: 'readOnly' | 'dryRun' | 'write'): Locator {
    return this.page.getByTestId(`code.level.${level}`);
  }

  async setLevel(level: 'readOnly' | 'dryRun' | 'write'): Promise<void> {
    await this.level(level).click();
    await expect(this.level(level)).toHaveAttribute('data-state', 'on');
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

  outputTab(tab: 'result' | 'dumps' | 'output' | 'queries' | 'writes'): Locator {
    return this.page.getByTestId(`code.output.tab.${tab}`);
  }

  sharedItem(fileName: string): Locator {
    return this.page.getByTestId(`code.sidebar.shared.${fileName}`);
  }

  /** Explain or Open in the database applet, from the ⋯ menu of a query row or an N+1 group (`group.0`). */
  async queryAction(row: string, action: 'explain' | 'open'): Promise<void> {
    await this.page.getByTestId(`code.queries.${row}.menu`).click();
    await this.page.getByTestId(`code.queries.${row}.${action}`).click();
  }

  /** Opens the History panel beside the output. */
  async openHistory(): Promise<void> {
    await this.page.getByTestId('code.output.history').click();
    await expect(this.page.getByTestId('code.history.panel')).toBeVisible();
  }

  /** The History panel's rows, newest first. */
  historyRuns(): Locator {
    return this.page.locator('[data-testid="code.history.panel"] li[data-testid^="code.history.run."]');
  }

  /** A History panel action on a run: compare, restore, copyMarkdown, saveMarkdown or delete. */
  async historyAction(runId: string, action: string): Promise<void> {
    await this.page.getByTestId(`code.history.run.${runId}.menu`).click();
    await this.page.getByTestId(`code.history.run.${runId}.${action}`).click();
  }
}
