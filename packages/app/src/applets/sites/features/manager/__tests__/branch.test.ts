import { BRANCH_STEPS, BRANCH_WARNINGS, type BranchPlan } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  branchSuggestions,
  canApply,
  createRequest,
  databaseCards,
  databaseModes,
  envRow,
  onFinished,
  onProgress,
  parseRef,
  planIsUntrusted,
  planRequest,
  prefill,
  refOf,
  sqlDialect,
  startRun,
  stepLabel,
  warningKey,
  type CreateForm,
} from '../composables/branch';
import catalog from '../locales/en.json';

// Local sites design §9 and §11.1 (WP 13.12a): the Run branch dialog's pure rules. A hand-off's payload pre-fills it;
// the ref field reads a branch, origin/<branch>, refs/heads/<branch>, refs/pull/<n>/head or #<n>; the plan shows each
// step, `.env` change and statement as the core sent it; progress and the outcome come from the core's events; a
// dirty worktree's remove waits for its typed text.

const PROJECT = 'project-shop';

function form(text: string, extra: Partial<CreateForm> = {}): CreateForm {
  return {
    projectId: PROJECT,
    environmentKey: 'local',
    text,
    handed: null,
    pullRequest: null,
    database: 'seed',
    ...extra,
  };
}

function plan(extra: Partial<BranchPlan> = {}): BranchPlan {
  return {
    planId: 'a'.repeat(64),
    kind: 'create',
    site: {
      name: 'feature-x',
      slug: 'feature-x',
      url: 'http://feature-x.shop.localhost:8180',
      worktreePath: '/code/shop.worktrees/feature-x',
    },
    head: { ref: 'refs/heads/feature-x', sha: null },
    pullRequest: null,
    steps: [
      { id: 'worktree', title: 'Create the worktree', argv: ['git', 'worktree', 'add'], network: false },
      { id: 'migrate', title: 'Migrate', argv: ['php', 'artisan', 'migrate', '--force'], network: false },
      { id: 'setup.1', title: 'Link storage', argv: ['php', 'artisan', 'storage:link'], network: false },
      { id: 'start', title: 'Start the site', argv: null, network: false },
    ],
    env: [],
    database: null,
    approval: { riskClass: 'execute', rung: 'allow', typedText: null },
    warnings: [],
    ...extra,
  };
}

describe('the ref field', () => {
  it('reads a local branch, which the core fetches only when it isn’t local', () => {
    expect(parseRef(' feature-x ')).toEqual({ branch: 'feature-x' });
    expect(parseRef('feature/refunds')).toEqual({ branch: 'feature/refunds' });
  });

  it('reads a remote branch as origin/<branch> or refs/heads/<branch>', () => {
    expect(parseRef('origin/feature-x')).toEqual({ branch: 'feature-x', remoteRef: 'refs/heads/feature-x' });
    expect(parseRef('refs/heads/feature/refunds')).toEqual({
      branch: 'feature/refunds',
      remoteRef: 'refs/heads/feature/refunds',
    });
  });

  it('reads a pull request as #<n> or refs/pull/<n>/head, named pr-<n>', () => {
    expect(parseRef('#128')).toEqual({ branch: 'pr-128', remoteRef: 'refs/pull/128/head' });
    expect(parseRef('refs/pull/7/head')).toEqual({ branch: 'pr-7', remoteRef: 'refs/pull/7/head' });
  });

  it('refuses what isn’t a branch name or a ref run branch may fetch', () => {
    for (const text of [
      '',
      '   ',
      '-x',
      'a..b',
      'refs/tags/v1',
      'refs/pull/0/head',
      '#0',
      'x:y',
      'a b',
      '+main',
    ])
      expect(parseRef(text)).toBeNull();
  });
});

