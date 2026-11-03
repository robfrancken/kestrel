import { afterEach, describe, expect, it, vi } from 'vitest';

import { whyNot } from '#app/shell/__tests__/harness';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import {
  byTestId,
  click,
  mountReview,
  openPull,
  press,
  settle,
  startSession,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review design §4.1–§4.2 (WP 14.6) on the mock's `review` scenario: the list and its filters, the empty states, the
// step row's keys, the head-moved and invalid-checklist banners, and the URL target.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const items = (): string[] =>
  [...document.querySelectorAll('[data-testid^="review.pulls.item."]')].map(
    (el) => el.getAttribute('data-testid') ?? '',
  );

describe('the pull request list', () => {
  it("lists the Project's repository's open pull requests, filtered", async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    expect(byTestId('review.repo.picker')?.textContent).toContain('acme/shop');
    expect(items()).toEqual([
      'review.pulls.item.128',
      'review.pulls.item.134',
      'review.pulls.item.131',
      'review.pulls.item.132',
    ]);
    expect(byTestId('review.pulls.item.131')?.textContent).toContain('Tested an earlier commit');
    expect(byTestId('review.pulls.item.131')?.textContent).toContain('fork');
    expect(byTestId('review.pulls.item.132')?.textContent).toContain('Draft');
    expect(byTestId('review.empty.noSelection')).not.toBeNull();

    await click('review.pulls.filter.reviewRequested');
    await until(() => items().length === 2);
    expect(items()).toEqual(['review.pulls.item.128', 'review.pulls.item.131']);
    await click('review.pulls.filter.mine');
    await until(() => items().length === 1);
    expect(items()).toEqual(['review.pulls.item.134']);
  });

  it('opens with ↓ and ↵, and filters by what is typed', async () => {
    app = await mountReview();
    const list = await waitFor('review.pulls.list');
    await waitFor('review.pulls.item.128');
    list.focus();
    press(list, 'ArrowDown');
    await settle();
    expect(list.getAttribute('aria-activedescendant')).toBe('review-pull-134');
    press(list, 'Enter');
    await waitFor('review.session.header');
    expect(byTestId('review.session.header')?.textContent).toContain('Show stock on the product page');
    expect(byTestId('review.pulls.item.134')?.getAttribute('aria-selected')).toBe('true');

    press(list, '1');
    press(list, '3');
    press(list, '2');
    await until(() => items().length === 1);
    expect(items()).toEqual(['review.pulls.item.132']);
    press(list, 'Escape');
    await until(() => items().length === 4);
  });

  it('says why nothing is listed', async () => {
    app = await mountReview({ scenario: 'review-empty' });
    expect(await waitFor('review.empty.signedOut')).not.toBeNull();

    app.unmount();
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    const store = useReviewStore();
    store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'legacy' });
    expect(await waitFor('review.empty.notInstalled')).not.toBeNull();
    store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'limits' });
    expect(await waitFor('review.empty.rateLimited')).not.toBeNull();
    store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'blog' });
    expect((await waitFor('review.empty.noPulls')).textContent).toContain(
      'acme/blog has no open pull requests',
    );
    // Nothing yet offers another repository; filtered out (below) offers Show all open instead.
    expect(byTestId('review.empty.action')?.textContent?.trim()).toBe('Choose repository…');
    store.setFilter('reviewRequested');
    await until(
      () => byTestId('review.empty.noPulls')?.textContent?.includes('waiting for your review') ?? false,
    );
    await click('review.empty.action');
    await until(() => store.filter === 'all');
  });

  it('chooses a repository typed as owner/name, and remembers it as recent', async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    useReviewStore().chooseOpen = true;
    const input = (await waitFor('review.choose.input')) as HTMLInputElement;
    input.value = 'not a repository at all';
    input.dispatchEvent(new Event('input'));
    await settle();
    await click('review.choose.submit');
    expect(await waitFor('review.choose.problem')).not.toBeNull();
    input.value = 'acme/blog';
    input.dispatchEvent(new Event('input'));
    await settle();
    await click('review.choose.submit');
    await until(() => byTestId('review.repo.picker')?.textContent?.includes('acme/blog') ?? false);
    expect(useReviewStore().recent.map((r) => r.name)).toContain('blog');
  });
});

