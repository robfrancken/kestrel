import { isRefName, parsePullText, repoSlug, toSuiteError, type RepoRef } from '@suite/contracts';

import type { FeatureContext, HandoffArgs } from '#app/shell/types';

// The palette verb "test" (review Phase 2 plan §3.8, REVIEW-17). It reads the argument as a pull request (its number,
// `#n`, `pr n`, its link or `owner/name#n`) or a branch, and hands the pull request to review.testPullRequest with the
// window's Project, which opens its panel and starts nothing. A branch is the Project repository's open pull request
// from it, the newest of several (forks) with a toast naming the others. The verb itself only reads.

export type VerbArgs = HandoffArgs<unknown> & { query?: string };

/** What "test <argument>" names. */
export type VerbTarget =
  | { kind: 'pull'; text: string; repository: RepoRef | null; number: number }
  | { kind: 'branch'; name: string }
  | { kind: 'none' }
  | { kind: 'invalid' };

export function verbTarget(argument: string): VerbTarget {
  const text = argument.trim().replace(/^pr\s+/i, '');
  if (text === '') return { kind: 'none' };
  const pull = parsePullText(text);
  if (pull !== null) return { kind: 'pull', text, ...pull };
  return isRefName(text) ? { kind: 'branch', name: text } : { kind: 'invalid' };
}

/** A pull request as review.testPullRequest reads it, naming its host: `host/owner/name#n`. */
export const pullText = (repository: RepoRef, number: number): string =>
  `${repository.host}/${repoSlug(repository)}#${number}`;

/** The Project's repository, or null after a toast saying why there is none. */
async function projectRepository(
  ctx: FeatureContext,
  projectId: string | undefined,
): Promise<RepoRef | null> {
  let why: { description: string } | null = null;
  if (projectId !== undefined) {
    try {
      return (await ctx.core.review.repositories.resolve({ projectId })).repository;
    } catch (error) {
      why = { description: toSuiteError(error).message };
    }
  }
  ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('review.verb.noRepository'), ...why });
  return null;
}

/** The newest open pull request whose head is `branch`, and how many others are, or null after a toast. */
async function pullFromBranch(
  ctx: FeatureContext,
  repository: RepoRef,
  branch: string,
): Promise<number | null> {
  const pulls = (await ctx.core.review.pulls.list({ repository, filter: 'all' }))
    .filter((pull) => pull.headRef === branch)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const [newest, ...others] = pulls;
  if (newest === undefined) {
    ctx.toasts.show({ kind: 'info', title: ctx.i18n.t('review.verb.noPull', { branch }) });
    return null;
  }
  if (others.length > 0)
    ctx.toasts.show({
      kind: 'info',
      title: ctx.i18n.t('review.verb.others', {
        branch,
        number: newest.number,
        others: others.map((pull) => `#${pull.number}`).join(', '),
      }),
    });
  return newest.number;
}

export async function testVerb(ctx: FeatureContext, args: VerbArgs): Promise<void> {
  const target = verbTarget(args.query ?? '');
  if (target.kind === 'none') {
    await ctx.commands.execute('app.switchApplet', { appletId: 'review' });
    return;
  }
  if (target.kind === 'invalid') {
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('review.verb.notAPullRequest') });
    return;
  }
  const test = (pr: string): Promise<unknown> =>
    ctx.commands.execute('review.testPullRequest', {
      projectId: args.projectId,
      environmentKey: args.environmentKey,
      payload: { pr },
    });
  if (target.kind === 'pull' && target.repository !== null) {
    await test(target.text);
    return;
  }
  const repository = await projectRepository(ctx, args.projectId);
  if (repository === null) return;
  const number = target.kind === 'pull' ? target.number : await pullFromBranch(ctx, repository, target.name);
  if (number !== null) await test(pullText(repository, number));
}