describe('the ref field’s suggestions', () => {
  it("suggests the local branches, then origin's as origin/<branch>, most recent first as the core sent them", () => {
    expect(branchSuggestions({ local: ['feature-x', 'main'], remote: ['feature-y', 'release/2.4'] })).toEqual(
      ['feature-x', 'main', 'origin/feature-y', 'origin/release/2.4'],
    );
    expect(branchSuggestions({ local: [], remote: [] })).toEqual([]);
  });

  it('reads each suggestion back as the branch it names, so picking one plans that branch', () => {
    const shown = branchSuggestions({ local: ['main'], remote: ['feature-y'] });
    expect(shown.map(parseRef)).toEqual([
      { branch: 'main' },
      { branch: 'feature-y', remoteRef: 'refs/heads/feature-y' },
    ]);
  });

  it('leaves out a local branch the field would read as something else', () => {
    expect(
      branchSuggestions({ local: ['origin/old', 'refs/heads/x', '#12', 'ok'], remote: ['feature-y'] }),
    ).toEqual(['ok', 'origin/feature-y']);
  });
});

describe('the hand-off’s pre-fill', () => {
  it('fills the dialog from sites.runBranch’s payload and envelope, and runs nothing', () => {
    const filled = prefill(
      {
        projectId: PROJECT,
        environmentKey: 'local',
        payload: {
          branch: 'pr-128',
          remoteRef: 'refs/pull/128/head',
          pullRequest: { number: 128, author: 'ana-dev', fork: true },
        },
      },
      null,
    );
    expect(filled).toEqual({
      projectId: PROJECT,
      environmentKey: 'local',
      text: 'pr-128',
      handed: { branch: 'pr-128', remoteRef: 'refs/pull/128/head' },
      pullRequest: { number: 128, author: 'ana-dev', fork: true },
      database: 'seed',
    });
  });

  it('falls back to the window’s Project, and has nothing to run a branch of without one', () => {
    expect(prefill({ payload: { branch: 'feature-x' } }, PROJECT)).toMatchObject({
      projectId: PROJECT,
      environmentKey: null,
      handed: { branch: 'feature-x', remoteRef: null },
    });
    expect(prefill({ payload: { branch: 'feature-x' } }, null)).toBeNull();
  });

  it('keeps the hand-off’s ref and pull request while the field still shows its branch', () => {
    const handed = form('pr-128', {
      handed: { branch: 'pr-128', remoteRef: 'refs/pull/128/head' },
      pullRequest: { number: 128, author: 'ana-dev', fork: false },
    });
    expect(refOf(handed)).toEqual({ branch: 'pr-128', remoteRef: 'refs/pull/128/head' });
    expect(createRequest(handed)).toEqual({
      kind: 'create',
      projectId: PROJECT,
      environmentKey: 'local',
      branch: 'pr-128',
      remoteRef: 'refs/pull/128/head',
      database: 'seed',
      pullRequest: { number: 128, author: 'ana-dev', fork: false },
    });
    // Edited: the text is read afresh, and the pull request no longer applies.
    expect(createRequest({ ...handed, text: 'feature-x', database: 'migrate' })).toEqual({
      kind: 'create',
      projectId: PROJECT,
      environmentKey: 'local',
      branch: 'feature-x',
      database: 'migrate',
    });
  });

  it('asks no plan for a field that isn’t a branch, and none for a ref the hand-off sent that isn’t one', () => {
    expect(createRequest(form('a..b'))).toBeNull();
    expect(createRequest(form('pr-1', { handed: { branch: 'pr-1', remoteRef: 'refs/tags/v1' } }))).toBeNull();
    expect(createRequest(form('feature-x', { environmentKey: null }))).toEqual({
      kind: 'create',
      projectId: PROJECT,
      branch: 'feature-x',
      database: 'seed',
    });
  });
});

// Review Phase 2 plan §1.2 item 1: a branch the Project runs already is updated to its new head, not run twice.
describe('a branch that runs already', () => {
  const running = [
    { id: 'site-x', projectId: PROJECT, branch: { name: 'pr-7' } },
    { id: 'site-other', projectId: 'project-blog', branch: { name: 'feature-x' } },
    { id: 'site-main', projectId: PROJECT, branch: null },
  ];
  const pull = { number: 7, author: 'bob', fork: true, headSha: 'c'.repeat(40) };

  it('is updated, with the pull request the hand-off sent', () => {
    const handed = form('pr-7', {
      handed: { branch: 'pr-7', remoteRef: 'refs/pull/7/head' },
      pullRequest: pull,
    });
    expect(planRequest(handed, running)).toEqual({ kind: 'update', siteId: 'site-x', pullRequest: pull });
    expect(planRequest(form('#7'), running)).toEqual({ kind: 'update', siteId: 'site-x' });
  });

  it('is run as a new branch site when only another Project runs it, and the field decides as it always did', () => {
    expect(planRequest(form('feature-x'), running)).toMatchObject({ kind: 'create', branch: 'feature-x' });
    expect(planRequest(form('a..b'), running)).toBeNull();
  });
});

