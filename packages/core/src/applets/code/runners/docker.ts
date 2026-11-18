import type { ChildProcess, SpawnOptions } from 'node:child_process';

import { composeArgs } from '#core/containers/compose';
import { dockerBinary, runCommand, type CommandResult } from '#core/containers/runtime';
import { spawnInGroup } from '#core/jobs/process-tree';
import { childProcess, spawned } from './local';
import { RunnerStartError, shellQuote, type Runner } from './types';

// The docker target (run-code design §3.3): `docker compose exec` into a running service, from the Project folder.
// The shell inside the container records its pid in /tmp/suite-code-<pidToken>.pid before it becomes the
// interpreter, so cancel can kill the process in the container, not just the docker client. Paths and names travel as
// argv; only the hex pidToken and the quoted interpreter appear inside `sh -c`.

export type DockerTarget = {
  kind: 'docker';
  projectPath: string;
  composeFile: string | null;
  service: string;
  path: string;
};

export interface DockerDeps {
  docker: () => string | null;
  run: (
    file: string,
    args: readonly string[],
    options: { cwd?: string; timeoutMs: number },
  ) => Promise<CommandResult>;
  spawn: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

const defaults: DockerDeps = { docker: dockerBinary, run: runCommand, spawn: spawnInGroup };

export const pidFile = (pidToken: string): string => {
  if (!/^[0-9a-f]+$/.test(pidToken)) throw new Error('A pid token is hex');
  return `/tmp/suite-code-${pidToken}.pid`;
};

export function createDockerRunner(deps: DockerDeps = defaults): Runner<DockerTarget> {
  return {
    kind: 'docker',
    async start(target, ctx) {
      const docker = deps.docker();
      if (docker === null) throw new RunnerStartError('dockerNotRunning', 'docker was not found');
      const cwd = target.projectPath;
      const compose = composeArgs(target.composeFile);
      if ((await deps.run(docker, ['info'], { cwd, timeoutMs: 15_000 })).code !== 0)
        throw new RunnerStartError('dockerNotRunning');
      const ps = await deps.run(docker, [...compose, 'ps', '--status', 'running', '--services'], {
        cwd,
        timeoutMs: 15_000,
      });
      const running = ps.code === 0 ? ps.stdout.split(/\r?\n/).map((line) => line.trim()) : [];
      if (!running.includes(target.service)) throw new RunnerStartError('serviceNotRunning', target.service);

      const file = pidFile(ctx.pidToken);
      const interpreter = [ctx.interpreter, ...ctx.interpreterArgs].map(shellQuote).join(' ');
      const child = deps.spawn(
        docker,
        [
          ...compose,
          'exec',
          '-T',
          '-w',
          target.path,
          target.service,
          'sh',
          '-c',
          // eslint-disable-next-line suite/no-shell-string -- only pidFile's hex path and shellQuote'd interpreter words
          `echo $$ > ${file}; exec ${interpreter}`,
        ],
        // The docker client's own environment (compose files interpolate it); the container's isn't passed on.
        { cwd, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      try {
        await spawned(child);
      } catch (error) {
        throw new RunnerStartError('dockerNotRunning', (error as NodeJS.ErrnoException).code);
      }
      const inContainer = (script: string) =>
        deps.run(docker, [...compose, 'exec', '-T', target.service, 'sh', '-c', script], {
          cwd,
          timeoutMs: 5000,
        });
      let killed = false;
      const process = childProcess(child, async () => {
        killed = true;
        await inContainer(`kill -9 "$(cat ${file})"; rm -f ${file}`);
      });
      // After a normal exit the pid file is removed best-effort.
      void process.exited.then(() => {
        if (!killed) void inContainer(`rm -f ${file}`);
      });
      return process;
    },
  };
}

export const dockerRunner = createDockerRunner();
