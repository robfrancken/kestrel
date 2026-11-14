import { defaultKindOf, parseRepoText, suiteError, type BoundedList, type RepoRef } from '@suite/contracts';

import { readProjectFile } from '#core/projects/file';
import { accountFor, type ReviewDeps } from './deps';

// Review design §2.1 item 3 and §3.3: a Project's repository is its project file's `review.repository`, else its git
// remote (`gitRemote`, any form parseRepoText reads: scp-style and ssh:// remotes, https URLs, Enterprise and ghe.com
// hosts); or one typed as owner/name or a URL. Without an account for its host, nothing is asked of GitHub.

export interface Repositories {
  resolve(
    params: { projectId?: string; text?: string },
    signal: AbortSignal,
  ): Promise<{
    repository: RepoRef;
    accountId: string | null;
    defaultBranch: string | null;
    canPush: boolean | null;
  }>;
  list(accountId: string, signal: AbortSignal): Promise<BoundedList<RepoRef>>;
}

/** The Project's `review.repository` (from the file, else its last good copy), else its git remote. */
export async function projectRepositoryText(deps: ReviewDeps, projectId: string): Promise<string | null> {
  const record = deps.store.projects.get(projectId);
  if (!record) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  const read = await readProjectFile(record.rootPath);
  const file = read.state === 'ok' ? read.file : record.data.lastGoodFile;
  const section = file?.['review'] as { repository?: unknown } | undefined;
  return typeof section?.repository === 'string' ? section.repository : record.data.detected.gitRemote;
}

export function createRepositories(deps: ReviewDeps): Repositories {
  return {
    async resolve({ projectId, text }, signal) {
      const named = projectId === undefined ? (text ?? null) : await projectRepositoryText(deps, projectId);
      if (named === null) throw suiteError('NOT_FOUND', 'This Project has no repository on a code host');
      // A host's kind is its account's (a self-managed GitLab reads `group/sub/name`), else gitlab.com's or GitHub's.
      const repository = parseRepoText(
        named,
        undefined,
        (host) => accountFor(deps.accounts, host)?.kind ?? defaultKindOf(host),
      );
      if (repository === null)
        throw suiteError('INVALID_INPUT', 'That names no repository', { data: { reason: 'notARepository' } });
      const account = accountFor(deps.accounts, repository.host);
      if (!account) return { repository, accountId: null, defaultBranch: null, canPush: null };
      const api = deps.hosting(account.kind);
      const { defaultBranch, canPush } = await api.repository(account.id, repository, signal);
      return { repository, accountId: account.id, defaultBranch, canPush };
    },

    async list(accountId, signal) {
      const account = deps.accounts.list().find((candidate) => candidate.id === accountId);
      if (!account) throw suiteError('NOT_FOUND', `Account ${accountId} not found`);
      return deps.hosting(account.kind).installedRepositories(account.id, account.host, signal);
    },
  };
}