describe('the plan', () => {
  it('labels each step by its id, numbering recipe commands, and the core’s title for an id it doesn’t know', () => {
    expect(stepLabel('migrate', 'create')).toEqual({ key: 'migrate', n: null });
    expect(stepLabel('setup.2', 'create')).toEqual({ key: 'setup', n: 2 });
    expect(stepLabel('database', 'resetDatabase')).toEqual({ key: 'recreateDatabase', n: null });
    expect(stepLabel('somethingNew', 'create')).toBeNull();
    const strings: Record<string, string> = catalog.sites.branch.step;
    for (const step of BRANCH_STEPS) expect(strings[step], step).toBeTruthy();
  });

  it('shows a masked .env change with no value, and says which changes add or remove a key', () => {
    expect(envRow({ key: 'DATABASE_URL', from: null, to: null, masked: true })).toEqual({ kind: 'masked' });
    expect(
      envRow({ key: 'APP_URL', from: 'https://shop.test', to: 'http://x.localhost', masked: false }),
    ).toEqual({
      kind: 'changed',
      from: 'https://shop.test',
      to: 'http://x.localhost',
    });
    expect(envRow({ key: 'QUEUE_CONNECTION', from: null, to: 'sync', masked: false })).toEqual({
      kind: 'added',
      to: 'sync',
    });
    expect(envRow({ key: 'SESSION_DOMAIN', from: '.shop.test', to: null, masked: false })).toEqual({
      kind: 'removed',
      from: '.shop.test',
    });
  });

  it('offers copy for a database it can copy (WP 13.19d), and reads SQL in the engine’s dialect', () => {
    expect(databaseModes(null)).toEqual(['seed', 'migrate', 'empty']);
    expect(databaseModes('mysql')).toEqual(['seed', 'migrate', 'empty', 'copy']);
    expect(databaseModes('sqlite')).toEqual(['seed', 'migrate', 'empty', 'copy']);
    // A run of someone else's code would get the main database.
    expect(databaseModes('sqlite', true)).toEqual(['seed', 'migrate', 'empty']);
    // UI-6: two cards (a copy first, when there is one), the rest under More.
    expect(databaseCards(databaseModes('mysql'))).toEqual({
      cards: ['copy', 'seed'],
      more: ['migrate', 'empty'],
    });
    expect(databaseCards(databaseModes(null))).toEqual({ cards: ['seed', 'migrate'], more: ['empty'] });
    expect(sqlDialect('postgres')).toBe('postgres');
    expect(sqlDialect('pgsql')).toBe('postgres');
    expect(sqlDialect('mariadb')).toBe('mariadb');
    expect(sqlDialect('oracle')).toBe('generic');
  });

  it("tells a run of someone else's code by its pull request, or by a pull request's ref alone", () => {
    const pull = { number: 7, author: 'bob', fork: true };
    expect(planIsUntrusted(plan({ head: { ref: 'refs/pull/7/head', sha: null }, pullRequest: pull }))).toBe(
      true,
    );
    expect(planIsUntrusted(plan({ head: { ref: 'refs/pull/7/head', sha: null } }))).toBe(true);
    expect(
      planIsUntrusted(
        plan({ head: { ref: 'refs/pull/7/head', sha: null }, pullRequest: { ...pull, fork: false } }),
      ),
    ).toBe(false);
    expect(planIsUntrusted(plan())).toBe(false);
  });

  it("shows an untrusted run's APP_KEY as a new key, and its other masked rows with no value", () => {
    const appKey = { key: 'APP_KEY', from: null, to: null, masked: true };
    expect(envRow(appKey, true)).toEqual({ kind: 'generated' });
    expect(envRow(appKey)).toEqual({ kind: 'masked' });
    expect(envRow({ ...appKey, key: 'RESEND_KEY' }, true)).toEqual({ kind: 'masked' });
  });

  it('has a string for every warning, and names the fork only when it knows whose', () => {
    const strings: Record<string, string> = catalog.sites.branch.warning;
    for (const warning of BRANCH_WARNINGS) expect(strings[warning], warning).toBeTruthy();
    expect(warningKey('fork', plan({ pullRequest: { number: 7, author: 'bob', fork: true } }))).toBe('fork');
    expect(warningKey('fork', plan())).toBe('forkUnknown');
    expect(strings.forkUnknown).toBeTruthy();
    expect(warningKey('noRouter', plan())).toBe('noRouter');
    // An update keeps uncommitted changes, where a remove would delete them.
    expect(warningKey('dirtyWorktree', plan({ kind: 'remove' }))).toBe('dirtyWorktree');
    expect(warningKey('dirtyWorktree', plan({ kind: 'update' }))).toBe('dirtyWorktreeUpdate');
    expect(strings.dirtyWorktreeUpdate).toBeTruthy();
  });

  it('applies a dirty worktree’s remove only once its typed text matches', () => {
    const remove = plan({
      kind: 'remove',
      approval: { riskClass: 'destructive', rung: 'confirm', typedText: 'feature-x' },
      warnings: ['dirtyWorktree'],
    });
    expect(canApply(remove, '')).toBe(false);
    expect(canApply(remove, 'feature')).toBe(false);
    expect(canApply(remove, 'feature-x')).toBe(true);
    expect(canApply(plan(), '')).toBe(true);
    expect(canApply(null, '')).toBe(false);
  });
});

