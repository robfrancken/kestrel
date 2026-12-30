import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openMenu, whyNot } from '#app/shell/__tests__/harness';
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

// Review design §4.1–§4.2 (WP 14.6) on the mock's `review` scenario: the list, its groups and its filters, the empty
// states, the step row's keys, the head-moved and invalid-checklist notices, and the URL target. UI design pass (boards
// AirList and AirSession): the list is a page of its own, and a pull request opens its page, with a way back.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const items = (): string[] =>
  [...document.querySelectorAll('[role="option"][data-testid^="review.pulls.item."]')].map(
    (el) => el.getAttribute('data-testid') ?? '',
  );

describe('the pull request list', () => {
  // Hunt 6, design question 4: the counts are the repository's, whatever Show says, so Waiting for you stays true.
  it('counts over the repository, whatever the Show filter', async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    useReviewStore().setFilter('mine');
    await until(() => items().length === 1);
    await until(() => byTestId('review.pulls.stat.waiting')?.textContent?.includes('2') ?? false);
    expect(byTestId('review.pulls.stat.waiting')?.textContent).toContain('1 asks you');
  });

  it("lists the Project's repository's open pull requests, grouped and filtered", async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    // UI design pass v2, board AirList: the repository, its host and how many are open, and the counts (calm-UI pass 13:
    // in words, no chips or tiles).
    expect(byTestId('review.pulls.status')?.textContent).toContain('acme/shop');
    expect(byTestId('review.pulls.status')?.textContent).toContain('GitHub');
    expect(byTestId('review.pulls.status')?.textContent).toContain('4 open');
    expect(byTestId('review.pulls.stat.waiting')?.textContent).toContain('2');
    expect(byTestId('review.pulls.stat.waiting')?.textContent).toContain('1 asks you');
    // Waiting for you: #128 asks for a review, #131 has new commits since ana approved it. Then everything else.
    expect(items()).toEqual([
      'review.pulls.item.128',
      'review.pulls.item.131',
      'review.pulls.item.134',
      'review.pulls.item.132',
    ]);
    expect(byTestId('review.pulls.group.waiting')?.textContent).toContain('Waiting for you');
    expect(byTestId('review.pulls.item.128.action')?.textContent).toBe('Start testing');
    // The hunt of 2026-11-19: where a narrow window truncates a pull request's title, its row's title gives it whole.
    expect(byTestId('review.pulls.item.128')?.querySelector('[title="Add bulk refunds"]')).not.toBeNull();
    expect(byTestId('review.pulls.item.131')?.textContent).toContain('fork:');
    expect(byTestId('review.pulls.item.131.reason')?.textContent).toContain('New commits');
    expect(byTestId('review.pulls.item.131.reason')?.getAttribute('title')).toBe(
      'new commits since you tested it',
    );
    expect(byTestId('review.pulls.item.131.action')?.textContent).toBe('Test again');
    expect(byTestId('review.pulls.group.other')?.textContent).toContain('Everything else');
    expect(byTestId('review.pulls.item.132')?.textContent).toContain('Draft');
    expect(byTestId('review.pulls.item.132.action')).toBeNull();

    await click('review.pulls.header.more');
    await click('review.pulls.filter.reviewRequested');
    await until(() => items().length === 2);
    expect(items()).toEqual(['review.pulls.item.128', 'review.pulls.item.131']);
    await click('review.pulls.header.more');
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
    expect(list.getAttribute('aria-activedescendant')).toBe('review-pull-131');
    press(list, 'ArrowDown');
    await settle();
    expect(list.getAttribute('aria-activedescendant')).toBe('review-pull-134');
    press(list, 'Enter');
    await waitFor('review.session.header');
    expect(byTestId('review.session.header')?.textContent).toContain('Show stock on the product page');
    expect(byTestId('review.pulls.list')).toBeNull();

    // ← Pull requests comes back to the list.
    await click('review.session.back');
    const again = await waitFor('review.pulls.list');
    again.focus();
    press(again, '1');
    press(again, '3');
    press(again, '2');
    await until(() => items().length === 1);
    expect(items()).toEqual(['review.pulls.item.132']);
    press(again, 'Escape');
    await until(() => items().length === 4);
  });

  it('says why nothing is listed', async () => {
    app = await mountReview({ scenario: 'review-empty' });
    expect(await waitFor('review.empty.signedOut')).not.toBeNull();

    app.unmount();
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    const store = useReviewStore();
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'legacy' });
    expect((await waitFor('review.empty.notFound')).textContent).toContain(
      'Couldn’t find acme/legacy: it isn’t on GitHub, or the GitHub App isn’t installed on it.',
    );
    expect(byTestId('review.empty.action')?.textContent?.trim()).toBe('Choose another repository…');
    expect(byTestId('review.empty.secondary')?.textContent?.trim()).toBe('Install on GitHub');
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'limits' });
    expect(await waitFor('review.empty.rateLimited')).not.toBeNull();
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'blog' });
    expect((await waitFor('review.empty.noPulls')).textContent).toContain(
      'acme/blog has no open pull requests',
    );
    // Nothing yet offers another repository; filtered out (below) offers Show all open instead.
    expect(byTestId('review.empty.action')?.textContent?.trim()).toBe('Choose a repository…');
    store.setFilter('reviewRequested');
    await until(
      () => byTestId('review.empty.noPulls')?.textContent?.includes('waiting for your review') ?? false,
    );
    await click('review.empty.action');
    await until(() => store.filter === 'all');
  });

  // Hunt 6 F1 and F2: a repository that isn't there (or the account can't see) says so, offers another one, and
  // leaves Recent, since it would only lead back here.
  it('says a repository it can’t find may not exist, offers another, and drops it from Recent', async () => {
    app = await mountReview({ project: false });
    await waitFor('review.empty.noRepository');
    // Hunt 6, design question 2: the header's picker offers "another" repository only while one is in use.
    const picker = (): string => byTestId('review.repo.picker')?.textContent?.trim() ?? '';
    expect(picker()).toBe('Choose a repository…');
    const store = useReviewStore();
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'blog' });
    await waitFor('review.empty.noPulls');
    expect(picker()).toBe('Another repository');
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'nope' });
    expect((await waitFor('review.empty.notFound')).textContent).toContain(
      'Couldn’t find acme/nope: it isn’t on GitHub, or the GitHub App isn’t installed on it.',
    );
    expect(picker()).toBe('Choose a repository…');
    // No install link for a repository the mock doesn't know: only another repository.
    expect(byTestId('review.empty.secondary')).toBeNull();
    await until(() => !store.recent.some((r) => r.name === 'nope'));
    expect(store.recent.map((r) => r.name)).toEqual(['blog']);
    await click('review.empty.action');
    await until(() => store.chooseOpen);
  });

  it('asks a token account to check the token’s access for a repository it can’t find', async () => {
    app = await mountReview({ scenario: 'sites', project: false });
    const store = useReviewStore();
    await until(() => store.account?.auth === 'token');
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'nope' });
    expect((await waitFor('review.empty.notFound')).textContent).toContain(
      'Couldn’t find acme/nope: it isn’t on GitHub, or your token can’t see it.',
    );
    expect(byTestId('review.empty.action')?.textContent?.trim()).toBe('Choose another repository…');
    expect(byTestId('review.empty.secondary')?.textContent?.trim()).toBe('Check the token’s access');
  });

  // UI design pass principle 9 (UI-19): a Project is a workspace, so the list is its repository's; another
  // repository opens in its own Project, or under No project, and a toast says the window switched.
  it("shows only the Project's repository, and opens another one under No project", async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    const store = useReviewStore();
    const show = vi.spyOn(app.shell.toasts, 'show');
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'blog' });
    await until(() => app?.shell.workspace.activeProject === null);
    expect(show).toHaveBeenCalledWith({ kind: 'info', title: 'Switched to No Project: acme/blog' });
    expect((await waitFor('review.empty.noPulls')).textContent).toContain(
      'acme/blog has no open pull requests',
    );
    await app.shell.commands.execute('projects.switch', { projectId: PROJECT_IDS.shop });
    await waitFor('review.pulls.item.128');
    expect(store.repository).toEqual(expect.objectContaining({ owner: 'acme', name: 'shop' }));
  });

  // Hunt 6, design question 19: acme/shop on GitHub and on GitLab would read the same.
  it('names each recent repository’s host while more than one host is signed in', async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    const store = useReviewStore();
    await store.chooseRepository({ host: 'github.com', owner: 'acme', name: 'blog' });
    await until(() => store.repository?.name === 'blog');
    expect(new Set(store.accounts.map((account) => account.host)).size).toBe(2);
    await openMenu('review.repo.picker');
    expect((await waitFor('review.repo.item.acme/blog')).textContent).toContain('github.com');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const gitlab = store.accounts.find((account) => account.host === 'gitlab.com');
    await app.shell.core.client.accounts.remove({ accountId: gitlab?.id ?? '' });
    await store.refresh();
    await openMenu('review.repo.picker');
    expect((await waitFor('review.repo.item.acme/blog')).textContent).not.toContain('github.com');
  });

  // Hunt 6, design question 3.
  it('opens the pull request whose link was pasted, not just its repository', async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    useReviewStore().chooseOpen = true;
    const input = (await waitFor('review.choose.input')) as HTMLInputElement;
    input.value = 'https://github.com/acme/shop/pull/131';
    input.dispatchEvent(new Event('input'));
    await settle();
    await click('review.choose.submit');
    await until(() => byTestId('review.session.title')?.textContent?.includes('#131') ?? false);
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
    await until(() => byTestId('review.empty.noPulls')?.textContent?.includes('acme/blog') ?? false);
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
    expect(first.getAttribute('data-next')).toBe('true');
    const pass = byTestId('review.step.sign-in-as-the-seeded-admin.pass')!;
    pass.focus();
    press(pass, 'p');
    await until(() => sessions.session?.steps[0]?.result === 'pass');
    expect(byTestId('review.checklist.progress')?.textContent).toBe('1 of 7 done');
    // The step reads as a word, and the next one to test is the second.
    expect(byTestId('review.step.sign-in-as-the-seeded-admin.word')?.textContent).toBe('Passed');
    expect(first.getAttribute('data-next')).toBeNull();
    expect(byTestId('review.step.refunds')?.getAttribute('data-next')).toBe('true');
    expect(byTestId('review.checklist.bar')?.getAttribute('aria-label')).toBe('1 passed, 6 to go');

    press(pass, 'ArrowDown');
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
    expect(document.activeElement?.getAttribute('data-testid')).toBe(
      `review.step.${sessions.session?.steps[3]?.id}.pass`,
    );
  });

  it('offers Blocked and N/A in the step’s ··· menu', async () => {
    app = await mountReview();
    await startSession(128);
    await click('review.step.refunds.more');
    await click('review.step.refunds.blocked');
    const sessions = useSessionStore();
    await until(() => sessions.session?.steps[1]?.result === 'blocked');
    expect(byTestId('review.step.refunds.word')?.textContent).toBe('Blocked');
  });

  // Hunt 6, design call 5: the details fold is named for what it holds, before and after Start testing.
  it('names the details fold for what it holds', async () => {
    app = await mountReview();
    await openPull(128);
    const label = async () => (await waitFor('review.session.more.toggle')).textContent?.trim();
    expect(await label()).toBe('More: the pull request’s details');
    await click('review.session.start');
    await until(() => useSessionStore().session !== null);
    await settle();
    expect(await label()).toBe('More: the pull request’s details, mode and browser');
  });

  // Hunt 6, design call 10: a marked step can go back to not done.
  it('clears a step’s result from its ··· menu, which offers Clear only once there is a result', async () => {
    app = await mountReview();
    await startSession(128);
    const sessions = useSessionStore();
    await click('review.step.refunds.more');
    expect(byTestId('review.step.refunds.clear')).toBeNull();
    await click('review.step.refunds.blocked');
    await until(() => sessions.session?.steps[1]?.result === 'blocked');
    await click('review.step.refunds.more');
    expect((await waitFor('review.step.refunds.clear')).textContent?.trim()).toBe('Clear the result');
    await click('review.step.refunds.clear');
    await until(() => sessions.session?.steps[1]?.result === null);
    expect(byTestId('review.step.refunds')?.dataset['result']).toBe('none');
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

    // Hunt 6, design call 8: a bare host is read as https, as a browser's address bar does.
    await click('review.target.change');
    const bare = (await waitFor('review.target.urlInput')) as HTMLInputElement;
    bare.value = 'staging.acme.example';
    bare.dispatchEvent(new Event('input'));
    await settle();
    await click('review.target.save');
    expect((await waitFor('review.target.value')).textContent).toBe('https://staging.acme.example');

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
    expect(useReviewStore().repository?.name).toBe('shop');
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
    // Start over is in the page's ··· menu.
    await click('review.session.header.more');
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
    await click('review.session.header.more');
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
    // Hunt 6, design call 15: the core's plain words, read as text rather than code.
    expect(byTestId('review.banner.invalidChecklist.problem')?.className).not.toContain('font-mono');
  });
});
