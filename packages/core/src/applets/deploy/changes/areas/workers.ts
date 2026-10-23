import { brand } from '@suite/brand';
import {
  DEPLOY_PROCESS_NAME_PATTERN,
  DEPLOY_WORKER_PROCESSES_MAX,
  SUPERVISOR_COMMENT_PATTERN,
  type ServerChangeRequest,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { shellQuote } from '#core/util/shell-quote';
import type { AreaModule, LinkedEnvironment, PlannedFile } from '../area';
import { refuseClaimed } from '../claim';
import { parseManaged } from '../header';
import type { LiveFile } from '../read';
import {
  checked,
  checkedAppGroup,
  command,
  environmentOf,
  fillTemplate,
  plainPath,
  rootFile,
  template,
  unsafeValue,
} from '../templates';
import { checkedCommand, processContext, type ProcessContext } from './process';

// Supervisor workers (deploy Phase 2 plan §3.4, DEPLOY-27): a program per worker in the project file, root's file at
// /etc/supervisor/conf.d/<exe>-<slug>-<name>.conf, run as the app's user with that user's HOME (Supervisor sets none
// for `user=`). Each command is written as `/bin/bash -c '<line>'` (not a login shell, which may reset PATH), which
// Supervisor's shlex splits back into bash and the exact line. Supervisor opens the logs as root, so they go only into
// a root-owned folder, never under the deploy path, where the app's user could swap one for a link (review focus 4):
// /var/log/<exe>/<slug>/, which only root and the app's group may read (review of #292). Apply runs the recipe's own
// lines, so it needs main's approval of them (Q9); `supervisorctl reread` checks every file and `supervisorctl update`
// loads this site's programs only. Workers no longer listed are removed, and only this site's: its folder, not its
// name, says which program is whose, and a file whose header names another Project environment is never written or
// removed (review of #292).

type WorkersRequest = Extract<ServerChangeRequest, { area: 'workers' }>;

const exe = brand.executableName;
const CONF_D = '/etc/supervisor/conf.d/';
const SUPERVISOR_PROGRAM = template('supervisor-program.conf');

/**
 * How long a stop waits before KILL: well within the job's watchdog (JOB_TIMEOUT_SECONDS, 30 minutes), so `update`
 * restarting a changed program never outlives the job (review of #292).
 */
const STOP_WAIT_SECONDS = 600;

/** The site's log folder: root's, readable by the app's group only (review of #292). */
const logFolder = (context: ProcessContext): string => `/var/log/${exe}/${context.slug}`;

/** A program's name, from its file's. */
const programOf = (path: string): string => path.slice(CONF_D.length, -'.conf'.length);

/** Each worker's program and its file, every value checked against Supervisor's ini (§4.2). */
function renderWorkers(
  environment: LinkedEnvironment,
  context: ProcessContext,
  appHome: string | null,
): PlannedFile[] {
  const home = plainPath('appHome', appHome);
  const env = [`HOME="${home}"`, ...(context.php ? [`PATH="${context.binPath}"`] : [])].join(',');
  return (environment.settings.workers ?? []).map((worker, n) => {
    const field = `workers.${n}`;
    const name = checked(`${field}.name`, worker.name, DEPLOY_PROCESS_NAME_PATTERN);
    const { processes } = worker;
    if (!Number.isInteger(processes) || processes < 1 || processes > DEPLOY_WORKER_PROCESSES_MAX)
      throw unsafeValue(`${field}.processes`);
    const line = shellQuote(checkedCommand(`${field}.command`, worker.command, 'supervisor'));
    // As Supervisor reads the value it gets: the quoting adds no comment and no expansion.
    if (SUPERVISOR_COMMENT_PATTERN.test(line) || line.includes('%')) throw unsafeValue(`${field}.command`);
    const program = `${context.name}-${name}`;
    const body = fillTemplate(SUPERVISOR_PROGRAM, {
      program,
      command: line,
      directory: context.directory,
      user: context.user,
      processes: String(processes),
      stopWait: String(STOP_WAIT_SECONDS),
      environment: env,
      log: `${logFolder(context)}/${name}.log`,
    });
    return rootFile(`${CONF_D}${program}.conf`, body);
  });
}

/** This site's program files on the Server: named after it, and run in its folder. */
function siteFiles(live: ReadonlyMap<string, LiveFile>, context: ProcessContext): string[] {
  const prefix = `${CONF_D}${context.name}-`;
  const folder = `directory=${context.directory}`;
  return [...live]
    .filter(
      ([path, file]) =>
        path.startsWith(prefix) &&
        path.endsWith('.conf') &&
        file.kind === 'file' &&
        (parseManaged(file.text)?.body ?? file.text).split('\n').includes(folder),
    )
    .map(([path]) => path)
    .sort();
}

export const workers: AreaModule<WorkersRequest> = {
  reads(_request, linked) {
    environmentOf(linked);
    // Every managed file: a worker no longer listed is still on the Server.
    return { paths: [], appUser: true, managed: true };
  },

  plan({ request, server, probe, environment: linked, appUser, appHome = null, appGroup = null, live }) {
    const environment = environmentOf(linked);
    const context = processContext(environment, appUser);
    if (probe.tools.supervisor === null)
      throw refusal(
        'INVALID_INPUT',
        'toolMissing',
        `Supervisor isn’t installed on ${server.name}`,
        'Install Supervisor on the Server (apt install supervisor), then try again.',
      );
    if (request.action === 'restart')
      return {
        riskClass: 'execute',
        operations: renderWorkers(environment, context, appHome).map((file) =>
          command('restart', 'supervisorctl', 'restart', `${programOf(file.path)}:*`),
        ),
      };
    const apply = request.action === 'apply';
    const wanted = apply ? renderWorkers(environment, context, appHome) : [];
    wanted.forEach((file, n) =>
      refuseClaimed(file.path, live, environment, {
        field: `workers.${n}.name`,
        what: 'worker',
        hint: 'Rename this worker, or give this environment another deploy path.',
      }),
    );
    const stale = siteFiles(live, context).filter((path) => !wanted.some((file) => file.path === path));
    for (const path of stale)
      refuseClaimed(path, live, environment, {
        field: 'path',
        what: 'worker',
        hint: 'Give this environment another deploy path, or remove that worker first.',
      });
    const programs = [...wanted.map((file) => file.path), ...stale].map(programOf).sort();
    return {
      riskClass: apply ? 'write' : 'destructive',
      operations:
        programs.length === 0
          ? []
          : [
              ...(wanted.length > 0
                ? [
                    command(
                      'other',
                      'install',
                      '-d',
                      '-m',
                      '0750',
                      '-o',
                      'root',
                      '-g',
                      checkedAppGroup(appGroup),
                      logFolder(context),
                    ),
                  ]
                : []),
              ...wanted,
              ...stale.map((path) => rootFile(path, null)),
              // `reread` parses every file (exit 1 on CANT_REREAD), and `update` loads only the programs it names.
              command('validate', 'supervisorctl', 'reread'),
              command('reload', 'supervisorctl', 'update', ...programs),
            ],
      ...(apply ? { needsApprovedRecipe: true } : {}),
    };
  },

  expected({ environment, appUser, appHome = null }) {
    return renderWorkers(environment, processContext(environment, appUser), appHome);
  },
};