describe('progress', () => {
  const run = { runId: 'run-1', siteId: 'site-1' };

  it('starts with every step of the applied plan waiting', () => {
    expect(startRun(plan(), run)).toEqual({
      ...run,
      steps: { worktree: 'pending', migrate: 'pending', 'setup.1': 'pending', start: 'pending' },
      outcome: null,
      failed: null,
    });
  });

  it('follows each step’s state from its run’s progress events, and ignores another run’s', () => {
    let view = startRun(plan(), run);
    view = onProgress(view, { ...run, step: 'worktree', state: 'running' });
    view = onProgress(view, { ...run, step: 'worktree', state: 'done' });
    view = onProgress(view, { ...run, step: 'migrate', state: 'skipped' });
    view = onProgress(view, { runId: 'other', siteId: 'site-2', step: 'start', state: 'failed' });
    expect(view.steps).toEqual({
      worktree: 'done',
      migrate: 'skipped',
      'setup.1': 'pending',
      start: 'pending',
    });
  });

  it('names a failed step with the core’s reason', () => {
    let view = startRun(plan(), run);
    view = onProgress(view, { ...run, step: 'migrate', state: 'running' });
    view = onProgress(view, {
      ...run,
      step: 'migrate',
      state: 'failed',
      detail: 'migrate exited with code 1',
    });
    view = onFinished(view, { ...run, outcome: 'failed', step: 'migrate' });
    expect(view.outcome).toBe('failed');
    expect(view.failed).toEqual({ step: 'migrate', detail: 'migrate exited with code 1' });
    expect(view.steps['migrate']).toBe('failed');
  });

  it('marks the step a cancel stopped, leaving the ones after it waiting', () => {
    let view = startRun(plan(), run);
    view = onProgress(view, { ...run, step: 'worktree', state: 'done' });
    view = onProgress(view, { ...run, step: 'migrate', state: 'running' });
    view = onFinished(view, { ...run, outcome: 'cancelled', step: 'migrate' });
    expect(view).toMatchObject({
      outcome: 'cancelled',
      failed: null,
      steps: { worktree: 'done', migrate: 'cancelled', 'setup.1': 'pending', start: 'pending' },
    });
  });

  it('finishes ok, and ignores another run’s outcome', () => {
    const view = startRun(plan(), run);
    expect(onFinished(view, { runId: 'other', siteId: 'x', outcome: 'failed', step: 'start' })).toBe(view);
    expect(onFinished(view, { ...run, outcome: 'ok' })).toMatchObject({ outcome: 'ok', failed: null });
  });
});
