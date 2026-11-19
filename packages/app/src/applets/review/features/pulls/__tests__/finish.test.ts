import { afterEach, describe, expect, it } from 'vitest';

import { useSessionStore } from '../stores/session';
import {
  byTestId,
  click,
  mountReview,
  openPull,
  startSession,
  type,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review design §3.5 and §4.1 (WP 14.6): the finish dialog offers each verdict only when it can be chosen and says
// why not, shows the preview's warnings and exactly what will be posted, posts that preview, says "Post for <sha>
// anyway" for a moved head, and offers Retry the rest after a partial sign-off.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const disabled = (id: string): boolean => {
  const el = byTestId(id);
  return (
    el?.hasAttribute('disabled') === true ||
    el?.getAttribute('aria-disabled') === 'true' ||
    el?.getAttribute('data-disabled') !== null
  );
};

async function passEverything(): Promise<void> {
  const sessions = useSessionStore();
  for (const step of sessions.session?.steps ?? []) await sessions.setStep(step.id, 'pass');
}

async function openFinish(): Promise<void> {
  await app?.shell.commands.execute('review.finish');
  await waitFor('review.finish.dialog');
}

describe('the finish dialog', () => {
  it('approves a fully passed pull request and links to what was posted', async () => {
    app = await mountReview();
    await startSession(128);
    await passEverything();
    await openFinish();
    expect(byTestId('review.finish.verdict.approve')?.getAttribute('aria-checked')).toBe('true');
    expect(disabled('review.finish.verdict.approve')).toBe(false);
    // UI design pass (board AirFinish): how the steps went, three verdicts in plain words, a note for the author.
    expect(byTestId('review.finish.tally')?.textContent).toBe('Of 7 steps, 7 passed.');
    // Hunt 6 F9: each verdict has one name, the one what is posted uses, on its card and after posting alike.
    for (const name of ['Approve', 'Request changes', 'Comment'])
      expect(byTestId('review.finish.dialog')?.textContent).toContain(name);
    expect(byTestId('review.finish.dialog')?.textContent).toContain('A note for ana-dev');
    // What is posted folds away.
    expect(byTestId('review.finish.text.review')).toBeNull();
    await click('review.finish.preview.toggle');
    const review = await waitFor('review.finish.text.review');
    expect(review.textContent).toContain('3f2a1c0');
    expect(byTestId('review.finish.warnings')).toBeNull();
    // UI clarity audit items 50–51: Post names the host, the line above it the account and who sees it, and each
    // verdict says what it posts.
    expect(byTestId('review.finish.post')?.textContent?.trim()).toBe('Post to GitHub');
    // Hunt 6, design call 14: it posts in place, so no external-link icon (which means "opens your browser").
    expect(byTestId('review.finish.post')?.querySelector('.lucide-external-link')).toBeNull();
    expect(byTestId('review.finish.verdict.approve.hint')?.textContent).toContain('passing check');
    expect(byTestId('review.finish.verdict.requestChanges.hint')?.textContent).toContain('failing check');
    expect(byTestId('review.finish.verdict.comment.hint')?.textContent).toContain('no approval and no check');
    expect((await waitFor('review.finish.postHint')).textContent).toContain(
      'Posted on GitHub as @ana. Everyone who can see acme/shop will see it.',
    );
    await until(() => !disabled('review.finish.post'));
    await click('review.finish.post');
    expect((await waitFor('review.finish.result')).textContent).toContain('Approve');
    expect(byTestId('review.finish.link.review')).not.toBeNull();
    expect(byTestId('review.finish.link.record')).not.toBeNull();
    expect(byTestId('review.finish.link.comment')).not.toBeNull();
    await until(() => useSessionStore().session?.state === 'submitted');
  });

  it("explains why Approve isn't offered with steps left, and starts on Comment", async () => {
    app = await mountReview();
    await startSession(128);
    await openFinish();
    expect(byTestId('review.finish.tally')?.textContent).toBe('Of 7 steps, 7 weren’t tested.');
    expect(disabled('review.finish.verdict.approve')).toBe(true);
    expect(byTestId('review.finish.verdict.approve.why')?.textContent).toContain('Every step needs a result');
    expect(byTestId('review.finish.verdict.comment')?.getAttribute('aria-checked')).toBe('true');
    expect(await waitFor('review.finish.warning.stepsUnanswered')).not.toBeNull();
  });

  it('offers only Comment on your own pull request, and calls it Comment', async () => {
    app = await mountReview();
    await startSession(134);
    await passEverything();
    await openFinish();
    expect(disabled('review.finish.verdict.approve')).toBe(true);
    expect(disabled('review.finish.verdict.requestChanges')).toBe(true);
    expect(byTestId('review.finish.verdict.requestChanges.why')?.textContent).toContain('You opened');
    expect(disabled('review.finish.verdict.comment')).toBe(false);
    expect((await waitFor('review.finish.warning.ownPullRequest')).textContent).toBe(
      'You opened this pull request, so only Comment is offered.',
    );
    await until(() => !disabled('review.finish.post'));
    await click('review.finish.post');
    expect((await waitFor('review.finish.result')).textContent).toContain('Posted: Comment.');
  });

  it('keeps the verdict and the note through Keep testing, until they are posted', async () => {
    app = await mountReview();
    await startSession(128);
    await passEverything();
    await openFinish();
    await click('review.finish.verdict.comment');
    type(await waitFor('review.finish.summary'), 'Checked on a phone too');
    await click('review.finish.close');
    await until(() => byTestId('review.finish.dialog') === null);

    await openFinish();
    expect(byTestId('review.finish.verdict.comment')?.getAttribute('aria-checked')).toBe('true');
    expect((byTestId('review.finish.summary') as HTMLTextAreaElement | null)?.value).toBe(
      'Checked on a phone too',
    );
    await until(() => !disabled('review.finish.post'));
    await click('review.finish.post');
    await waitFor('review.finish.result');
    await click('review.finish.close');
    await until(() => byTestId('review.finish.dialog') === null);

    // Posted: the next sign-off starts afresh.
    await openFinish();
    expect((byTestId('review.finish.summary') as HTMLTextAreaElement | null)?.value).toBe('');
    expect(byTestId('review.finish.verdict.approve')?.getAttribute('aria-checked')).toBe('true');
  });

  it('posts for a moved head only when acknowledged, then retries the part that failed', async () => {
    app = await mountReview();
    await openPull(131);
    // #131 was approved at 5c4d3e2; the head is 9b8e7d1 now.
    expect(await waitFor('review.banner.headMoved')).not.toBeNull();
    await openFinish();
    expect(await waitFor('review.finish.warning.headMoved')).not.toBeNull();
    await until(
      () => byTestId('review.finish.post')?.textContent?.includes('Post for 5c4d3e2 anyway') ?? false,
    );
    await until(() => !disabled('review.finish.post'));
    await click('review.finish.post');
    // The mock's first check run on #131 fails: the review and the comment are posted, the check run isn't.
    expect((await waitFor('review.finish.result')).textContent).toContain('Only part');
    expect(byTestId('review.finish.link.record')).toBeNull();
    await click('review.finish.retry');
    await until(() => byTestId('review.finish.link.record') !== null);
    expect(byTestId('review.finish.retry')).toBeNull();
  });
});
