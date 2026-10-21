import { brand } from '@suite/brand';
import type { DeployStrategy } from '@suite/contracts';

import type { StageName } from './types';

// The server layout (deploy applet design §3.3, D13): releases/, shared/ and `current` in the environment's path, and
// {applet.deploy}'s own files in a metadata folder named after the brand's executable, fixed at the first public
// release.

/** The strategy a stage belongs to: `script` is the script strategy's only stage; the others are the releases'. */
export function stageStrategy(stage: StageName): DeployStrategy {
  return stage === 'script' ? 'script' : 'releases';
}

/**
 * The script strategy's checkout's git folder. Only a plain clone's `.git` folder holds the metadata folder: the stage
 * never creates one, and a linked worktree's or a submodule's `.git` file fails the `layout` check.
 */
export function deployGitDir(path: string): string {
  return `${path}/.git`;
}

/** Why a script's path must be a git clone, for the runner's refusal and the `layout` check's hint. */
export const SCRIPT_NEEDS_A_CLONE =
  'The script strategy runs in a git clone and keeps its lock and logs in the clone’s .git folder';

/**
 * The lock, runs, release metadata, the bare mirror and the team's history: `<path>/.<executableName>`. For the
 * `script` strategy, `path` is the user's git checkout, so the folder goes in its git folder,
 * `<path>/.git/.<executableName>`, out of the working tree: git status, git clean and commits never see it, and it never
 * meets the `.<executableName>/` folder a repository commits for its project file.
 */
export function deployMetaDir(path: string, strategy: DeployStrategy): string {
  const parent = strategy === 'script' ? deployGitDir(path) : path;
  return `${parent}/.${brand.executableName}`;
}

/** Where a run's scripts, log, pid and status files live on the server. */
export function deployRunDir(path: string, strategy: DeployStrategy, deployId: string): string {
  return `${deployMetaDir(path, strategy)}/runs/${deployId}`;
}

/** How many run folders prune keeps (§3.4). */
export const RUN_FOLDERS_KEPT = 20;

/** A prepared deploy's lock is abandoned after this long without an approval (§3.6). */
export const ABANDONED_AFTER_MINUTES = 30;
