import { parseRepoText, suiteError } from '@suite/contracts';

import { accountById, accountFor } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import { projectFileAt, projectRecord } from '#mock-core/runtime/projects';
import { installedRepos, repo } from '../github';

// Choosing a repository (review design §2.1 item 3): a Project's `review.repository`, else its git remote; or text.

export default defineMockHandlers({
  'review.repositories.resolve': ({ projectId, text }, { mock }) => {
    let source = text;
    if (projectId !== undefined) {
      const record = projectRecord(mock, projectId);
      const file = projectFileAt(mock, record.rootPath);
      const section =
        file.state === 'ok' ? (file.file['review'] as { repository?: unknown } | undefined) : undefined;
      source =
        typeof section?.repository === 'string'
          ? section.repository
          : (record.detected.gitRemote ?? undefined);
      if (source === undefined)
        throw suiteError('NOT_FOUND', 'This Project has no repository on a code host');
    }
    const repository = parseRepoText(source!);
    if (repository === null)
      throw suiteError('INVALID_INPUT', `${source} names no repository`, {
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
