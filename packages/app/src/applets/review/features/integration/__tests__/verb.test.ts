import { suiteError, type PullSummary, type RepoRef } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { pullText, testVerb, verbTarget } from '../composables/verb';

// Review Phase 2 plan §3.8 (PR 12, REVIEW-17): the palette verb "test". "test pr 128", "test #128", "test 128" and a
// pull request's link go to review.testPullRequest with the Project; "test feature/refunds" finds the Project
// repository's open pull request from that branch, the newest of several with a toast naming the others; a Project
// without a repository says so. The verb only opens the panel, as the hand-off does.

const SHOP: RepoRef = { host: 'github.com', owner: 'acme', name: 'shop' };
const PROJECT = 'project-shop';

function pull(number: number, headRef: string, updatedAt: string): PullSummary {
  return {
    repository: SHOP,
    number,
    title: `Pull ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`,
    author: { login: 'bob', association: 'CONTRIBUTOR' },
    headRef,
    headSha: 'a'.repeat(40),
    baseRef: 'main',
    fork: number !== 128,
    draft: false,
    updatedAt,
    reviewRequestedFromMe: false,
    mine: false,
    lastSession: null,
  };
}

/** A feature context with the calls the verb makes, recording what it ran and showed. */
function stub(options: { repository?: RepoRef | null; pulls?: PullSummary[] } = {}) {
  const executed: { id: string; args: unknown }[] = [];
  const toasts: { kind: string; title: string; description?: string }[] = [];
  const resolve = vi.fn(() =>
    options.repository === null
      ? Promise.reject(suiteError('NOT_FOUND', 'This Project has no repository on a code host'))
      : Promise.resolve({
          repository: options.repository ?? SHOP,
          accountId: 'acc',
          defaultBranch: 'main',
          canPush: true,
        }),
  );
  const list = vi.fn(() => Promise.resolve(options.pulls ?? []));
  const ctx = {
    core: { review: { repositories: { resolve }, pulls: { list } } },
    commands: {
      execute: vi.fn((id: string, args?: unknown) => {
        executed.push({ id, args });
        return Promise.resolve();
      }),
    },
    toasts: { show: (toast: { kind: string; title: string; description?: string }) => toasts.push(toast) },
    i18n: {
      t: (key: string, params?: Record<string, unknown>) =>
        params ? `${key} ${JSON.stringify(params)}` : key,
    },
  } as unknown as FeatureContext;
  return { ctx, executed, toasts, resolve, list };
}

const args = (query?: string) => ({
  projectId: PROJECT,
  environmentKey: 'local',
  payload: {},
  ...(query === undefined ? {} : { query }),
});

describe('what "test <argument>" names', () => {
  it('reads a number, #n, "pr n", a link and owner/name#n as a pull request', () => {
    expect(verbTarget('128')).toEqual({ kind: 'pull', text: '128', repository: null, number: 128 });
    expect(verbTarget('#128')).toEqual({ kind: 'pull', text: '#128', repository: null, number: 128 });
    expect(verbTarget('pr 128')).toEqual({ kind: 'pull', text: '128', repository: null, number: 128 });
    expect(verbTarget('  PR #128 ')).toEqual({ kind: 'pull', text: '#128', repository: null, number: 128 });
    expect(verbTarget('https://github.com/acme/shop/pull/12')).toMatchObject({
      kind: 'pull',
      repository: SHOP,
      number: 12,
    });
    expect(verbTarget('acme/docs#12')).toMatchObject({
      kind: 'pull',
      repository: { host: 'github.com', owner: 'acme', name: 'docs' },
      number: 12,
    });
  });

  it('reads a branch name as a branch, and anything else as neither', () => {
    expect(verbTarget('feature/refunds')).toEqual({ kind: 'branch', name: 'feature/refunds' });
    expect(verbTarget('bad..name')).toEqual({ kind: 'invalid' });
    expect(verbTarget('two words')).toEqual({ kind: 'invalid' });
    expect(verbTarget('   ')).toEqual({ kind: 'none' });
  });

  it('writes a pull request as host/owner/name#n, which names its host', () => {
    expect(pullText({ host: 'git.acme.dev', owner: 'acme', name: 'shop' }, 5)).toBe(
      'git.acme.dev/acme/shop#5',
    );
  });
});

