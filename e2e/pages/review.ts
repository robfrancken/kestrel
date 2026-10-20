import { expect, type Locator, type Page } from '@playwright/test';

// The review applet (review design §4): the pull request sidebar (repository picker, filter, list), the session panel
// (start, target bar, checklist) and the finish dialog (verdict, previews, Post, Retry the rest).

export type StepResult = 'pass' | 'fail' | 'blocked' | 'na';
export type Verdict = 'approve' | 'requestChanges' | 'comment';

export class ReviewApplet {
  readonly view: Locator;
  readonly repoPicker: Locator;
  readonly header: Locator;
  readonly progress: Locator;
  readonly finishButton: Locator;
  readonly dialog: Locator;
  readonly post: Locator;
  readonly result: Locator;

  constructor(readonly page: Page) {
    this.view = page.getByTestId('review.view');
    this.repoPicker = page.getByTestId('review.repo.picker');
    this.header = page.getByTestId('review.session.header');
    this.progress = page.getByTestId('review.checklist.progress');
    this.finishButton = page.getByTestId('review.finish');
    this.dialog = page.getByTestId('review.finish.dialog');
    this.post = page.getByTestId('review.finish.post');
    this.result = page.getByTestId('review.finish.result');
  }

  /** Shows the review applet from the rail. */
  async show(): Promise<void> {
    await this.page.getByTestId('shell.switcher.review').click();
    await expect(this.view).toBeVisible();
  }

  /** Choose repository…: types owner/name or a link. */
  async chooseRepository(text: string): Promise<void> {
    await this.repoPicker.click();
    await this.page.getByTestId('review.repo.choose').click();
    await this.page.getByTestId('review.choose.input').fill(text);
    await this.page.getByTestId('review.choose.submit').click();
    await expect(this.page.getByTestId('review.choose')).toBeHidden();
  }

  async filter(filter: 'all' | 'reviewRequested' | 'mine'): Promise<void> {
    await this.page.getByTestId(`review.pulls.filter.${filter}`).click();
  }

  item(number: number): Locator {
    return this.page.getByTestId(`review.pulls.item.${number}`);
  }

  /** Opens a pull request's panel from the list. */
  async open(number: number): Promise<void> {
    await this.item(number).click();
    await expect(this.header).toContainText(`#${number}`);
  }

  /** Starts a session at the pull request's head, or carries on with the current one. */
  async start(): Promise<void> {
    const start = this.page.getByTestId('review.session.start');
    if (await start.isVisible()) await start.click();
    await expect(this.page.getByTestId('review.checklist')).toBeVisible();
  }

  /** Test at a URL…, saved with Enter. */
  async testAtUrl(url: string): Promise<void> {
    const change = this.page.getByTestId('review.target.change');
    await ((await change.isVisible()) ? change : this.page.getByTestId('review.target.url')).click();
    await this.page.getByTestId('review.target.urlInput').fill(url);
    await this.page.keyboard.press('Enter');
    await expect(this.page.getByTestId('review.target.value')).toHaveText(url);
  }

  async mark(stepId: string, result: StepResult): Promise<void> {
    await this.page.getByTestId(`review.step.${stepId}.${result}`).click();
    await expect(this.page.getByTestId(`review.step.${stepId}`)).toHaveAttribute('data-result', result);
  }

  /** Gives every step the same result. */
  async markAll(result: StepResult): Promise<void> {
    const radios = this.page.locator(`[data-testid^="review.step."][data-testid$=".${result}"]`);
    const count = await radios.count();
    for (let i = 0; i < count; i++) await radios.nth(i).click();
    await expect(this.progress).toHaveText(`${count}/${count}`);
  }

  /** Opens the finish dialog and waits for its preview. */
  async finish(): Promise<void> {
    await this.finishButton.click();
    await expect(this.dialog).toBeVisible();
    await expect(this.page.getByTestId('review.finish.text.review')).toBeVisible();
  }

  verdict(verdict: Verdict): Locator {
    return this.page.getByTestId(`review.finish.verdict.${verdict}`);
  }

  warning(code: string): Locator {
    return this.page.getByTestId(`review.finish.warning.${code}`);
  }

  async choose(verdict: Verdict): Promise<void> {
    await this.verdict(verdict).click();
    await expect(this.verdict(verdict)).toHaveAttribute('aria-checked', 'true');
  }

  /** Post, then waits for what was posted. */
  async postAndWait(): Promise<void> {
    await expect(this.post).toBeEnabled();
    await this.post.click();
    await expect(this.result).toBeVisible();
  }

  async closeFinish(): Promise<void> {
    await this.page.getByTestId('review.finish.close').click();
    await expect(this.dialog).toBeHidden();
  }
}
