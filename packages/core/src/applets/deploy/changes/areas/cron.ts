import {
  DEPLOY_PROCESS_NAME_PATTERN,
  DeployCronScheduleSchema,
  type ServerChangeRequest,
} from '@suite/contracts';

import type { AreaModule, LinkedEnvironment, PlannedFile } from '../area';
import { refuseClaimed } from '../claim';
import {
  checked,
  deployPath,
  environmentOf,
  fillTemplate,
  managedName,
  rootFile,
  template,
  unsafeValue,
} from '../templates';
import { checkedCommand, processContext } from './process';

// A site's cron file (deploy Phase 2 plan §3.4, DEPLOY-27): Laravel's scheduler every minute and the project file's cron
// jobs, as /etc/cron.d/<exe>-<slug> (no `.` in the name, which Debian's cron would skip), root's file run as the app's
// user. cron reads `%` as a new line and each line as one job, so a command with `%` or a line break is refused, and a
// schedule is five numeric fields within their ranges. Debian's cron cuts a command at 1000 bytes without a word, so a
// job line over 999 bytes is refused (review of #292). cron re-reads the folder by itself: nothing to check or reload.
// Apply runs the recipe's own lines, so it needs main's approval of them (Q9); a file with nothing left to run goes. Two
// deploy paths can share a file name (`/var/www/a.b`, `/var/www/a_b`): a file whose header names another Project
// environment is never written or removed (review of #292).

type CronRequest = Extract<ServerChangeRequest, { area: 'cron' }>;

const CRON = template('cron.conf');

const cronPath = (path: string): string => `/etc/cron.d/${managedName(deployPath(path))}`;

/** The longest job line Debian's cron runs whole: it cuts a command at 1000 bytes. */
const LINE_MAX_BYTES = 999;

/** The site's cron file, every value checked against cron's format (§4.2); null's body when nothing runs. */
function renderCron(environment: LinkedEnvironment, appUser: string | null): PlannedFile {
  const context = processContext(environment, appUser);
  const { settings } = environment;
  const run = (schedule: string, command: string) =>
    `${schedule} ${context.user} cd ${context.directory} && ${command}`;
  const jobs: string[] = [];
  if (settings.schedule === true)
    jobs.push('# schedule', run('* * * * *', 'php artisan schedule:run >/dev/null 2>&1'));
  (settings.cron ?? []).forEach((job, n) => {
    const field = `cron.${n}`;
    const name = checked(`${field}.name`, job.name, DEPLOY_PROCESS_NAME_PATTERN);
    if (!DeployCronScheduleSchema.safeParse(job.schedule).success) throw unsafeValue(`${field}.schedule`);
    const line = run(job.schedule, checkedCommand(`${field}.command`, job.command, 'cron'));
    if (Buffer.byteLength(line, 'utf8') > LINE_MAX_BYTES) throw unsafeValue(`${field}.command`);
    jobs.push(`# ${name}`, line);
  });
  const path = cronPath(settings.path);
  return rootFile(
    path,
    jobs.length === 0 ? null : fillTemplate(CRON, { path: context.binPath, jobs: jobs.join('\n') }),
  );
}

export const cron: AreaModule<CronRequest> = {
  reads(_request, linked) {
    return { paths: [cronPath(environmentOf(linked).settings.path)], appUser: true };
  },

  plan({ request, environment: linked, appUser, live }) {
    const environment = environmentOf(linked);
    refuseClaimed(cronPath(environment.settings.path), live, environment, {
      field: 'path',
      what: 'cron file',
      hint: 'Give this environment another deploy path, or remove that cron file first.',
    });
    const apply = request.action === 'apply';
    return {
      riskClass: 'write',
      operations: [
        apply ? renderCron(environment, appUser) : rootFile(cronPath(environment.settings.path), null),
      ],
      ...(apply ? { needsApprovedRecipe: true } : {}),
    };
  },

  expected({ environment, appUser }) {
    return [renderCron(environment, appUser)];
  },
};
