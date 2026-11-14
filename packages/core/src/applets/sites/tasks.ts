import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { suiteError, type PackageManager, type SiteCheckAction } from '@suite/contracts';

import { errnoCode } from '#core/files/errors';
import { readTextNoFollow } from '#core/files/read';
import type { LaunchPlan } from './supervisor';
import { commandPlan, type SiteContext } from './view';

// Local sites design §10.4 (SITES-13): the health ladder's fixes. composer install and the lockfile's frozen install
// run as task processes beside the site's (`task-vendor`, `task-packages`): supervisor slots that run once and are
// never restarted, with {brand}-built argv and the site's PHP and Node first on PATH, followed in the Logs tab like any
// process. `.env` is created from `.env.example` only when there is none: {brand} never overwrites or writes through
// the user's `.env`.

/** The frozen install of each package manager, and the lockfile it installs from (also a branch run's, §9.1). */
export const FROZEN_INSTALL: Readonly<Record<PackageManager, { lockfile: string; argv: string[] }>> = {
  npm: { lockfile: 'package-lock.json', argv: ['ci'] },
  pnpm: { lockfile: 'pnpm-lock.yaml', argv: ['install', '--frozen-lockfile'] },
  yarn: { lockfile: 'yarn.lock', argv: ['install', '--immutable'] },
  bun: { lockfile: 'bun.lock', argv: ['install', '--frozen-lockfile'] },
};

/** Composer run by the site's own PHP: a container tool's shim on PATH would ignore it (view.ts `{composer}`). */
export const COMPOSER_INSTALL = ['{php}', '{composer}', 'install', '--no-interaction'];

const TASK_KEYS = { composerInstall: 'task-vendor', packagesInstall: 'task-packages' } as const;

/** prepareEnv's task (Phase 3 plan §3.6, Q15): key:generate on the `.env` prepareEnv just created. */
export const ENV_TASK = 'task-env';
export const KEY_GENERATE = ['{php}', 'artisan', 'key:generate', '--force', '--no-interaction'];
type TaskAction = keyof typeof TASK_KEYS;

/** The task process an action runs as. */
export const taskKeyOf = (action: TaskAction): string => TASK_KEYS[action];

/** The command a fix task runs, refused (INVALID_INPUT) when the site has nothing for it to install. */
function taskArgv(context: SiteContext, key: string): string[] {
  const { record, facts } = context;
  switch (key) {
    case TASK_KEYS.composerInstall:
      if (facts.kind !== 'laravel' && facts.kind !== 'php')
        throw suiteError(
          'INVALID_INPUT',
          `${record.name} is no PHP project: there is nothing for composer to install`,
        );
      return COMPOSER_INSTALL;
    case TASK_KEYS.packagesInstall:
      if (context.node === null)
        throw suiteError('INVALID_INPUT', `${record.name} runs no Node: there are no packages to install`);
      if (facts.packageManager === null)
        throw suiteError('INVALID_INPUT', `${record.name} has no lockfile to install its packages from`);
      return ['{pm}', ...FROZEN_INSTALL[facts.packageManager].argv];
    case ENV_TASK:
      if (facts.kind !== 'laravel')
        throw suiteError('INVALID_INPUT', `${record.name} is no Laravel app: there is no key to generate`);
      return KEY_GENERATE;
    default:
      throw suiteError('NOT_FOUND', `${record.name} has no task ${key}`);
  }
}

/** How a fix task launches: once, in the site folder, taking no port. */
export function taskPlan(context: SiteContext, key: string, platform: NodeJS.Platform): LaunchPlan {
  return {
    ...commandPlan(context, taskArgv(context, key), platform, true),
    env: {},
    cwd: context.record.rootPath,
    preferredPort: null,
    readiness: 'spawned',
    readyWithinMs: 0,
  };
}

/** Whether sites.fixCheck runs `action` as a task (the others are the core's own writes). */
export const isTaskAction = (action: SiteCheckAction): action is TaskAction =>
  Object.hasOwn(TASK_KEYS, action);

/** What the box says a fix task runs: an install runs the project's own scripts too, so the box says so. */
export function taskSummary(action: TaskAction, name: string, packageManager: PackageManager | null): string {
  if (action === 'composerInstall')
    return `Run composer install in ${name}. It also runs the scripts in the project’s composer.json.`;
  const command =
    packageManager === null
      ? ''
      : ` with ${[packageManager, ...FROZEN_INSTALL[packageManager].argv].join(' ')}`;
  return `Install the packages of ${name}${command}. It also runs the install scripts of the project and its packages.`;
}

const EXAMPLE_MAX_BYTES = 1024 * 1024;

/** Whether `file` is a regular file as lstat sees it: never a link, which Windows would follow when opening it. */
const regularFile = (file: string): Promise<boolean> =>
  lstat(file).then(
    (info) => info.isFile(),
    () => false,
  );

/**
 * `.env` from `.env.example` (§10.4 `copyEnvExample`): the example read without following a link out of the folder
 * (refused by lstat first, since Windows has no O_NOFOLLOW), `.env` created exclusively (O_EXCL also refuses a link
 * there, dangling or not) and user-only. Never overwrites.
 */
export async function copyEnvExample(root: string): Promise<void> {
  const file = path.join(root, '.env.example');
  const example = (await regularFile(file)) ? await readTextNoFollow(file, EXAMPLE_MAX_BYTES) : null;
  if (example === null)
    throw suiteError('INVALID_INPUT', 'There is no .env.example in the site folder to copy', {
      hint: 'A .env.example must be a regular file of at most 1 MB, not a link.',
    });
  let handle: FileHandle;
  try {
    handle = await open(
      path.join(root, '.env'),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
  } catch (error) {
    if (errnoCode(error) === 'EEXIST' || errnoCode(error) === 'ELOOP')
      throw suiteError('INVALID_INPUT', 'The site has a .env already: nothing is overwritten', {
        data: { reason: 'envExists' },
      });
    throw suiteError('IO_ERROR', `Creating .env failed (${errnoCode(error) ?? 'unknown error'})`);
  }
  try {
    await handle.writeFile(example);
  } finally {
    await handle.close();
  }
}

/**
 * prepareEnv (Phase 3 plan §3.6, Q15): `.env` from `.env.example` as copyEnvExample makes it, then `keyGenerate`, but
 * only when this call created the file. With a `.env` already there (or one that appears meanwhile), nothing is
 * copied and nothing runs.
 */
export async function prepareEnv(
  root: string,
  keyGenerate: () => Promise<void>,
): Promise<'created' | 'exists'> {
  const present = await lstat(path.join(root, '.env')).then(
    () => true,
    () => false,
  );
  if (present) return 'exists';
  try {
    await copyEnvExample(root);
  } catch (error) {
    if ((error as { data?: { reason?: string } }).data?.reason === 'envExists') return 'exists';
    throw error;
  }
  await keyGenerate();
  return 'created';
}
