import { parseRepoText, suiteError } from '@suite/contracts';

import { accountById, accountFor } from '#mock-core/runtime/accounts';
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
    const account = accountFor(mock, 'github', repository.host);
    if (account === null) return { repository, accountId: null, defaultBranch: null, canPush: null };
    const found = repo(mock, repository);
    return { repository, accountId: account.id, defaultBranch: found.defaultBranch, canPush: found.canPush };
  },

  'review.repositories.list': ({ accountId }, { mock }) => ({
    items: accountById(mock, accountId).auth === 'token' ? [] : installedRepos(mock),
    truncated: false,
  }),
});
