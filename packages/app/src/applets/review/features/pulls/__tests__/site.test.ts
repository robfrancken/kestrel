import type { BranchPullRequest, HandoffEnvelope, Site } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watch } from 'vue';

import {
  runBranchArgs,
  runFromFinished,
  runFromProgress,
  runFromSite,
  openDatabaseArgs,
  runPercent,
  servedCommit,
  siteTargetView,
  type BranchRunView,
  type RunBranchPayload,
  type SeenSite,
} from '../composables/site';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useBranchSiteStore } from '../stores/site';
import { byTestId, click, mountReview, startSession, until, waitFor, type TestApp } from './helpers';

// Review design §3.4 and §4.1 (WP 14.7): Run locally through sites. Its rules on their own, then the target bar on the
// mock with sites' real Run branch hand-off (WP 13.12a), whose dialog opens pre-filled and only plans: the test records
// what review handed it, and applies the plan as the dialog's Run does, so the mock's sites.branches.* run it (a branch
// named fail-<step> fails at that step).

const sha = (prefix: string): string => prefix.padEnd(40, '0');

describe('the site target rules', () => {
  it('hands sites the pull request with its ref, its author, whether it comes from a fork and the tested commit', () => {
    expect(
      runBranchArgs(
        { number: 131, author: { login: 'cy', association: 'CONTRIBUTOR' }, fork: true },
        sha('c1'),
        { projectId: 'p1', environmentKey: 'local' },
      ),
    ).toEqual({
      projectId: 'p1',
      environmentKey: 'local',
      payload: {
        branch: 'pr-131',
        remoteRef: 'refs/pull/131/head',
        // sites refuses the run unless the pull request is still at the commit the session's results are about.
        pullRequest: { number: 131, author: 'cy', fork: true, headSha: sha('c1') },
      },
    });
    expect(
      runBranchArgs(
        { number: 7, author: { login: 'dependabot[bot]', association: 'NONE' }, fork: false },
        sha('d7'),
        { projectId: 'p1', environmentKey: null },
      ),
    ).not.toHaveProperty('environmentKey');
  });

  it('fetches a GitLab merge request’s head by its own ref (review Phase 3 plan §6.6)', () => {
    const pull = { number: 12, author: { login: 'ana', association: 'MEMBER' as const }, fork: false };
    const where = { projectId: 'p1', environmentKey: null };
    expect(runBranchArgs(pull, sha('e1'), where, 'gitlab').payload.remoteRef).toBe(
      'refs/merge-requests/12/head',
    );
    expect(runBranchArgs(pull, sha('e1'), where, 'github').payload.remoteRef).toBe('refs/pull/12/head');
  });

  it("measures a run by its step's place in the create order", () => {
    expect(runPercent({ step: 'fetch', stepDone: false })).toBe(0);
    expect(runPercent({ step: 'migrate', stepDone: false })).toBe(55);
    expect(runPercent({ step: 'setup.2', stepDone: false })).toBe(
      runPercent({ step: 'setup', stepDone: false }),
    );
    expect(runPercent({ step: 'start', stepDone: true })).toBe(100);
    expect(runPercent({ step: 'dropDatabase', stepDone: false })).toBe(0);
  });

  it('follows the events while the run goes, and the record once it has ended', () => {
    const live = runFromProgress({ runId: 'r1', step: 'migrate', state: 'failed', detail: 'Migrate failed' });
    expect(live).toEqual({
      runId: 'r1',
      step: 'migrate',
      state: 'failed',
      stepDone: false,
      detail: 'Migrate failed',
    });
    expect(runFromProgress({ runId: 'r1', step: 'vendor', state: 'skipped' })).toMatchObject({
      state: 'running',
      stepDone: true,
      detail: null,
    });
    expect(runFromFinished({ runId: 'r1', outcome: 'failed', step: 'migrate' }, live)).toMatchObject({
      state: 'failed',
      detail: 'Migrate failed',
    });
    expect(runFromFinished({ runId: 'r2', outcome: 'ok' }, live)).toMatchObject({
      step: 'start',
      state: 'done',
      detail: null,
    });

    const branch = (run: NonNullable<Site['branch']>['run']): Pick<Site, 'branch'> => ({
      branch: { ...({} as NonNullable<Site['branch']>), run },
    });
    const going = runFromProgress({ runId: 'r1', step: 'seed', state: 'running' });
    // A record read a step earlier doesn't take the bar back.
    expect(runFromSite(branch({ runId: 'r1', step: 'migrate', state: 'running' }), going)).toBe(going);
    expect(runFromSite(branch({ runId: 'r1', step: 'migrate', state: 'failed' }), live)).toEqual(live);
    expect(runFromSite(branch({ runId: 'r2', step: 'start', state: 'done' }), live)).toEqual({
      runId: 'r2',
      step: 'start',
      state: 'done',
      stepDone: true,
      detail: null,
    });
    expect(runFromSite(branch(null), live)).toBeNull();
    expect(runFromSite(null, live)).toBeNull();
  });

  it('shows the wait for Run, the step, the failure, or the served site', () => {
    const site = (url: string | null, state: Site['runtime']['state'] = 'running'): SeenSite => ({
      url,
      branch: null,
      runtime: { state },
    });
    const run = (patch: Partial<BranchRunView>): BranchRunView => ({
      runId: 'r1',
      step: 'migrate',
      state: 'running',
      stepDone: false,
      detail: null,
      ...patch,
    });
    expect(siteTargetView(null, null)).toEqual({ kind: 'waiting' });
    expect(siteTargetView(site(null, 'stopped'), run({}))).toEqual({
      kind: 'running',
      step: 'migrate',
      percent: 55,
    });
    expect(siteTargetView(site(null), run({ state: 'failed', detail: 'No such table' }))).toEqual({
      kind: 'failed',
      step: 'migrate',
      detail: 'No such table',
    });
    expect(siteTargetView(site(null), run({ state: 'cancelled' }))).toEqual({
      kind: 'cancelled',
      step: 'migrate',
    });
    expect(siteTargetView(site('http://pr-128.shop.localhost:8180'), run({ state: 'done' }))).toEqual({
      kind: 'serving',
      url: 'http://pr-128.shop.localhost:8180',
    });
    expect(siteTargetView(site(null, 'crashed'), null)).toEqual({ kind: 'idle', state: 'crashed' });
  });

  it('offers Start over when the branch site serves another commit than the tested one', () => {
    const tested = { testedSha: sha('3f2a1c0'), headSha: sha('3f2a1c0'), state: 'open' as const };
    const serving = (head: string): Pick<Site, 'branch'> => ({
      branch: { ...({} as NonNullable<Site['branch']>), head: { sha: head, subject: '', fetchedAt: null } },
    });
    const ready = { kind: 'serving', url: 'http://127.0.0.1:8001' } as const;
    expect(servedCommit(tested, serving(sha('9b8e7d1')), ready)).toBe(sha('9b8e7d1'));
    expect(servedCommit(tested, serving(sha('9b8e7d1')), { kind: 'idle', state: 'stopped' })).toBe(
      sha('9b8e7d1'),
    );
    expect(servedCommit(tested, serving(sha('3f2a1c0')), ready)).toBeNull();
    // Still being set up: what it serves isn't settled.
    expect(
      servedCommit(tested, serving(sha('9b8e7d1')), { kind: 'running', step: 'fetch', percent: 0 }),
    ).toBeNull();
    // The head-moved banner already offers Start over.
    expect(servedCommit({ ...tested, headSha: sha('9b8e7d1') }, serving(sha('9b8e7d1')), ready)).toBeNull();
    expect(servedCommit(tested, null, ready)).toBeNull();
  });

  it("opens the branch site's server database by name, on the run's connection, and never a SQLite file", () => {
    const branchSite = (
      database: NonNullable<Site['branch']>['database'],
      projectId: string | null = 'p1',
    ): Pick<Site, 'branch' | 'projectId' | 'environmentKey'> => ({
      projectId,
      environmentKey: 'local',
      branch: { ...({} as NonNullable<Site['branch']>), database },
    });
    const server = {
      engine: 'mysql',
      name: 'shop_pr_128',
      connectionId: 'c1',
      file: null,
      createdBy: 'sites' as const,
    };
    expect(openDatabaseArgs(branchSite(server))).toEqual({
      projectId: 'p1',
      environmentKey: 'local',
      targetId: 'c1',
      payload: { database: 'shop_pr_128' },
    });
    expect(openDatabaseArgs(branchSite({ ...server, connectionId: null }))).toEqual({
      projectId: 'p1',
      environmentKey: 'local',
      payload: { database: 'shop_pr_128' },
    });
    expect(
      openDatabaseArgs(branchSite({ ...server, engine: 'sqlite', file: '/tmp/pr-128.sqlite' })),
    ).toBeNull();
    expect(openDatabaseArgs(branchSite(null))).toBeNull();
    expect(openDatabaseArgs(branchSite(server, null))).toBeNull();
    expect(openDatabaseArgs({ projectId: 'p1', environmentKey: null, branch: null })).toBeNull();
  });
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

/**
 * The whole app, sites' Run branch hand-off with it, on the `review` scenario, or on `sites` (the shop Project's main
 * site, so a branch site has a web process and a URL). `handed` records what review hands sites.runBranch, which still
 * runs. The shop Project is active unless `project` is false.
 */
async function mountWithSites(
  handed: HandoffEnvelope<RunBranchPayload>[],
  options: { scenario?: 'review' | 'sites'; project?: boolean } = {},
): Promise<TestApp> {
  const mounted = await mountReview(options);
  const commands = mounted.shell.featureContext.commands;
  const execute = commands.execute.bind(commands);
  vi.spyOn(commands, 'execute').mockImplementation((commandId, args) => {
    if (commandId === 'sites.runBranch') handed.push(args as HandoffEnvelope<RunBranchPayload>);
    return execute(commandId, args);
  });
  return mounted;
}

const showReview = (): Promise<unknown> =>
  app!.shell.commands.execute('app.switchApplet', { appletId: 'review' });

/** What sites' Run branch dialog does when the user presses Run: plan the hand-off's run, then apply that plan. */
async function pressRun(
  payload: { branch: string; remoteRef?: string; pullRequest?: BranchPullRequest },
  environmentKey = 'local',
): Promise<{ runId: string; siteId: string }> {
  const core = app!.shell.core.client;
  const plan = await core.sites.branches.plan({
    kind: 'create',
    projectId: PROJECT_IDS.shop,
    environmentKey,
    ...payload,
  });
  return core.sites.branches.apply({ planId: plan.planId });
}

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('Run locally', () => {
  it('is offered only while sites registers sites.runBranch: else only Test at a URL…', async () => {
    app = await mountReview({ sites: false });
    await startSession(128);
    expect(await waitFor('review.target.url')).not.toBeNull();
    expect(byTestId('review.target.runLocally')).toBeNull();
    expect(byTestId('review.target.openProject')).toBeNull();
    app.unmount();

    app = await mountReview();
    await startSession(128);
    expect(await waitFor('review.target.runLocally')).not.toBeNull();
  });

  // UI design pass v2, board AirRunLocal: "Where are you testing?" across the page, Run locally one of its pick cards.
  it("is a pick card of Where are you testing? while there's no address yet, with Finish testing quiet; an address makes Finish main again", async () => {
    app = await mountReview();
    await startSession(128);
    const run = await waitFor('review.target.runLocally');
    expect(byTestId('review.target')?.contains(run)).toBe(true);
    expect(
      byTestId('review.session.header')?.querySelector('[data-testid="review.target.runLocally"]'),
    ).toBeNull();
    expect(byTestId('review.target.choose')?.textContent?.trim()).toBe('Where are you testing?');
    expect(byTestId('review.finish')?.getAttribute('data-variant')).toBe('outline');

    await useSessionStore().setTarget({ kind: 'url', url: 'https://staging.acme.test' });
    await until(() => byTestId('review.target.runLocally') === null);
    expect(byTestId('review.finish')?.getAttribute('data-variant')).toBe('default');
  });

  it('without a Project for the repository offers Open a project folder…', async () => {
    app = await mountWithSites([], { project: false });
    await useReviewStore().chooseRepository({ host: 'github.com', owner: 'acme', name: 'shop' });
    await waitFor('review.pulls.item.128');
    await startSession(128);
    expect(byTestId('review.target.runLocally')).toBeNull();
    expect(byTestId('review.target.openProject')?.getAttribute('title')).toContain(
      "Open acme/shop's folder as a Project",
    );
    const execute = vi.spyOn(app.shell.featureContext.commands, 'execute').mockResolvedValue(undefined);
    await click('review.target.openProject');
    expect(execute).toHaveBeenCalledWith('projects.open', undefined);
  });

  it("hands #128 to sites' Run branch dialog, and the session waits on its branch site until Run", async () => {
    const handed: HandoffEnvelope<RunBranchPayload>[] = [];
    app = await mountWithSites(handed);
    await startSession(128);
    await click('review.target.runLocally');
    await until(() => handed.length === 1);
    expect(handed[0]).toEqual({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      payload: {
        branch: 'pr-128',
        remoteRef: 'refs/pull/128/head',
        pullRequest: {
          number: 128,
          author: 'ana-dev',
          fork: false,
          headSha: useSessionStore().session!.testedSha,
        },
      },
    });
    expect(handed[0]?.payload.pullRequest.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(app.shell.workspace.activeApplet).toBe('sites');
    await until(() => useSessionStore().session?.target.kind === 'site');
    expect(useSessionStore().session?.target).toEqual({ kind: 'site', branch: 'pr-128', siteId: null });

    await showReview();
    // Nothing runs on arrival: there is no branch site until the user presses Run.
    await waitFor('review.target.waiting');
    expect(text('review.target.waiting')).toContain('Press Run in');
    expect(text('review.target.waiting')).toContain('pr-128');
    expect(
      await app.shell.core.client.sites.branches.get({ projectId: PROJECT_IDS.shop, branch: 'pr-128' }),
    ).toBeNull();
    expect(byTestId('review.target.openInSites')).toBeNull();
  });

  it('follows the run sites applies until the branch site serves, then opens it there or in sites', async () => {
    const handed: HandoffEnvelope<RunBranchPayload>[] = [];
    app = await mountWithSites(handed, { scenario: 'sites' });
    await waitFor('review.pulls.item.128');
    await startSession(128);
    await click('review.target.runLocally');
    await until(() => useSessionStore().session?.target.kind === 'site');
    await showReview();
    const seen: string[] = [];
    const site = useBranchSiteStore();
    const stop = watch(
      () => site.view,
      (view) => void seen.push(view.kind === 'running' ? `running:${view.step}` : view.kind),
      { flush: 'sync' },
    );
    try {
      const { siteId } = await pressRun(handed[0]!.payload);
      const url = await waitFor('review.target.value');
      expect(seen.some((kind) => kind.startsWith('running:'))).toBe(true);
      expect(seen.at(-1)).toBe('serving');
      expect(useSessionStore().session?.target).toEqual({ kind: 'site', branch: 'pr-128', siteId });
      // The sites router's name for the branch site (local sites design §7.2, 2.28.0).
      expect(url.textContent).toBe('http://pr-128.shop.localhost:8180');

      const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
      await click('review.target.openSite');
      expect(open).toHaveBeenCalledWith(url.textContent);
      await click('review.target.openInSites');
      await until(() => app!.shell.workspace.activeApplet === 'sites');
    } finally {
      stop();
    }
  });

  it('offers Start over at the commit the branch site serves, and the new session stays on the site', async () => {
    const handed: HandoffEnvelope<RunBranchPayload>[] = [];
    app = await mountWithSites(handed, { scenario: 'sites' });
    await waitFor('review.pulls.item.128');
    await startSession(128);
    await click('review.target.runLocally');
    await until(() => useSessionStore().session?.target.kind === 'site');
    await showReview();
    // A branch site set up without the head pinned (by an earlier run) serves the mock's own commit for a pull
    // request's ref, which isn't #128's head 3f2a1c0. A pinned run would have been refused instead.
    const { number, author, fork } = handed[0]!.payload.pullRequest;
    const { siteId } = await pressRun({ ...handed[0]!.payload, pullRequest: { number, author, fork } });
    await waitFor('review.target.value');
    const served = (await app.shell.core.client.sites.branches.get({
      projectId: PROJECT_IDS.shop,
      branch: 'pr-128',
    }))!.branch!.head.sha;
    expect(served).not.toBe(sha('3f2a1c0'));
    expect(text('review.target.served')).toContain(
      `serves ${served.slice(0, 7)}, not the tested commit 3f2a1c0`,
    );
    const before = useSessionStore().session!.id;
    // UI clarity audit item 53: it names the commit it really starts at, the pull request's head, and asks first.
    expect(text('review.target.startOver')).toBe('Start over at 3f2a1c0 without results…');
    // Review of #536, item 6: the new session starts at the head, but the site goes on serving its own commit.
    expect(text('review.target.startOver.keeps')).toBe(
      `The branch site keeps serving ${served.slice(0, 7)} until you update it.`,
    );
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(true);
    await click('review.target.startOver');
    expect(confirm).toHaveBeenCalledOnce();
    await until(() => useSessionStore().session?.id !== before);
    await until(() => useSessionStore().session?.target.kind === 'site');
    expect(useSessionStore().session?.target).toEqual({ kind: 'site', branch: 'pr-128', siteId });
  });

  it('shows a failed step by name with Open in sites, where its log is', async () => {
    app = await mountWithSites([]);
    await startSession(128);
    await useSessionStore().setTarget({ kind: 'site', branch: 'fail-migrate', siteId: null });
    await waitFor('review.target.waiting');
    const { siteId } = await pressRun({ branch: 'fail-migrate' });
    const failed = await waitFor('review.target.failed');
    expect(failed.textContent).toContain('Migrating failed');
    expect(failed.textContent).toContain('Migrate failed');
    expect(failed.getAttribute('role')).toBe('alert');
    expect(useSessionStore().session?.target).toEqual({ kind: 'site', branch: 'fail-migrate', siteId });
    expect(byTestId('review.target.openSite')).toBeNull();
    await click('review.target.openInSites');
    await until(() => app!.shell.workspace.activeApplet === 'sites');
  });

  it('shows the step being run with its progress, then a cancelled run', async () => {
    app = await mountWithSites([]);
    // Steps that take a minute, so the first one is on screen until the run is cancelled.
    Object.defineProperty(app.mock.state, 'scenario', {
      value: { ...app.mock.state.scenario, stepMs: 60_000 },
    });
    await startSession(128);
    await useSessionStore().setTarget({ kind: 'site', branch: 'pr-128', siteId: null });
    const { runId } = await pressRun({ branch: 'pr-128', remoteRef: 'refs/pull/128/head' });
    expect((await waitFor('review.target.step')).textContent).toBe('Fetching the pull request…');
    expect(byTestId('review.target.progress')?.getAttribute('aria-label')).toBe('Setting up pr-128');
    expect(byTestId('review.target.change')).toBeNull();
    await app.shell.core.client.sites.branches.cancel({ runId });
    expect((await waitFor('review.target.failed')).textContent).toContain(
      'Fetching the pull request was cancelled',
    );
    expect(byTestId('review.target.change')).not.toBeNull();
  });
});
