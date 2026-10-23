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
import { parseManaged } from '../header';
import type { LiveFile } from '../read';
import { checked, command, environmentOf, fillTemplate, rootFile, template, unsafeValue } from '../templates';
import { checkedCommand, processContext, type ProcessContext } from './process';

// Supervisor workers (deploy Phase 2 plan §3.4, DEPLOY-27): a program per worker in the project file, root's file at
// /etc/supervisor/conf.d/<exe>-<slug>-<name>.conf, run as the app's user. Each command is written as
// `/bin/bash -lc '<line>'`, which Supervisor's shlex splits back into bash and the exact line. Supervisor opens the
// logs as root, so they go only into a root-owned folder (/var/log/<exe>), never under the deploy path, where the app's
// user could swap one for a link (review focus 4). Apply runs the recipe's own lines, so it needs main's approval of
// them (Q9); `supervisorctl avail` checks the files and `supervisorctl update` loads them. Workers no longer listed
// are removed, and only this site's: its folder, not its name, says which program is whose.

type WorkersRequest = Extract<ServerChangeRequest, { area: 'workers' }>;

const exe = brand.executableName;
const CONF_D = '/etc/supervisor/conf.d/';
const SUPERVISOR_PROGRAM = template('supervisor-program.conf');

/** Each worker's program and its file, every value checked against Supervisor's ini (§4.2). */
function renderWorkers(environment: LinkedEnvironment, context: ProcessContext): PlannedFile[] {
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
    const body = fillTemplate(
      SUPERVISOR_PROGRAM,
      {
        program,
        command: line,
        directory: context.directory,
        user: context.user,
        processes: String(processes),
        path: context.binPath,
        log: `/var/log/${exe}/${context.slug}-${name}.log`,
      },
      { php: context.php },
    );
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

  plan({ request, server, probe, environment: linked, appUser, live }) {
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
        operations: renderWorkers(environment, context).map((file) =>
          command(
            'restart',
            'supervisorctl',
            'restart',
            `${file.path.slice(CONF_D.length, -'.conf'.length)}:*`,
          ),
        ),
      };
    const apply = request.action === 'apply';
    const wanted = apply ? renderWorkers(environment, context) : [];
    const stale = siteFiles(live, context).filter((path) => !wanted.some((file) => file.path === path));
    return {
      riskClass: apply ? 'write' : 'destructive',
      operations: [
        ...(apply ? [command('other', 'install', '-d', '-m', '0755', `/var/log/${exe}`)] : []),
        ...wanted,
        ...stale.map((path) => rootFile(path, null)),
        command('validate', 'supervisorctl', 'avail'),
        command('reload', 'supervisorctl', 'update'),
      ],
      ...(apply ? { needsApprovedRecipe: true } : {}),
    };
  },

  expected({ environment, appUser }) {
    return renderWorkers(environment, processContext(environment, appUser));
  },
};
