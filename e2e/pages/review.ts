import { expect, type Locator, type Page } from '@playwright/test';

// The review applet (review design §4): the pull request sidebar (repository picker, filter, list), the session panel
// (start, target bar, checklist) and the finish dialog (verdict, previews, Post, Retry the rest). Phase 2 (review Phase 2
// plan §3): the re-test and retarget banners with Update and Withdraw, a step's screenshots, the viewer and Export
// evidence….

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

  /** Post, then Retry the rest when a part was refused (the fake refuses #131's first check run on each head). */
  async postAll(): Promise<void> {
    await this.postAndWait();
    const retry = this.page.getByTestId('review.finish.retry');
    if (await retry.isVisible()) {
      await retry.click();
      await expect(retry).toHaveCount(0);
    }
  }

  async closeFinish(): Promise<void> {
    await this.page.getByTestId('review.finish.close').click();
    await expect(this.dialog).toBeHidden();
  }

  /** The sidebar's refresh: the list and the open pull request read again. */
  async refresh(): Promise<void> {
    await this.page.getByTestId('review.pulls.refresh').click();
  }

  step(stepId: string): Locator {
    return this.page.getByTestId(`review.step.${stepId}`);
  }

  /** Update, in the re-test or the retarget banner: the session moves to the new head and base. */
  async update(): Promise<void> {
    await this.page.getByTestId('review.banner.update').click();
    await expect(this.page.getByTestId('review.banner.headMoved')).toBeHidden();
    await expect(this.page.getByTestId('review.banner.baseChanged')).toBeHidden();
  }

  /** Withdraw the check…, its preview, Withdraw, then Done. */
  async withdraw(): Promise<void> {
    await this.page.getByTestId('review.banner.withdraw').click();
    await expect(this.page.getByTestId('review.withdraw.preview')).toBeVisible();
    await this.page.getByTestId('review.withdraw.post').click();
    await expect(this.page.getByTestId('review.withdraw.result')).toBeVisible();
    await this.page.getByTestId('review.withdraw.close').click();
    await expect(this.page.getByTestId('review.withdraw.dialog')).toBeHidden();
  }

  /** A step's screenshot thumbnails. */
  screenshots(stepId: string): Locator {
    return this.page.locator(
      `[data-testid^="review.step.${stepId}.evidence."]:not([data-testid$=".add"]):not([data-testid$=".file"])`,
    );
  }

  /**
   * Sends a file as a paste on the step's row (its Pass radio holds the focus), or as a drop on the row, as the
   * clipboard or a file manager would. `bytes` is the file; `type` the type the browser would claim for it.
   */
  async sendScreenshot(
    stepId: string,
    how: 'paste' | 'drop',
    file: { name: string; type: string; bytes: Buffer },
  ): Promise<void> {
    await this.page.getByTestId(`review.step.${stepId}.pass`).focus();
    await this.page.evaluate(
      ({ how, testId, name, type, base64 }) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], name, { type }));
        const target =
          how === 'paste' ? document.activeElement! : document.querySelector(`[data-testid="${testId}"]`)!;
        if (how === 'paste')
          target.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
          );
        else
          for (const kind of ['dragenter', 'dragover', 'drop'])
            target.dispatchEvent(
              new DragEvent(kind, { dataTransfer: transfer, bubbles: true, cancelable: true }),
            );
      },
      {
        how,
        testId: `review.step.${stepId}`,
        name: file.name,
        type: file.type,
        base64: file.bytes.toString('base64'),
      },
    );
  }

  /** Export evidence… from the session's menu; main's folder dialog must already be answered (stubFileDialogs). */
  async exportEvidence(): Promise<void> {
    await this.page.getByTestId('review.session.menu').click();
    await this.page.getByTestId('review.evidence.export').click();
  }
}
