import { brand } from '@suite/brand';
import type { DeployStrategy } from '@suite/contracts';

import { shellQuote } from '#core/util/shell-quote';
import type { StageName } from './types';

// The server layout (deploy applet design §3.3, D13): releases/, shared/ and `current` in the environment's path, and
// {applet.deploy}'s own files in a metadata folder named after the brand's executable, fixed at the first public
// release.

/** The strategy a stage belongs to: `script` is the script strategy's only stage; the others are the releases'. */
export function stageStrategy(stage: StageName): DeployStrategy {
  return stage === 'script' ? 'script' : 'releases';
}

/** The other strategy: a deploy with either one waits while the other's lock at the same path is held (§3.7). */
export function otherStrategy(strategy: DeployStrategy): DeployStrategy {
  return strategy === 'script' ? 'releases' : 'script';
}

/**
 * The script strategy's checkout's git folder. Only a plain clone's `.git` folder holds the metadata folder: the stage
 * never creates one, and the `layout` check fails a linked worktree's or a submodule's `.git` file, a `.git` that is a
 * link (which could lead the folder anywhere), and a folder inside a bigger clone (a monorepo's app).
 *
 * The folder comes from the path alone, never from the server: the core needs the run folder before anything runs
 * there and again when it re-attaches from a stored run, which records only the path, and `rm -rf "$M/lock"` acts on
 * it. A clone's top folder found on the server (`git rev-parse --show-toplevel`) would be server output to trust, and
 * every app in that clone would share one lock and one history, which needs its own design.
 */
export function deployGitDir(path: string): string {
  return `${path}/.git`;
}

/** Why a script's path must be a git clone's top folder, for the runner's refusal and the `layout` check's hints. */
export const SCRIPT_NEEDS_A_CLONE =
  'The script strategy runs at the top of a git clone and keeps its lock and logs in the clone’s own .git folder';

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

/** Where the live release runs: `current` for releases, the checkout itself for the script strategy. */
export function deployLivePath(path: string, strategy: DeployStrategy): string {
  return strategy === 'script' ? path : `${path}/current`;
}

/** The app's `.env` (deploy Phase 2 plan §3.6): `shared/.env` for releases, the checkout's own for the script strategy. */
export function deployEnvFile(path: string, strategy: DeployStrategy): string {
  return strategy === 'script' ? `${path}/.env` : `${path}/shared/.env`;
}

/** The deploy key made on the server (§3.6): its private half never leaves this file, and no script reads it. */
export function deployKeyFile(metaDir: string): string {
  return `${metaDir}/deploy_key`;
}

/**
 * git's ssh command once the deploy key exists: only that key, and never a prompt. git runs it through the shell, so
 * the key's path is quoted inside it.
 */
export function deployKeySsh(keyFile: string): string {
  return `ssh -i ${shellQuote(keyFile)} -o IdentitiesOnly=yes -o BatchMode=yes`;
}

/** Where a run's scripts, log, pid and status files live on the server. */
export function deployRunDir(path: string, strategy: DeployStrategy, deployId: string): string {
  return `${deployMetaDir(path, strategy)}/runs/${deployId}`;
}

/** How many run folders prune keeps (§3.4). */
export const RUN_FOLDERS_KEPT = 20;

/** A prepared deploy's lock is abandoned after this long without an approval (§3.6). */
export const ABANDONED_AFTER_MINUTES = 30;