describe('a session', () => {
  it('pins the head and records results with P, F, B and N; ↓ moves, ↵ opens the note', async () => {
    app = await mountReview();
    await startSession(128);
    const sessions = useSessionStore();
    expect(sessions.session?.testedSha.startsWith('3f2a1c0')).toBe(true);
    const first = await waitFor('review.step.sign-in-as-the-seeded-admin');
    const radio = first.querySelector<HTMLElement>('[role="radio"]');
    radio?.focus();
    press(radio!, 'p');
    await until(() => sessions.session?.steps[0]?.result === 'pass');
    expect(byTestId('review.checklist.progress')?.textContent).toBe('1/7');

    press(radio!, 'ArrowDown');
    await settle();
    const second = byTestId('review.step.refunds');
    expect(second?.contains(document.activeElement)).toBe(true);
    press(document.activeElement!, 'f');
    await until(() => sessions.session?.steps[1]?.result === 'fail');
    // Fail opens the note.
    expect(await waitFor('review.step.refunds.note')).not.toBeNull();

    press(document.activeElement!, 'ArrowDown');
    await settle();
    press(document.activeElement!, 'b');
    press(document.activeElement!, 'ArrowDown');
    await settle();
    press(document.activeElement!, 'n');
    await until(() => sessions.session?.steps[3]?.result === 'na');
    expect(sessions.session?.steps[2]?.result).toBe('blocked');

    press(document.activeElement!, 'Enter');
    await settle();
    expect(document.activeElement?.getAttribute('data-testid')).toBe(
      `review.step.${sessions.session?.steps[3]?.id}.note`,
    );
    // Esc goes back to the row.
    press(document.activeElement!, 'Escape');
    await settle();
    expect(document.activeElement?.getAttribute('role')).toBe('radio');
  });

  it('saves a note after typing stops', async () => {
    app = await mountReview();
    await startSession(128);
    await click('review.step.refunds.fail');
    const note = (await waitFor('review.step.refunds.note')) as HTMLTextAreaElement;
    note.value = 'Second order stays paid';
    note.dispatchEvent(new Event('input'));
    const sessions = useSessionStore();
    await until(() => sessions.session?.steps[1]?.note === 'Second order stays paid', 3_000);
  });

  it('adds a step of its own, labelled as added by the tester', async () => {
    app = await mountReview();
    await startSession(128);
    await click('review.step.add');
    const input = (await waitFor('review.step.newTitle')) as HTMLInputElement;
    input.value = 'Check the refund email';
    input.dispatchEvent(new Event('input'));
    await settle();
    press(input, 'Enter');
    const row = await waitFor('review.step.added-check-the-refund-email');
    expect(row.textContent).toContain('Added by the tester');
  });

  it('tests at a URL: https opens, remote http copies', async () => {
    app = await mountReview();
    await startSession(128);
    await click('review.target.url');
    const input = (await waitFor('review.target.urlInput')) as HTMLInputElement;
    input.value = 'https://qa:hunter2@staging.acme.com/';
    input.dispatchEvent(new Event('input'));
    await settle();
    await click('review.target.save');
    expect(await waitFor('review.target.invalid')).not.toBeNull();
    input.value = 'https://staging.acme.com/';
    input.dispatchEvent(new Event('input'));
    await settle();
    await click('review.target.save');
    expect((await waitFor('review.target.value')).textContent).toBe('https://staging.acme.com/');
    expect(byTestId('review.target.open')).not.toBeNull();

    await click('review.target.change');
    const again = (await waitFor('review.target.urlInput')) as HTMLInputElement;
    again.value = 'http://staging.acme.com:8080/';
    again.dispatchEvent(new Event('input'));
    await settle();
    press(again, 'Enter');
    expect(await waitFor('review.target.copy')).not.toBeNull();
    expect(byTestId('review.target.open')).toBeNull();
  });
});

