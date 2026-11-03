import { afterEach, describe, expect, it } from 'vitest';

import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { byTestId, click, mountReview, settle, startSession, type, waitFor, type TestApp } from './helpers';

// UI clarity, pass 2 (2026-11-03): the user can tell what a control does, and why it is off, before pressing it. An
// icon-only button's tooltip names the action and its object; a disabled button's tooltip gives the first reason it is
// off, and changes as that reason goes away. The tooltip is the button's `title`.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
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
    expect(titleOf('review.pulls.refresh')).toBe('Wait while the pull requests load.');
    store.loadingPulls = false;
    await settle(10);
    expect(titleOf('review.pulls.refresh')).toBe('Refresh pull requests');
  });

  it('adding a step asks for its title first', async () => {
    app = await mountReview();
    await startSession(128);
    await click('review.step.add');
    const input = await waitFor('review.step.newTitle');
    expect(titleOf('review.step.addConfirm')).toBe('Type something first.');
    type(input, 'Check the refund email');
    await settle();
    expect(titleOf('review.step.addConfirm')).toBeNull();
  });

  it('filing a finding asks for its title first', async () => {
    app = await mountReview();
    await startSession(128);
    const step = useSessionStore().session!.steps[0]!;
    await click(`review.step.${step.id}.finding`);
    const input = await waitFor('review.finding.file.titleInput');
    expect(titleOf('review.finding.file.submit')).toBe('Type something first.');
    type(input, 'The refund email never arrives');
    await settle();
    expect(titleOf('review.finding.file.submit')).toBeNull();
  });
});
