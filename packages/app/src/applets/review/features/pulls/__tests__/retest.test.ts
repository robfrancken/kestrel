import { PROJECT_IDS } from '@suite/mock-core/testing';
import type { BranchPullRequest, HandoffEnvelope } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RunBranchPayload } from '../composables/site';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import {
  byTestId,
  click,
  mountReview,
  openPull,
  startSession,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review Phase 2 plan §3.1 and §3.2 (PR 9) on the mock's `review` scenario: #131 was approved at 5c4d3e2 and has two
// new commits touching its refunds step; acme/docs' #12 was approved against release and retargeted to main. And the
// branch site's target menu (§3.4 item 4): Update the branch site, Reset to clean state, Open database.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('Update on new commits', () => {
  it('names the new commits and the steps to re-test, then carries what still holds', async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.131');
    await openPull(131);
    await waitFor('review.banner.compare');
    expect(text('review.banner.compare')).toBe(
      '2 new commits since you tested 5c4d3e2, now at 9b8e7d1 · 1 step to re-test',
    );
    const before = useSessionStore().session!.id;
    await click('review.banner.update');
    await until(() => useSessionStore().session?.id !== before);
    await waitFor('review.step.refunds.retest');
    expect(text('review.step.refunds.retest')).toBe('To re-test');
    expect(text('review.step.refunds.previous')).toBe('Was Pass at 5c4d3e2');
    expect(text('review.step.sign-in-as-the-seeded-admin.carried')).toBe('Carried from 5c4d3e2');
    expect(byTestId('review.banner.headMoved')).toBeNull();
    expect(useSessionStore().session).toMatchObject({ testedSha: '9b8e7d1'.padEnd(40, '0') });
  });

  it('clears a step’s marks once the tester sets it again', async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.131');
    await openPull(131);
    await click('review.banner.update');
    await waitFor('review.step.refunds.retest');
    await click('review.step.refunds.pass');
    await until(() => byTestId('review.step.refunds.retest') === null);
    expect(byTestId('review.step.refunds.previous')).toBeNull();
  });
});

describe('a retargeted pull request', () => {
  async function openGuide(): Promise<void> {
    app = await mountReview({ project: false });
    await useReviewStore().chooseRepository({ host: 'github.com', owner: 'acme', name: 'docs' });
    await waitFor('review.pulls.item.12');
    await openPull(12);
    await waitFor('review.banner.baseChanged');
  }

  it('says so, blocks Approve with the reason, and warns in the finish dialog', async () => {
    await openGuide();
    expect(text('review.banner.baseChanged')).toContain('now targets main');
    expect(text('review.banner.baseChanged')).toContain('You tested it against release');
    await click('review.finish');
    await waitFor('review.finish.dialog');
    expect((byTestId('review.finish.verdict.approve') as HTMLButtonElement).disabled).toBe(true);
    expect(text('review.finish.verdict.approve.why')).toBe(
      'The pull request now targets another base: update the session first.',
    );
    await waitFor('review.finish.warning.baseChanged');
  });

  it('withdraws the QA check with one previewed post', async () => {
    await openGuide();
    await click('review.session.header.more');
    await click('review.banner.withdraw');
    await waitFor('review.withdraw.dialog');
    await waitFor('review.withdraw.preview');
    expect(text('review.withdraw.preview')).toContain('Base changed: test again');
    expect(text('review.withdraw.preview')).toContain('signed off for release');
    await click('review.withdraw.post');
    await waitFor('review.withdraw.result');
    expect(text('review.withdraw.result')).toContain('QA');
  });

  it('updates to the new base, testing every step again', async () => {
    await openGuide();
    await click('review.banner.update');
    await until(() => useSessionStore().session?.baseRef === 'main');
    await until(() => byTestId('review.banner.baseChanged') === null);
    const steps = useSessionStore().session!.steps;
    expect(steps.every((step) => step.retest && step.result === null)).toBe(true);
  });
});

describe("the branch site's target menu", () => {
  /** The shop Project's #128 on its branch site, set up without its head pinned so it serves another commit. */
  async function serving() {
    const handed: HandoffEnvelope<RunBranchPayload>[] = [];
    app = await mountReview({ scenario: 'sites' });
    const commands = app.shell.featureContext.commands;
    const execute = commands.execute.bind(commands);
    const spied = vi.spyOn(commands, 'execute').mockImplementation((commandId, args) => {
      if (commandId === 'sites.runBranch') handed.push(args as HandoffEnvelope<RunBranchPayload>);
      if (commandId === 'sites.resetBranchDatabase' || commandId === 'database.openConnection')
        return Promise.resolve();
      return execute(commandId, args);
    });
    await waitFor('review.pulls.item.128');
    await startSession(128);
    await click('review.target.runLocally');
    await until(() => useSessionStore().session?.target.kind === 'site');
    await app.shell.commands.execute('app.switchApplet', { appletId: 'review' });
    const { number, author, fork } = handed[0]!.payload.pullRequest;
    const pullRequest: BranchPullRequest = { number, author, fork };
    const core = app.shell.core.client;
    const plan = await core.sites.branches.plan({
      kind: 'create',
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      ...handed[0]!.payload,
      pullRequest,
    });
    const { siteId } = await core.sites.branches.apply({ planId: plan.planId });
    await waitFor('review.target.value');
    return { handed, siteId, execute: spied };
  }

  it('offers Update the branch site when it serves another commit, handing sites the tested one', async () => {
    const { handed } = await serving();
    await waitFor('review.target.served');
    await click('review.target.updateSite');
    await until(() => handed.length === 2);
    expect(handed[1]!.payload).toMatchObject({
      branch: 'pr-128',
      pullRequest: { number: 128, headSha: '3f2a1c0'.padEnd(40, '0') },
    });
  });

  it("resets the branch site's database and opens it, through sites and database", async () => {
    const { siteId, execute } = await serving();
    await click('review.target.reset');
    expect(execute).toHaveBeenCalledWith('sites.resetBranchDatabase', { payload: { siteId } });
    await click('review.target.openDatabase');
    const opened = execute.mock.calls.find(([id]) => id === 'database.openConnection');
    expect(opened?.[1]).toMatchObject({
      projectId: PROJECT_IDS.shop,
      payload: { database: expect.any(String) as string },
    });
  });

  it('hides each action whose command is absent', async () => {
    app = await mountReview({ sites: false });
    await waitFor('review.pulls.item.128');
    await startSession(128);
    expect(byTestId('review.target.reset')).toBeNull();
    expect(byTestId('review.target.openDatabase')).toBeNull();
    expect(byTestId('review.target.updateSite')).toBeNull();
  });
});
