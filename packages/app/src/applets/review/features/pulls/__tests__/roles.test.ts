import { afterEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '../stores/session';
import { byTestId, click, mountReview, openPull, settle, until, waitFor, type TestApp } from './helpers';

// Review Phase 3 plan §3.2.3 (PR 11, REVIEW-21) on the mock's `review` scenario: a session starts in the mode the start
// card shows (the setting review.mode by default); another mode starts it over after a confirmation; product mode words
// the results plainly, opens step details and shows no commit; and the finish dialog says when the mode left steps
// out, so no check is posted (partialChecklist; only the check's own role's steps count).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function startIn(mode: 'qa' | 'design' | 'product'): Promise<void> {
  app ??= await mountReview();
  await openPull(128);
  await click(`review.session.mode.${mode}`);
  await click('review.session.start');
  await waitFor('review.checklist');
  await until(() => useSessionStore().session?.mode === mode);
}

describe('modes', () => {
  it('starts in the mode the setting names, and in the one the tester picks', async () => {
    app = await mountReview();
    await app.shell.settings.set('review.mode', 'design');
    await openPull(128);
    await waitFor('review.session.startCard');
    expect(byTestId('review.session.mode.design')?.getAttribute('aria-checked')).toBe('true');
    await click('review.session.mode.product');
    expect(byTestId('review.session.mode.product')?.getAttribute('aria-checked')).toBe('true');
    await click('review.session.start');
    await until(() => useSessionStore().session?.mode === 'product');
  });

  it('starts the session over in another mode, only after a confirmation', async () => {
    await startIn('qa');
    const first = useSessionStore().session!.id;
    // On a session, the mode is under "More".
    await click('review.session.more.toggle');
    await click('review.session.mode.product');
    await click('shell.dialog.cancel');
    await settle();
    expect(useSessionStore().session?.id).toBe(first);
    // The segmented control shows the parent's mode, so a cancelled switch leaves QA chosen.
    expect(byTestId('review.session.mode.qa')?.getAttribute('aria-checked')).toBe('true');
    await click('review.session.mode.product');
    await click('shell.dialog.confirm');
    await until(() => useSessionStore().session?.mode === 'product');
    expect(useSessionStore().session?.id).not.toBe(first);
  });
});

describe('product mode', () => {
  it('words the results plainly, opens step details, and shows no commit', async () => {
    await startIn('product');
    const steps = byTestId('review.checklist.steps')!;
    const first = useSessionStore().session!.steps[0]!.id;
    expect(byTestId(`review.step.${first}.pass`)?.textContent?.trim()).toBe('Works');
    expect(byTestId(`review.step.${first}.fail`)?.textContent?.trim()).toBe('Doesn’t work');
    await click(`review.step.${first}.more`);
    expect(byTestId(`review.step.${first}.blocked`)?.textContent?.trim()).toBe('Couldn’t check');
    expect(byTestId(`review.step.${first}.na`)?.textContent?.trim()).toBe('Not relevant');
    expect(steps.textContent).not.toContain('Pass');
    const withDetail = useSessionStore().session!.steps.find((step) => step.detail !== null);
    if (withDetail) expect(byTestId(`review.step.${withDetail.id}.detail`)).not.toBeNull();
    expect(byTestId('review.session.head')).toBeNull();
    expect(byTestId('review.session.tested')).toBeNull();
  });

  it('says in the finish dialog that steps for another role were left out, so no check is posted', async () => {
    await startIn('product');
    await app!.shell.commands.execute('review.finish');
    const warning = await waitFor('review.finish.warning.partialChecklist');
    expect(warning.textContent).toContain('QA');
    expect(warning.textContent).toContain('no QA check');
  });

  it('gives no such warning when the mode kept every step', async () => {
    await startIn('qa');
    await app!.shell.commands.execute('review.finish');
    await waitFor('review.finish.dialog');
    await settle(300);
    expect(byTestId('review.finish.warning.partialChecklist')).toBeNull();
  });
});
