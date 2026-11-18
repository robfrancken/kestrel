import {
  toSuiteError,
  type DeployPending,
  type DeployPendingCommit,
  type DeployTarget,
} from '@suite/contracts';

import { reasonOf } from './context';
import { useServerRead, type ServerRead } from './releases';

// What waits to go out to an environment (deploy.pending, contracts §5.be; UI design pass, board OrbEnv): the commits on
// its branch in this machine's copy of the Project, from the Server's live release to the branch head, each with the
// migrations it adds. Read as Releases is, and again when one of its runs ends. The script strategy keeps no releases,
// so it has nothing to list.

/** The quiet line in place of the list, as an i18n key (`{branch}`, `{sha}`); null over a list of commits. */
export function pendingNote(pending: DeployPending): string | null {
  if (pending.status === 'noBranch') return 'deploy.pending.noBranch';
  if (pending.status === 'liveUnknown')
    return pending.live?.sha ? 'deploy.pending.notPulled' : 'deploy.pending.noLiveCommit';
  return pending.commits.length === 0 ? 'deploy.pending.nothing' : null;
}

/**
 * How many commits the environment is behind its branch (Home's row), counting those past the list; null when the
 * list can't say: no branch, no live commit on it, or nothing live yet.
 */
export function commitsBehind(pending: DeployPending): number | null {
  if (pending.status !== 'listed' || pending.live === null) return null;
  return pending.commits.length + pending.moreCommits;
}

/** A commit's migrations that can delete data: the first one's name and how many; null without one. */
export function destructiveMigrations(commit: DeployPendingCommit): { name: string; n: number } | null {
  const flagged = commit.migrations.filter((migration) => migration.destructive);
  return flagged[0] ? { name: flagged[0].name, n: flagged.length } : null;
}

export const usePending = (
  projectId: () => string | null,
  target: () => DeployTarget,
): ServerRead<DeployPending> =>
  useServerRead(projectId, target, (core, params) =>
    core.deploy.pending(params).catch((error: unknown) => {
      if (reasonOf(toSuiteError(error)) === 'noReleases') return null;
      throw error;
    }),
  );
