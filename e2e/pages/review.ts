import { expect, type Locator, type Page } from '@playwright/test';

// The review applet (review design §4; UI design pass, boards AirList, AirSession, AirFinish): the page of pull
// requests (Another repository, the ··· menu's Refresh and filter, the grouped list), a pull request's page (← Pull
// requests, start, target bar, checklist, the ··· menu) and the finish dialog (verdict, the folded previews, Post,
// Retry the rest). Phase 2 (review Phase 2 plan §3): the re-test and retarget notices with Update, Withdraw from the
// page's menu, a step's screenshots, the viewer and Export evidence…. Phase 3 (review Phase 3 plan §3.1–§3.2): the
// review window's strip and captures, modes, exploratory sessions with their notes and wrap-up, and the design
// overlay's controls.

export type StepResult = 'pass' | 'fail' | 'blocked' | 'na';
export type Verdict = 'approve' | 'requestChanges' | 'comment';

export class ReviewApplet {
  readonly view: Locator;
  readonly repoPicker: Locator;
  /** The page of pull requests' status line: how many are open in which repository. */
  readonly status: Locator;
  readonly back: Locator;
  readonly header: Locator;
  readonly progress: Locator;
  readonly finishButton: Locator;
  readonly dialog: Locator;
  readonly post: Locator;
  readonly result: Locator;

  constructor(readonly page: Page) {
    this.view = page.getByTestId('review.view');
    this.repoPicker = page.getByTestId('review.repo.picker');
    this.status = page.getByTestId('review.pulls.status');
    this.back = page.getByTestId('review.session.back');
    this.header = page.getByTestId('review.session.header');
    this.progress = page.getByTestId('review.checklist.progress');
    this.finishButton = page.getByTestId('review.finish');
    this.dialog = page.getByTestId('review.finish.dialog');
    this.post = page.getByTestId('review.finish.post');
    this.result = page.getByTestId('review.finish.result');
  }

  /** Shows the review applet from the sidebar. */
  async show(): Promise<void> {
    await this.page.getByTestId('shell.switcher.review').click();
    await expect(this.view).toBeVisible();
  }

  /** Back to the page of pull requests from a pull request's page, when one is open. */
  async backToList(): Promise<void> {
    if (await this.back.isVisible()) await this.back.click();
    await expect(this.back).toHaveCount(0);
  }

  /** Choose repository…: types owner/name or a link. */
  async chooseRepository(text: string): Promise<void> {
    await this.backToList();
    await this.repoPicker.click();
    await this.page.getByTestId('review.repo.choose').click();
    await this.page.getByTestId('review.choose.input').fill(text);
    await this.page.getByTestId('review.choose.submit').click();
    await expect(this.page.getByTestId('review.choose')).toBeHidden();
  }

  /** A filter, from the page of pull requests' ··· menu. */
  async filter(filter: 'all' | 'reviewRequested' | 'mine'): Promise<void> {
    await this.backToList();
    await this.page.getByTestId('review.pulls.header.more').click();
    await this.page.getByTestId(`review.pulls.filter.${filter}`).click();
  }

  item(number: number): Locator {
    return this.page.getByTestId(`review.pulls.item.${number}`);
  }