describe('review.testPullRequest', () => {
  it("opens a pull request's panel from its link, and starts nothing", async () => {
    app = await mountReview({ project: false });
    await app.shell.commands.execute('review.testPullRequest', {
      payload: { pr: 'https://github.com/acme/shop/pull/131' },
    });
    expect((await waitFor('review.session.header')).textContent).toContain('Fix VAT rounding');
    expect(byTestId('review.repo.picker')?.textContent).toContain('acme/shop');
    expect(app.shell.workspace.activeApplet).toBe('review');
  });

  it('refuses text that names no pull request', async () => {
    app = await mountReview();
    await expect(
      app.shell.commands.execute('review.testPullRequest', { payload: { pr: 'not a pull request' } }),
    ).rejects.toThrow();
  });
});

describe('the banners', () => {
  it('says the head moved and starts over at the new one', async () => {
    app = await mountReview();
    await startSession(132);
    // The mock pushes to #132 as soon as a session starts; a refresh sees it.
    await app.shell.commands.execute('review.refresh');
    const banner = await waitFor('review.banner.headMoved');
    expect(banner.textContent).toContain('d4c3b2a');
    expect(banner.textContent).toContain('a1b2c3d');
    const sessions = useSessionStore();
    await until(() => sessions.comparison !== null);
    // UI clarity audit 2, item 12: the mock rewrote #132's history, so no result holds and Update doesn't promise to
    // keep any.
    expect(byTestId('review.banner.update')?.textContent?.trim()).toBe(
      'Move to d4c3b2a, show earlier results',
    );
    expect(byTestId('review.banner.update')?.getAttribute('title')).toBe(
      'Every step is tested again; each shows its earlier result.',
    );
    expect(byTestId('review.banner.compare')?.textContent).toContain(
      '“Move to d4c3b2a, show earlier results”',
    );
    // UI clarity audit items 52 and 54: with new commits on top, Update keeps results; Start over leaves them behind
    // and asks first.
    const found = sessions.comparison!;
    sessions.comparison = { ...found, status: 'ahead', aheadBy: 2, truncated: false };
    await settle();
    expect(byTestId('review.banner.update')?.textContent?.trim()).toBe('Move to d4c3b2a, keep results');
    expect(byTestId('review.banner.startOver')?.textContent?.trim()).toBe(
      'Start over at d4c3b2a without results…',
    );
    sessions.comparison = found;
    await settle();
    const before = sessions.session?.id;
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    await click('review.banner.startOver');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Start over at d4c3b2a?', confirmLabel: 'Start over' }),
    );
    expect(sessions.session?.id).toBe(before);
    confirm.mockResolvedValueOnce(true);
    await click('review.banner.startOver');
    await until(() => sessions.session?.testedSha.startsWith('d4c3b2a') ?? false);
    await until(() => byTestId('review.banner.headMoved') === null);
  });

  it('the palette’s Start over asks first too, and Cancel keeps the session', async () => {
    app = await mountReview();
    // Without a session the palette says why Start over is off (the follow-up to UI clarity audit 2, item 33).
    expect(whyNot(app, 'review.startOver')).toBe('review.whyNot.noSession');
    await startSession(132);
    await app.shell.commands.execute('review.refresh');
    await waitFor('review.banner.headMoved');
    expect(whyNot(app, 'review.startOver')).toBeNull();
    const sessions = useSessionStore();
    const before = sessions.session?.id;
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    await app.shell.commands.execute('review.startOver');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Start over at d4c3b2a?', confirmLabel: 'Start over' }),
    );
    expect(sessions.session?.id).toBe(before);
    confirm.mockResolvedValueOnce(true);
    await app.shell.commands.execute('review.startOver');
    await until(() => sessions.session?.testedSha.startsWith('d4c3b2a') ?? false);
  });

  it('says the base branch’s checklist file is invalid and uses the built-in one', async () => {
    app = await mountReview();
    await openPull(134);
    const banner = await waitFor('review.banner.invalidChecklist');
    expect(banner.textContent).toContain('release/1.x');
    expect(byTestId('review.checklist.picker')?.textContent).toContain('(built-in)');
  });
});
