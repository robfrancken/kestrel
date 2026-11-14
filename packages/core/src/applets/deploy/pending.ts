import {
  DEPLOY_PENDING_MIGRATIONS_MAX,
  isSuiteError,
  type DeployPending,
  type DeployPendingMigration,
} from '@suite/contracts';

import type { AddedFile, LocalSource } from './upload';

// deploy.pending (UI-8): what waits to go out to an environment. The commits come from the Project folder's repository
// on this machine, as an upload lists them: from the Server's live release to the environment's branch. Each commit's
// migrations are the PHP files it adds to Laravel's folder, and one is `destructive` when its `up()` drops, renames or
// changes a table or column, or runs SQL that deletes. That is a static read, a hint for the list: the deploy's own
// preview on the Server is what its plan warns on. Nothing here runs a recipe line or writes anything.

/** Where a Laravel app keeps its migrations, from the Project folder. */
export const LARAVEL_MIGRATIONS = 'database/migrations';

/** Schema builder calls and SQL that lose data or rewrite it: drops, renames, a changed column, deletes. */
const DESTRUCTIVE: readonly RegExp[] = [
  /\bSchema::(?:drop|dropIfExists|dropColumns|rename|dropAllTables|dropAllViews)\s*\(/,
  /->\s*(?:drop|dropIfExists|dropColumn|dropColumns|renameColumn|rename|dropSoftDeletes|dropSoftDeletesTz|dropTimestamps|dropTimestampsTz|dropRememberToken|dropMorphs|dropNullableMorphs|dropConstrainedForeignId|dropConstrainedForeignIdFor|truncate|delete)\s*\(/,
  /->\s*change\s*\(\s*\)/,
  /\b(?:DROP\s+(?:TABLE|COLUMN|DATABASE|SCHEMA|VIEW)|TRUNCATE|DELETE\s+FROM|RENAME\s+(?:TABLE|COLUMN|TO))\b/i,
];

/** The text of a migration's `up()`: from it to `down()`, or to the end, without comments. */
function upOf(source: string): string {
  const uncommented = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])(?:\/\/|#(?!\[)).*$/gm, '$1');
  const up = uncommented.search(/\bfunction\s+up\s*\(/);
  if (up === -1) return uncommented;
  const down = uncommented.slice(up).search(/\bfunction\s+down\s*\(/);
  return down === -1 ? uncommented.slice(up) : uncommented.slice(up, up + down);
}

/** Whether a migration's `up()` drops, renames or changes a table or column, or deletes rows. */
export function destructiveMigration(source: string): boolean {
  const up = upOf(source);
  return DESTRUCTIVE.some((pattern) => pattern.test(up));
}

/** A commit's added PHP files as its migrations, in file-name order, by name without `.php`. */
function migrationsOf(added: readonly AddedFile[]): DeployPendingMigration[] {
  return added
    .filter((file) => file.path.endsWith('.php'))
    .map((file) => ({
      name: file.path.slice(file.path.lastIndexOf('/') + 1, -'.php'.length),
      text: file.text,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, DEPLOY_PENDING_MIGRATIONS_MAX)
    .map(({ name, text }) => ({ name, destructive: destructiveMigration(text) }));
}

/**
 * What waits on `branch` in `source`'s repository after `live`, the Server's live release. `migrates`: the recipe runs
 * migrations, so they are listed; a recipe without a migrate step lists none, as its plan previews none.
 */
export async function pendingCommits(
  source: Pick<LocalSource, 'resolve' | 'unreleased'>,
  branch: string,
  live: DeployPending['live'],
  migrates: boolean,
): Promise<DeployPending> {
  const none = { branch, live, commits: [], moreCommits: 0 };
  let head: string;
  try {
    head = await source.resolve(branch);
  } catch (error) {
    if (isSuiteError(error) && error.code === 'NOT_FOUND') return { ...none, status: 'noBranch' };
    throw error;
  }
  const found =
    live?.sha === null
      ? null
      : await source.unreleased(head, live?.sha ?? null, migrates ? LARAVEL_MIGRATIONS : null);
  if (found === null) return { ...none, status: 'liveUnknown' };
  return {
    branch,
    status: 'listed',
    live,
    commits: found.commits.map(({ added, ...commit }) => ({ ...commit, migrations: migrationsOf(added) })),
    moreCommits: found.more,
  };
}
