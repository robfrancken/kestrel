import { brand } from '@suite/brand';
import { parseDeepLink, PREFLIGHT_WARNINGS, type PullPreflight } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { inert } from '#app/shell/__tests__/tooltip';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import {
  byTestId,
  click,
  mountReview,
  openPull,
  settle,
  startSession,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review Phase 2 plan §3.5, §3.6, §3.7 and §3.8 (WP 14.11, REVIEW-13, REVIEW-14, REVIEW-15, REVIEW-17) on the mock's
// `review` scenario: preflight's warnings as banners, the recommended branch rules for an admin only (Copy, Open rules
// on GitHub), the pull request's checkboxes as steps under their own heading with the start card's toggle, Copy link,
// and Deploy this… after an Approve, with a Project and deploy.deploy there.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const banners = (): string[] =>
  [...document.querySelectorAll('[data-testid^="review.preflight."]')]
    .map((el) => el.getAttribute('data-testid') ?? '')
    .filter((id) => PREFLIGHT_WARNINGS.some((warning) => id === `review.preflight.${warning}`));

describe('preflight', () => {
  it("shows acme/shop's advisory warnings, and an admin the recommended branch rules", async () => {
    app = await mountReview();
    await openPull(128);
    await waitFor('review.preflight.advisoryOnly');
    expect(banners()).toEqual(['review.preflight.advisoryOnly', 'review.preflight.reviewsNotRequired']);
    expect(text('review.preflight.advisoryOnly')).toContain(
      'acme/shop doesn’t require the QA check on main: your sign-off is a record only.',
    );
    expect(text('review.preflight.reviewsNotRequired')).toContain(
      'main doesn’t require an approving review.',
    );

    const copy = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue();
    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('review.preflight.rules');
    const dialog = await waitFor('review.rules.dialog');
    expect(dialog.textContent).toContain('"dismiss_stale_reviews_on_push": true');
    await click('review.rules.copy');
    await until(() => copy.mock.calls.length === 1);
    expect(JSON.parse(copy.mock.calls[0]![0])).toMatchObject({ target: 'branch' });
    await click('review.rules.open');
    await until(() => open.mock.calls.length === 1);
    expect(open).toHaveBeenCalledWith('https://github.com/acme/shop/settings/rules');
  });

  // Polish pass (2026-12-24): the footer ran "…admin of this repository.Recommended branch rules…" together.
  it("puts a space before the footer's branch rules link", async () => {
    app = await mountReview();
    await startSession(128);
    await waitFor('review.preflight.rules');
    expect(text('review.session.footer')).toContain(
      'You’re an admin of this repository. Recommended branch rules…',
    );
  });

  it('says when you opened the pull request yourself', async () => {
    app = await mountReview();
    await openPull(134);
    await waitFor('review.preflight.ownPullRequest');
    expect(text('review.preflight.ownPullRequest')).toContain(
      'You opened this pull request: you can post results but not approve.',
    );
    // release/1.x's rules can't be read, so nothing is said about them.
    expect(banners()).toEqual(['review.preflight.ownPullRequest']);
    expect(byTestId('review.preflight.rules')).toBeNull();
  });

  // Hunt 6 F3: the hero never says the sign-off counts while a warning below says it's a record only, no tick says the
  // approval counts where it can't, and a draft says it's a draft.
  it('says a sign-off is a record only where the check isn’t required, without claiming the approval counts', async () => {
    app = await mountReview();
    await openPull(128);
    await waitFor('review.preflight.advisoryOnly');
    expect(text('review.preflight.hero')).toContain('Your sign-off will be a record only');
    expect(text('review.preflight.hero')).not.toContain('will count');
    expect(byTestId('review.preflight.ok.canPush')).toBeNull();
    expect(byTestId('review.preflight.ok.notMine')).not.toBeNull();
    expect(byTestId('review.session.draft')).toBeNull();
  });

  it('says a sign-off on your own pull request is a record only, and that a draft is a draft', async () => {
    app = await mountReview();
    await openPull(134);
    await waitFor('review.preflight.ownPullRequest');
    expect(text('review.preflight.hero')).toContain('Your sign-off will be a record only');
    expect(byTestId('review.preflight.ok.canPush')).toBeNull();

    await openPull(132);
    expect(text('review.session.draft')).toBe('Draft');
  });

  it('shows no branch rules to someone who isn’t an admin', async () => {
    app = await mountReview({ project: false });
    await useReviewStore().chooseRepository({ host: 'github.com', owner: 'acme', name: 'docs' });
    await openPull(12);
    await waitFor('review.preflight.noWriteAccess');
    expect(text('review.preflight.noWriteAccess')).toContain(
      'Your approval won’t count: you don’t have write access to acme/docs.',
    );
    expect(byTestId('review.preflight.rules')).toBeNull();
  });

  it('words every warning, and offers Install on GitHub when there is a link', async () => {
    app = await mountReview();
    await openPull(128);
    await waitFor('review.preflight.advisoryOnly');
    const sessions = useSessionStore();
    const all: PullPreflight = {
      ...sessions.preflight!,
      check: 'Design',
      warnings: [...PREFLIGHT_WARNINGS],
      installUrl: 'https://github.com/apps/qa-app/installations/new',
      branch: { ...sessions.preflight!.branch, requiredChecks: [{ context: 'QA', app: true }] },
    };
    sessions.preflight = all;
    await settle();
    // UI design pass v2, board AirPreflight: before a session starts, the warning that most needs the tester leads
    // "Before you start", and the hero says the sign-off won't count as it should.
    const list = byTestId('review.preflight.list');
    expect(
      list
        ?.querySelector('[data-testid^="review.preflight."][data-testid$="Installed"]')
        ?.getAttribute('data-testid'),
    ).toBe('review.preflight.appNotInstalled');
    expect(text('review.preflight.hero')).toContain('Your sign-off won’t count as it should yet');
    expect(banners().sort()).toEqual(
      PREFLIGHT_WARNINGS.map((warning) => `review.preflight.${warning}`).sort(),
    );
    expect(PREFLIGHT_WARNINGS.map((warning) => text(`review.preflight.${warning}`))).toEqual([
      'Your approval won’t count: you don’t have write access to acme/shop.',
      'You opened this pull request: you can post results but not approve.',
      'The GitHub App isn’t installed on acme/shop. Install on GitHub',
      'acme/shop doesn’t require the Design check on main: your sign-off is a record only.',
      'main doesn’t require an approving review.',
      'main requires Design from a GitHub App: a token posts a commit status, which won’t count.',
      'main requires QA, but this checklist posts Design.',
      'acme/shop keeps approvals after new commits, or doesn’t say whether it does, so an approval alone doesn’t say which commit was tested, and the release gate trusts one only for the commit its tester signed off. Open the repository’s settings',
    ]);
    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('review.preflight.install');
    expect(open).toHaveBeenCalledWith('https://github.com/apps/qa-app/installations/new');
    // Review Phase 3 plan §3.3.5: kept approvals link to where the host sets that (GitLab's merge request settings).
    await click('review.preflight.openSettings');
    expect(open).toHaveBeenLastCalledWith(all.branch.rulesUrl);
  });
});

describe("the pull request's checkboxes", () => {
  const PULL_STEPS = ['pr-out-of-stock-products-say-back-soon', 'pr-the-badge-reads-well-on-a-phone'];

  it('adds them as steps under their own heading, after the checklist’s', async () => {
    app = await mountReview();
    await openPull(134);
    const toggle = await waitFor('review.checklist.pullSteps');
    expect(toggle.getAttribute('aria-checked') ?? toggle.getAttribute('data-state')).toMatch(/true|checked/);
    expect(text('review.session.pullSteps')).toContain('2 checkboxes in its description');
    expect(text('review.session.pullSteps')).toContain('Add as steps');
    await click('review.session.start');
    await waitFor('review.checklist.fromPull');
    const ids = useSessionStore().session!.steps.map((step) => step.id);
    expect(ids.slice(-2)).toEqual(PULL_STEPS);
    for (const id of PULL_STEPS) expect(byTestId(`review.step.${id}`)).not.toBeNull();
    // The heading comes right before the first of them.
    const heading = byTestId('review.checklist.fromPull')!;
    expect(heading.nextElementSibling?.getAttribute('data-testid')).toBe(`review.step.${PULL_STEPS[0]}`);
    expect(heading.textContent).toContain('From the pull request');
  });

  it('leaves them out when the toggle is off', async () => {
    app = await mountReview();
    await openPull(134);
    await click('review.checklist.pullSteps');
    await click('review.session.start');
    await waitFor('review.checklist');
    expect(byTestId('review.checklist.fromPull')).toBeNull();
    expect(useSessionStore().session!.steps.some((step) => step.fromPullRequest)).toBe(false);
  });

  it('offers no toggle for a pull request without checkboxes', async () => {
    app = await mountReview();
    await openPull(128);
    await waitFor('review.session.startCard');
    expect(byTestId('review.checklist.pullSteps')).toBeNull();
  });
});

describe('Copy link', () => {
  it("copies a link that opens the pull request for testing, with the session's Project", async () => {
    app = await mountReview();
    const copy = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue();
    await startSession(128);
    await click('review.session.header.more');
    await click('review.session.copyLink');
    await until(() => copy.mock.calls.length === 1);
    const url = copy.mock.calls[0]![0];
    expect(url.startsWith(`${brand.executableName}://review/testPullRequest?`)).toBe(true);
    const link = parseDeepLink(url, brand.executableName);
    expect(link).toMatchObject({
      commandId: 'review.testPullRequest',
      env: 'local',
      payload: { pr: 'https://github.com/acme/shop/pull/128' },
    });
    expect(link.project).not.toBeNull();
  });
});

describe('Deploy this…', () => {
  async function approve(verdict: 'approve' | 'comment' = 'approve'): Promise<void> {
    const sessions = useSessionStore();
    for (const step of sessions.session?.steps ?? []) await sessions.setStep(step.id, 'pass');
    await app!.shell.commands.execute('review.finish');
    await waitFor('review.finish.dialog');
    if (verdict === 'comment') await click('review.finish.verdict.comment');
    await until(() => byTestId('review.finish.post') !== null && !inert('review.finish.post'));
    await click('review.finish.post');
    await waitFor('review.finish.result');
  }

  it('hands the tested commit to deploy after an Approve, and runs nothing itself', async () => {
    app = await mountReview();
    await startSession(128);
    const sha = useSessionStore().session!.testedSha;
    await approve();
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await click('review.finish.deploy');
    await until(() => execute.mock.calls.some(([id]) => id === 'deploy.deploy'));
    expect(execute).toHaveBeenCalledWith('app.switchApplet', { appletId: 'deploy' });
    expect(execute).toHaveBeenCalledWith('deploy.deploy', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      payload: { ref: sha },
    });
    expect(execute.mock.calls.map(([id]) => id).filter((id) => !id.startsWith('app.'))).toEqual([
      'deploy.deploy',
    ]);
    expect(byTestId('review.finish.dialog')).toBeNull();
  });

  it('is not offered before posting, or after Comment', async () => {
    app = await mountReview();
    await startSession(128);
    await app.shell.commands.execute('review.finish');
    await waitFor('review.finish.dialog');
    expect(byTestId('review.finish.deploy')).toBeNull();
    await click('review.finish.close');
    await approve('comment');
    expect(byTestId('review.finish.deploy')).toBeNull();
  });

  it('is not offered without a Project, or without the deploy applet', async () => {
    app = await mountReview({ project: false });
    await useReviewStore().chooseRepository({ host: 'github.com', owner: 'acme', name: 'shop' });
    await startSession(128);
    await approve();
    expect(byTestId('review.finish.deploy')).toBeNull();
    app.unmount();

    app = await mountReview({ deploy: false });
    await startSession(128);
    await approve();
    expect(byTestId('review.finish.deploy')).toBeNull();
  });
});
