import { isSuiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { OriginPort } from '../../../services';
import { KILL_WAIT_MS, once, RunnerStartError, shellQuote, within, type Runner } from './types';

// The server target (run-code design §3.3): the interpreter over SSH on the environment's linked Server, in `path`.
// The remote `timeout` enforces the limit too when the server has it; closing the channel and the session ends the
// run. A failure to connect becomes `sshFailed` with the error code and @suite/ssh's secret-free message.

export type ServerTarget = { kind: 'server'; serverId: string; path: string };

export type OpenSession = (serverId: string, origin: OriginPort, signal?: AbortSignal) => Promise<SshSession>;

/** The remote command line: only the quoted path, the interpreter words and a number. */
export function serverCommand(path: string, interpreter: readonly string[], timeoutSeconds: number): string {
  const run = interpreter.map(shellQuote).join(' ');
  const limit = Math.max(1, Math.floor(timeoutSeconds)) + 1;
  return (
    `cd ${shellQuote(path)} && if command -v timeout >/dev/null 2>&1; ` +
    `then exec timeout --signal=KILL ${limit} ${run}; else exec ${run}; fi`
  );
}

const sshFailed = (error: unknown): RunnerStartError =>
  isSuiteError(error)
    ? new RunnerStartError('sshFailed', `${error.code}: ${error.message}`)
    : new RunnerStartError('sshFailed');

export function createServerRunner(open: OpenSession): Runner<ServerTarget> {
  return {
    kind: 'server',
    async start(target, ctx) {
      let session: SshSession;
      try {
        session = await open(target.serverId, ctx.origin, ctx.signal);
      } catch (error) {
        throw sshFailed(error);
      }
      const command = serverCommand(
        target.path,
        [ctx.interpreter, ...ctx.interpreterArgs],
        ctx.timeoutSeconds,
      );
      let remote;
      try {
        remote = await session.spawn(command, { signal: ctx.signal });
      } catch (error) {
        await session.close().catch(() => undefined);
        throw sshFailed(error);
      }
      const closeSession = once(() => session.close().catch(() => undefined));
      const exited = remote.exited.finally(() => void closeSession());
      // The script may still be streaming in when the channel closes.
      remote.stdin.on('error', () => undefined);
      return {
        stdin: remote.stdin,
        stdout: remote.stdout,
        stderr: remote.stderr,
        exited,
        kill: once(async () => {
          remote.kill();
          await within(closeSession(), KILL_WAIT_MS);
          await within(exited, KILL_WAIT_MS);
        }),
      };
    },
  };
}
