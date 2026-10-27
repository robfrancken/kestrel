import { parseRepoText, suiteError } from '@suite/contracts';

import { accountById, accountForHost } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import { installedRepos, projectRepository, repo } from '../github';

// Choosing a repository (review design §2.1 item 3): a Project's `review.repository`, else its git remote; or text.

export default defineMockHandlers({
  'review.repositories.resolve': ({ projectId, text }, { mock }) => {
    const repository = projectId !== undefined ? projectRepository(mock, projectId) : parseRepoText(text!);
    if (repository === null)
      throw suiteError('INVALID_INPUT', `${text} names no repository`, {
        data: { reason: 'notARepository' },
      });
    const account = accountForHost(mock, repository.host);
    if (account === null) return { repository, accountId: null, defaultBranch: null, canPush: null };
    const found = repo(mock, repository);
    return { repository, accountId: account.id, defaultBranch: found.defaultBranch, canPush: found.canPush };
  },

  // A GitHub token reaches no installations; GitLab lists the projects the user is a member of (Phase 3 plan §3.3.6).
  'review.repositories.list': ({ accountId }, { mock }) => {
    const account = accountById(mock, accountId);
    return {
      items: account.kind === 'github' && account.auth === 'token' ? [] : installedRepos(mock, account.host),
      truncated: false,
    };
  },
});