describe('the test verb', () => {
  it('opens a number in the Project’s repository', async () => {
    const { ctx, executed, resolve } = stub();
    await testVerb(ctx, args('pr 128'));
    expect(resolve).toHaveBeenCalledWith({ projectId: PROJECT });
    expect(executed).toEqual([
      {
        id: 'review.testPullRequest',
        args: { projectId: PROJECT, environmentKey: 'local', payload: { pr: 'github.com/acme/shop#128' } },
      },
    ]);
  });

  it('opens a link as it is, without asking for the Project’s repository', async () => {
    const { ctx, executed, resolve } = stub();
    await testVerb(ctx, args('https://github.com/acme/docs/pull/12'));
    expect(resolve).not.toHaveBeenCalled();
    expect(executed).toEqual([
      {
        id: 'review.testPullRequest',
        args: {
          projectId: PROJECT,
          environmentKey: 'local',
          payload: { pr: 'https://github.com/acme/docs/pull/12' },
        },
      },
    ]);
  });

  it('opens the open pull request from a branch', async () => {
    const { ctx, executed, toasts, list } = stub({
      pulls: [
        pull(128, 'feature/refunds', '2026-10-24T09:00:00Z'),
        pull(131, 'fix/vat', '2026-10-24T10:00:00Z'),
      ],
    });
    await testVerb(ctx, args('feature/refunds'));
    expect(list).toHaveBeenCalledWith({ repository: SHOP, filter: 'all' });
    expect(executed.map((e) => e.args)).toEqual([
      { projectId: PROJECT, environmentKey: 'local', payload: { pr: 'github.com/acme/shop#128' } },
    ]);
    expect(toasts).toEqual([]);
  });

  it('opens the newest of several, with a toast naming the others', async () => {
    const { ctx, executed, toasts } = stub({
      pulls: [
        pull(140, 'feature/refunds', '2026-10-23T09:00:00Z'),
        pull(150, 'feature/refunds', '2026-10-24T09:00:00Z'),
        pull(145, 'feature/refunds', '2026-10-22T09:00:00Z'),
      ],
    });
    await testVerb(ctx, args('feature/refunds'));
    expect(executed.map((e) => (e.args as { payload: { pr: string } }).payload.pr)).toEqual([
      'github.com/acme/shop#150',
    ]);
    expect(toasts).toEqual([
      {
        kind: 'info',
        title: `review.verb.others ${JSON.stringify({ branch: 'feature/refunds', number: 150, others: '#140, #145' })}`,
      },
    ]);
  });

  it('says so when no open pull request comes from the branch, and opens nothing', async () => {
    const { ctx, executed, toasts } = stub({ pulls: [pull(131, 'fix/vat', '2026-10-24T10:00:00Z')] });
    await testVerb(ctx, args('feature/gone'));
    expect(executed).toEqual([]);
    expect(toasts).toEqual([
      { kind: 'info', title: `review.verb.noPull ${JSON.stringify({ branch: 'feature/gone' })}` },
    ]);
  });

  it('says so when the Project has no repository, and opens nothing', async () => {
    const { ctx, executed, toasts } = stub({ repository: null });
    await testVerb(ctx, args('128'));
    expect(executed).toEqual([]);
    expect(toasts).toEqual([
      {
        kind: 'error',
        title: 'review.verb.noRepository',
        description: 'This Project has no repository on a code host',
      },
    ]);
  });

  it('says what it reads for text that is neither, and opens nothing', async () => {
    const { ctx, executed, toasts } = stub();
    await testVerb(ctx, args('bad..name'));
    expect(executed).toEqual([]);
    expect(toasts).toEqual([{ kind: 'error', title: 'review.verb.notAPullRequest' }]);
  });

  it('shows the applet with no argument', async () => {
    const { ctx, executed } = stub();
    await testVerb(ctx, args());
    expect(executed).toEqual([{ id: 'app.switchApplet', args: { appletId: 'review' } }]);
  });
});
