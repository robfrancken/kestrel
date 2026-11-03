import { afterEach, describe, expect, it, vi } from 'vitest';

import { inert, reasonOf } from '#app/shell/__tests__/tooltip';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import {
  byTestId,
  click,
  mountReview,
  openPull,
  settle,
  startSession,
  type,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// UI clarity, pass 2 (2026-11-03): the user can tell what a control does, and why it is off, before pressing it. An
// icon-only button's tooltip names the action and its object; a disabled button's tooltip gives the first reason it is
// off, and changes as that reason goes away. The tooltip is the button's `title`, or, for a button with a
// disabledReason (CommonButton), its own tooltip and aria-describedby text, which keyboards and screen readers reach.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const titleOf = (testId: string): string | null => byTestId(testId)?.getAttribute('title') ?? null;

describe('icon-only buttons', () => {
  it('a step’s buttons name the step', async () => {
    app = await mountReview();
    await startSession(128);
    const step = useSessionStore().session!.steps[0]!;
    await waitFor(`review.step.${step.id}.addNote`);
    expect(titleOf(`review.step.${step.id}.addNote`)).toBe(`Add a note to “${step.title}”`);
    expect(titleOf(`review.step.${step.id}.evidence.add`)).toContain(step.title);
  });
});

describe('disabled buttons say why', () => {
  it('Refresh says the pull requests are loading, then names what it refreshes', async () => {
    app = await mountReview();
    await waitFor('review.pulls.refresh');
    const store = useReviewStore();
    store.loadingPulls = true;
    await settle(10);
    expect(reasonOf('review.pulls.refresh')).toBe('Wait while the pull requests load.');
    expect(titleOf('review.pulls.refresh')).toBeNull();
    store.loadingPulls = false;
    await settle(10);
    expect(reasonOf('review.pulls.refresh')).toBeNull();
    expect(titleOf('review.pulls.refresh')).toBe('Refresh pull requests');
  });

  // disabledReason rollout: a button that's off still takes focus, ignores presses and announces its reason.
  it('keeps Refresh focusable while the pull requests load, ignores presses and announces why', async () => {
    app = await mountReview();
    await waitFor('review.pulls.refresh');
    const store = useReviewStore();
    const runCommand = vi.spyOn(store, 'runCommand').mockReturnValue();
    store.loadingPulls = true;
    await settle(10);
    const button = byTestId('review.pulls.refresh')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute('disabled')).toBe(false);
    button.click();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle(10);
    expect(runCommand).not.toHaveBeenCalled();
    expect(inert('review.pulls.refresh')).toBe(true);
    expect(reasonOf('review.pulls.refresh')).toBe('Wait while the pull requests load.');
    store.loadingPulls = false;
    await settle(10);
    await click('review.pulls.refresh');
    expect(runCommand).toHaveBeenCalledWith('review.refresh');
  });

  it('adding a step asks for its title first', async () => {
    app = await mountReview();
    await startSession(128);
    await click('review.step.add');
    const input = await waitFor('review.step.newTitle');
    expect(reasonOf('review.step.addConfirm')).toBe('Type something first.');
    type(input, 'Check the refund email');
    await settle();
    expect(reasonOf('review.step.addConfirm')).toBeNull();
    expect(inert('review.step.addConfirm')).toBe(false);
  });

  it('filing a finding asks for its title first', async () => {
    app = await mountReview();
    await startSession(128);
    const step = useSessionStore().session!.steps[0]!;
    await click(`review.step.${step.id}.finding`);
    const input = await waitFor('review.finding.file.titleInput');
    expect(reasonOf('review.finding.file.submit')).toBe('Type something first.');
    type(input, 'The refund email never arrives');
    await settle();
    expect(reasonOf('review.finding.file.submit')).toBeNull();
    expect(inert('review.finding.file.submit')).toBe(false);
  });
});

// Finish and Withdraw post to GitHub as the user. While a post is in progress, their button is the only thing between a
// second press and a second post, so a click or Enter on it must post nothing.
describe('a post in progress', () => {
  /** Focuses the button, then clicks it and presses Enter on it, as a user would while it's off. */
  async function pressAgain(testId: string): Promise<void> {
    const button = byTestId(testId)!;
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle(10);
  }

  it('Finish ignores a second press while the review posts', async () => {
    app = await mountReview();
    await startSession(128);
    const sessions = useSessionStore();
    const post = vi.spyOn(sessions, 'post').mockReturnValue(new Promise(() => {}));
    await app.shell.commands.execute('review.finish');
    await waitFor('review.finish.post');
    await until(() => !inert('review.finish.post'));
    await click('review.finish.post');
    expect(post).toHaveBeenCalledOnce();
    expect(inert('review.finish.post')).toBe(true);
    await pressAgain('review.finish.post');
    expect(post).toHaveBeenCalledOnce();
    expect(reasonOf('review.finish.post')).toBe('Wait for the post in progress to finish.');
  });

  it('Withdraw ignores a second press while the withdrawal posts', async () => {
    app = await mountReview({ project: false });
    useReviewStore().chooseRepository({ host: 'github.com', owner: 'acme', name: 'docs' });
    await waitFor('review.pulls.item.12');
    await openPull(12);
    await click('review.banner.withdraw');
    await waitFor('review.withdraw.preview');
    const post = vi.spyOn(useSessionStore(), 'postWithdraw').mockReturnValue(new Promise(() => {}));
    await until(() => !inert('review.withdraw.post'));
    await click('review.withdraw.post');
    expect(post).toHaveBeenCalledOnce();
    expect(inert('review.withdraw.post')).toBe(true);
    await pressAgain('review.withdraw.post');
    expect(post).toHaveBeenCalledOnce();
    expect(reasonOf('review.withdraw.post')).toBe('Wait for the post in progress to finish.');
  });
});