  /**
   * Opens a pull request's page from the list (going back to the list first from another one's page). The header
   * numbers it as its host does: #128 on GitHub, !12 for a GitLab merge request.
   */
  async open(number: number): Promise<void> {
    await this.backToList();
    await this.item(number).click();
    await expect(this.header).toContainText(new RegExp(`[#!]${number}\\b`));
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

  /** Pass and Fail are on the step's row; Blocked and N/A in its ··· menu. */
  async mark(stepId: string, result: StepResult): Promise<void> {
    await this.step(stepId).hover();
    if (result === 'blocked' || result === 'na')
      await this.page.getByTestId(`review.step.${stepId}.more`).click();
    await this.page.getByTestId(`review.step.${stepId}.${result}`).click();
    await expect(this.step(stepId)).toHaveAttribute('data-result', result);
  }

  /** Gives every step the same result: Pass or Fail, each a button on every row. */
  async markAll(result: 'pass' | 'fail'): Promise<void> {
    const buttons = this.page.locator(`[data-testid^="review.step."][data-testid$=".${result}"]`);
    const count = await buttons.count();
    for (let i = 0; i < count; i++) await buttons.nth(i).click();
    await expect(this.progress).toHaveText(`${count} of ${count} done`);
  }

  /** Opens the finish dialog and waits for its preview, unfolded under "See exactly what's posted". */
  async finish(): Promise<void> {
    await this.finishButton.click();
    await expect(this.dialog).toBeVisible();
    await this.page.getByTestId('review.finish.preview.toggle').click();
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

  /** Refresh pull requests, from the palette: the list and the open pull request read again. */
  async refresh(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+K');
    await this.page.getByTestId('shell.palette.input').fill('Refresh pull requests');
    await expect(this.page.getByTestId('shell.palette.item.review.refresh')).toBeVisible();
    await this.page.keyboard.press('Enter');
    await expect(this.page.getByTestId('shell.palette')).toBeHidden();
  }

  step(stepId: string): Locator {
    return this.page.getByTestId(`review.step.${stepId}`);
  }

  /** Update, in the re-test or the retarget notice: the session moves to the new head and base. */
  async update(): Promise<void> {
    await this.page.getByTestId('review.banner.update').click();
    await expect(this.page.getByTestId('review.banner.headMoved')).toBeHidden();
    await expect(this.page.getByTestId('review.banner.baseChanged')).toBeHidden();
  }

  /** Withdraw the check… from the page's ··· menu, its preview, Withdraw, then Done. */
  async withdraw(): Promise<void> {
    await this.page.getByTestId('review.session.header.more').click();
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
   * Sends a file as a paste on the step's row (its Pass button holds the focus), or as a drop on the row, as the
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

  /** Export evidence… from the page's ··· menu; main's folder dialog must already be answered (stubFileDialogs). */
  async exportEvidence(): Promise<void> {
    await this.page.getByTestId('review.session.header.more').click();
    await this.page.getByTestId('review.evidence.export').click();
  }

  // --- Phase 3 ---------------------------------------------------------------------------------------------------

  get strip(): Locator {
    return this.page.getByTestId('review.window.strip');
  }

  /**
   * Open in review window, from the target bar; the strip shows once the window is open. Opening starts the core's
   * proxy, then main's window and its debugger, so it gets the time main's overlay window gets. A refusal shows as an
   * error toast, whose words the failure gives, rather than a wait for a strip that won't come.
   */
  async openWindow(): Promise<void> {
    await this.page.getByTestId('review.target.openWindow').click();
    const refused = this.page.locator('[data-sonner-toast][data-type="error"]');
    await expect(this.strip.or(refused).first()).toBeVisible({ timeout: 20_000 });
    if (!(await this.strip.isVisible()))
      throw new Error(`The review window didn't open: ${await refused.first().innerText()}`);
  }

  /**
   * Waits for the session's branch site to serve (Open site). A run that fails ends the wait with the step and the
   * reason the target bar shows.
   */
  async waitForSite(timeout = 180_000): Promise<void> {
    const open = this.page.getByTestId('review.target.openSite');
    const failed = this.page.getByTestId('review.target.failed');
    await expect(open.or(failed).first()).toBeVisible({ timeout });
    if (await failed.isVisible())
      throw new Error(`The branch site's run failed: ${await failed.innerText()}`);
  }

  /** The strip's Blocked (n) list, opened. */
  async showBlocked(): Promise<Locator> {
    const list = this.page.getByTestId('review.window.blockedList');
    if (!(await list.isVisible())) await this.page.getByTestId('review.window.blocked').click();
    await expect(list).toBeVisible();
    return list;
  }

  /** Capture, for the step whose row last had the focus: its Pass button gets it first. */
  async capture(stepId: string): Promise<void> {
    await this.page.getByTestId(`review.step.${stepId}.pass`).focus();
    await this.page.getByTestId('review.window.capture').click();
    await expect(this.captures(stepId)).not.toHaveCount(0);
  }

  /** A step's capture badges. */
  captures(stepId: string): Locator {
    return this.page.getByTestId(`review.step.${stepId}.capture`).getByRole('button');
  }

  /** Opens a step's newest capture in the viewer, on `tab`. */
  async openCapture(stepId: string, tab: 'console' | 'network' = 'console'): Promise<Locator> {
    await this.captures(stepId).last().click();
    const viewer = this.page.getByTestId('review.capture.viewer');
    await expect(viewer).toBeVisible();
    await this.page.getByTestId(`review.capture.tab.${tab}`).click();
    return viewer;
  }

  /** The start card's (or the session's, under its "More" fold) mode. */
  async mode(mode: 'qa' | 'design' | 'product'): Promise<void> {
    const button = this.page.getByTestId(`review.session.mode.${mode}`);
    const more = this.page.getByTestId('review.session.more.toggle');
    if (!(await button.isVisible()) && (await more.isVisible())) await more.click();
    await button.click();
    const confirm = this.page.getByTestId('shell.dialog.confirm');
    if (await confirm.isVisible()) await confirm.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }

  /** Exploratory session… from the start card's checklist picker, then Start testing. */
  async startExploring(charter: string, minutes = 30): Promise<void> {
    await this.page.getByTestId('review.checklist.picker').click();
    await this.page.getByTestId('review.checklist.explore').click();
    await this.page.getByTestId('review.explore.charter').fill(charter);
    await this.page.getByTestId('review.explore.minutes').selectOption(String(minutes));
    await this.page.getByTestId('review.explore.use').click();
    await this.page.getByTestId('review.session.start').click();
    await expect(this.page.getByTestId('review.explore')).toBeVisible();
  }

  /** A note of `kind` (1–4 on its row after it is added). */
  async addNote(text: string, kind: 'bug' | 'question' | 'idea' | 'note' = 'note'): Promise<void> {
    await this.page.getByTestId('review.explore.note.text').fill(text);
    await this.page.getByTestId('review.explore.note.save').click();
    const row = this.page.locator('[data-testid^="review.explore.note."][data-kind]').last();
    await expect(row).toContainText(text);
    if (kind !== 'note') {
      await row.focus();
      await this.page.keyboard.press(String(['bug', 'question', 'idea', 'note'].indexOf(kind) + 1));
      await expect(row).toHaveAttribute('data-kind', kind);
    }
  }

  /** Wrap up…: the summary, its preview (returned), and Post comment. */
  async wrapUp(summary: string): Promise<string> {
    await this.page.getByTestId('review.explore.wrapUp').click();
    await this.page.getByTestId('review.explore.summary').fill(summary);
    const preview = this.page.getByTestId('review.explore.preview');
    await expect(preview).toContainText(summary);
    const shown = (await preview.textContent()) ?? '';
    await this.page.getByTestId('review.explore.post').click();
    await expect(this.page.getByTestId('review.explore.posted')).toBeVisible();
    return shown;
  }

  /** Overlay a mock-up… with `file` (design mode, the window open). */
  async overlay(file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
    await this.page.getByTestId('review.overlay.file').setInputFiles(file);
    await expect(this.page.getByTestId('review.overlay.opacity')).toBeVisible();
  }

  async removeOverlay(): Promise<void> {
    await this.page.getByTestId('review.overlay.remove').click();
    await expect(this.page.getByTestId('review.overlay.opacity')).toHaveCount(0);
  }
}
