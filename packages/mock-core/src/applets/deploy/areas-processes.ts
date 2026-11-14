import type { Server, ServerChangeRequest } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import {
  command,
  fileOp,
  fileWarnings,
  linkedEnvironment,
  ownerOf,
  writeFiles,
  type Planned,
} from './change-ops';
import { environmentFiles, type FakeMachine } from './machine';
import { cronPath, managedName, workerLogFolder, workerPath } from './templates';

// Workers and cron in the mock (deploy Phase 2 plan §3.4): Supervisor programs and the cron file rendered from the
// project file. Applying either runs the recipe's own lines, so it needs main's approval of them (§5.2).

export async function planWorkers(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'workers' },
): Promise<Planned> {
  const env = linkedEnvironment(mock, server, request);
  const { path } = env.settings;
  const name = managedName(path);
  const owner = ownerOf(env);
  const environment = { projectId: env.projectId, environmentKey: env.environmentKey };
  const programs = (env.settings.workers ?? []).map((worker) => `${name}-${worker.name}`);
  if (request.action === 'restart')
    return {
      operations: programs.map((program) =>
        command(machine, 'restart', 'supervisorctl', 'restart', `${program}:*`),
      ),
      riskClass: 'execute',
      warnings: [],
      serverReaches: [],
      effect: () => undefined,
    };
  const wanted =
    request.action === 'apply' ? environmentFiles(machine, env).filter((f) => f.area === 'workers') : [];
  const stale = [...machine.files.keys()]
    .filter((p) => p.startsWith(workerPath(path, '')) && !wanted.some((f) => f.path === p))
    .map((p) => ({ path: p, remove: true as const }));
  const files = [...wanted, ...stale];
  const operations = [
    // The site's log folder, root's and readable by the app's group only, as the core writes it.
    ...(wanted.length > 0
      ? [
          command(
            machine,
            'other',
            'install',
            '-d',
            '-m',
            '0750',
            '-o',
            'root',
            '-g',
            machine.appUser,
            workerLogFolder(path),
          ),
        ]
      : []),
    ...(await Promise.all(files.map((file) => fileOp(machine, file, owner)))),
    command(machine, 'validate', 'supervisorctl', 'avail'),
    command(machine, 'reload', 'supervisorctl', 'update'),
  ];
  return {
    operations,
    riskClass: request.action === 'apply' ? 'write' : 'destructive',
    warnings: fileWarnings(operations, machine, server),
    serverReaches: [],
    ...(request.action === 'apply' ? { needsApproval: environment } : {}),
    effect: () => {
      writeFiles(machine, files, owner);
      machine.workers = [
        ...machine.workers.filter((w) => !w.program.startsWith(`${name}-`)),
        ...(request.action === 'apply'
          ? (env.settings.workers ?? []).map((w) => ({
              program: `${name}-${w.name}`,
              processes: w.processes,
              running: w.processes,
              environment,
            }))
          : []),
      ];
    },
  };
}

export async function planCron(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'cron' },
): Promise<Planned> {
  const env = linkedEnvironment(mock, server, request);
  const owner = ownerOf(env);
  const rendered =
    request.action === 'apply' ? environmentFiles(machine, env).filter((f) => f.area === 'cron') : [];
  const files =
    rendered.length > 0 ? rendered : [{ path: cronPath(env.settings.path), remove: true as const }];
  const operations = await Promise.all(files.map((file) => fileOp(machine, file, owner)));
  return {
    operations,
    riskClass: 'write',
    warnings: fileWarnings(operations, machine, server),
    serverReaches: [],
    ...(request.action === 'apply'
      ? { needsApproval: { projectId: env.projectId, environmentKey: env.environmentKey } }
      : {}),
    effect: () => writeFiles(machine, files, owner),
  };
}
