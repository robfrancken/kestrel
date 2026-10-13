import { Transform } from 'node:stream';

import { isSuiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { OriginPort } from '../../../services';
import { KILL_WAIT_MS, once, RunnerStartError, shellQuote, within, type Runner } from './types';

// The server target (run-code design §3.3): the interpreter over SSH on the environment's linked Server, in `path`.
// Closing an SSH channel doesn't stop the remote process (sshd sends it no signal without a terminal), so the remote
// shell first reports its pid on stderr, tagged with the run's pidToken, and cancel kills that process group over the
// same session. The remote `timeout` is a backstop past the core's own timer, for when the core is gone. A failure to
// connect becomes `sshFailed` with the error code and @suite/ssh's secret-free message. Nothing is written remotely.

export type ServerTarget = { kind: 'server'; serverId: string; path: string };

export type OpenSession = (serverId: string, origin: OriginPort, signal?: AbortSignal) => Promise<SshSession>;

/** How long past code.timeoutSeconds the remote `timeout` waits: the core's timer (2 s past) fires first. */
const REMOTE_EXTRA_SECONDS = 5;

/** The remote command line: only the quoted path, the interpreter words, the hex token and a number. */
export function serverCommand(
  path: string,
  interpreter: readonly string[],
  timeoutSeconds: number,
  pidToken: string,
): string {
  if (!/^[0-9a-f]+$/.test(pidToken)) throw new Error('A pid token is hex');
  const run = interpreter.map(shellQuote).join(' ');
  const limit = Math.max(1, Math.floor(timeoutSeconds)) + REMOTE_EXTRA_SECONDS;
  return (
    `cd -- ${shellQuote(path)} && echo "${pidToken}:$$" >&2 && ` +
    `if command -v timeout >/dev/null 2>&1; ` +
    `then exec timeout --signal=KILL ${limit} ${run}; else exec ${run}; fi`
  );
}

/** Kills the remote process and, when `timeout` leads its own process group, the interpreter under it. */
export const remoteKill = (pid: number): string =>
  `kill -9 -- -${pid} 2>/dev/null; kill -9 ${pid} 2>/dev/null; true`;

/** Passes stderr through, minus its first line when that is the pid report; `onPid` gets the pid. */
function pidReport(pidToken: string, onPid: (pid: number) => void): Transform {
  let head: Buffer | null = Buffer.alloc(0);
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (head === null) return done(null, chunk);
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf(0x0a);
      if (end === -1 && head.length < 128) return done();
      const line = head.subarray(0, end === -1 ? head.length : end).toString('utf8');
      const match = new RegExp(`^${pidToken}:(\\d+)$`).exec(line);
      const rest = match ? head.subarray(end + 1) : head;
      if (match) onPid(Number(match[1]));
      head = null;
      done(null, rest);
    },
    flush(done) {
      done(null, head ?? undefined);
    },
  });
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
        ctx.pidToken,
      );
      let remote;
      try {
        // Not tied to ctx.signal: closing the channel alone would leave the process running; kill() stops it.
        remote = await session.spawn(command);
      } catch (error) {
        await session.close().catch(() => undefined);
        throw sshFailed(error);
      }
      let pid: number | null = null;
      const stderr = remote.stderr.pipe(pidReport(ctx.pidToken, (found) => (pid = found)));
      const closeSession = once(() => session.close().catch(() => undefined));
      const exited = remote.exited.finally(() => void closeSession());
      // The script may still be streaming in when the channel closes.
      remote.stdin.on('error', () => undefined);
      return {
        stdin: remote.stdin,
        stdout: remote.stdout,
        stderr,
        exited,
        kill: once(async () => {
          if (pid !== null) await within(session.exec(remoteKill(pid)), KILL_WAIT_MS);
          remote.kill();
          await within(closeSession(), KILL_WAIT_MS);
          await within(exited, KILL_WAIT_MS);
        }),
      };
    },
  };
}
