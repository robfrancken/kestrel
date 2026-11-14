import { brand } from '@suite/brand';
import { DeployCronCommandSchema, DeployWorkerCommandSchema } from '@suite/contracts';

import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import type { LinkedEnvironment } from '../area';
import { checkedAppUser, deployPath, managedName, unsafeValue } from '../templates';

// How a site's long-running and scheduled processes run (deploy Phase 2 plan §3.4, §4.2), for the workers and cron
// areas: as the app's user, in `current` (the script strategy's checkout itself), with the recipe's PHP version first
// on PATH when it names one. Their command lines are the user's own, approved in main's box with the recipe (Q9); the
// checks here keep each file's format from reading something else into them.

const exe = brand.executableName;

/** Line breaks Supervisor and cron don't split on, though a person reading the file would see two lines. */
const LINE_BREAKS = /[\u0085\u2028\u2029]/;

export interface ProcessContext {
  /** `<exe>-<slug>`. */
  name: string;
  slug: string;
  /** Where the processes run. */
  directory: string;
  user: string;
  /** The recipe names a PHP version: `<meta>/bin` holds its `php`. */
  php: boolean;
  binPath: string;
}

/** The folder the environment's app runs in: its live release, or the deploy path itself for the script strategy. */
export function appDirectory(environment: LinkedEnvironment): string {
  const path = deployPath(environment.settings.path);
  return environment.section.recipe.strategy === 'script' ? path : `${path}/current`;
}

export function processContext(environment: LinkedEnvironment, appUser: string | null): ProcessContext {
  if (appUser === null) throw new Error('Workers and cron run as the app’s user');
  const path = deployPath(environment.settings.path);
  const name = managedName(path);
  const { strategy, php } = environment.section.recipe;
  const releases = strategy !== 'script';
  const withPhp = php !== undefined && php !== null;
  const bin = withPhp ? `${deployMetaDir(path, releases ? 'releases' : 'script')}/bin:` : '';
  return {
    name,
    slug: name.slice(`${exe}-`.length),
    directory: appDirectory(environment),
    user: checkedAppUser(appUser),
    php: withPhp,
    binPath: `${bin}/usr/local/bin:/usr/bin:/bin`,
  };
}

/**
 * A worker's or a cron job's command line, checked against its file's format (§4.2, review focus 1): one line with no
 * control character (a newline would start another job, or a new `[section]`), no `%` (Supervisor's expansion, cron's
 * new line), and for Supervisor no whitespace before `;` or `#` (SUPERVISOR_COMMENT_PATTERN: a comment).
 */
export function checkedCommand(field: string, command: string, format: 'supervisor' | 'cron'): string {
  const schema = format === 'supervisor' ? DeployWorkerCommandSchema : DeployCronCommandSchema;
  if (!schema.safeParse(command).success || LINE_BREAKS.test(command)) throw unsafeValue(field);
  return command;
}
