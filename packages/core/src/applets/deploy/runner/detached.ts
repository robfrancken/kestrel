import { suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { bashCommand, runRemote } from '../remote';
import type { MarkedStreamParser, OutputEvent } from './stream';

// Detached scripts on a Server (deploy applet design §3.4 and §3.7, D2; deploy Phase 2 plan §2 choice 7): a deploy's
// stages and the Server page's change jobs. The core uploads a script over the session's stdin (no SFTP), starts it
// detached under setsid nohup bash with its output appended to the run folder's log, and follows the log with tail
// --pid, counting bytes so a dropped connection resumes where it stopped. The script's process group id is its pid.
// Every remote command is built here from shellQuote'd values and integers, and runs under bash (`bash -c`), whatever
// the account's login shell is. What a log's lines mean is the caller's protocol.

/** How long a cancel waits for the script's own TERM trap before it sends KILL (§3.7). */
export const CANCEL_GRACE_MS = 10_000;
const STATUS_POLL_MS = 500;
const PID_WAIT_TRIES = 50; // × 0.1 s on the server

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A script's files in its run folder: `<name>.sh`, `.marker`, `.pid` and `.status`, and the folder's shared log. */
export interface DetachedFiles {
  runDir: string;
  script: string;
  marker: string;
  pid: string;
  status: string;
  log: string;
}

export function detachedFiles(runDir: string, name: string): DetachedFiles {
  return {
    runDir,
    script: `${runDir}/${name}.sh`,
    marker: `${runDir}/${name}.marker`,
    pid: `${runDir}/${name}.pid`,
    status: `${runDir}/${name}.status`,
    log: `${runDir}/log`,
  };
}

/**
 * What a detached script's log means: its events (MarkedStreamParser), the event that ends it, and its status file
 * (`<name>.status`, written by its trap), which says how it ended when the log doesn't.
 */
export interface DetachedProtocol<E extends { type: string }, O> {
  parser(marker: string, fromOffset: number): MarkedStreamParser<E>;
  /** The outcome the script's last event carries; null for every other event. */
  outcomeOf(event: E | OutputEvent): O | null;
  parseStatus(value: unknown): O | null;
  /** The last event, from an outcome read from the status file. */
  end(outcome: O): E;
  /** Killed before its trap ran, and not by a cancel: nothing says how it ended but the step it was in. */
  lost(step: string | null): O;
  /** What the connection-lost message names: 'deploy', 'job'. */
  what: string;
}

/**
 * Writes the script and its marker into the run folder (mode 700, files 600) over stdin and resolves the command's exit
 * code. `precondition` is bash that runs first and exits non-zero to refuse.
 */
export async function uploadDetached(
  session: SshSession,
  input: { files: DetachedFiles; marker: string; text: string; precondition?: string; signal?: AbortSignal },
): Promise<number | null> {
  const { files } = input;
  const command = bashCommand(
    `${input.precondition ?? ''}mkdir -p -- ${shellQuote(files.runDir)} && chmod 700 ${shellQuote(files.runDir)} && ` +
      `umask 077 && printf '%s\\n' ${shellQuote(input.marker)} > ${shellQuote(files.marker)} && ` +
      `cat > ${shellQuote(files.script)}`,
  );
  const remote = await session.spawn(command, input.signal === undefined ? {} : { signal: input.signal });
  // The script may still be streaming in when a failed command closes the channel.
  remote.stdin.on('error', () => undefined);
  remote.stdout.resume();
  remote.stderr.resume();
  remote.stdin.end(input.text);
  return (await remote.exited).code;
}

/**
 * Starts the script detached in `cwd` and answers its pid, which the script writes first thing, and the log's size
 * before it started: a later script in the same run folder follows the log from there, so earlier lines aren't read
 * again. `what` names the script in errors ('prepare stage', 'job').
 */
export async function launchDetached(
  session: SshSession,
  files: DetachedFiles,
  cwd: string,
  what: string,
): Promise<{ pid: number; offset: number }> {
  const log = shellQuote(files.log);
  const out = await runRemote(
    session,
    `cd -- ${shellQuote(cwd)} && rm -f -- ${shellQuote(files.status)} ${shellQuote(files.pid)} && ` +
      `if [ -f ${log} ]; then wc -c < ${log}; else echo 0; fi && ` +
      `(setsid nohup bash ${shellQuote(files.script)} </dev/null >>${log} 2>&1 &) && ` +
      `for _ in $(seq ${PID_WAIT_TRIES}); do [ -s ${shellQuote(files.pid)} ] && break; sleep 0.1; done; ` +
      `cat -- ${shellQuote(files.pid)}`,
    `start the ${what}`,
  );
  const [offset = '', pid = ''] = out.split('\n').map((line) => line.trim());
  if (!/^\d+$/.test(offset) || !/^\d+$/.test(pid) || Number(pid) <= 1)
    throw suiteError('TOOL_FAILED', `The ${what} did not start.`);
  return { pid: Number(pid), offset: Number(offset) };
}

/**
 * Bash that runs `command` only while the process `pidWord` names is still this script (`ps` shows its path): a pid
 * can be reused. `pidWord` is a shell word: a quoted number, or "$p".
 */
export function ifOurs(pidWord: string, scriptPath: string, command: string): string {
  return `S=${shellQuote(scriptPath)}; case "$(ps -o args= -p ${pidWord} 2>/dev/null)" in *"$S"*) ${command} ;; esac; true`;
}

/**
 * The marker and pid the server kept for a script, and whether that pid is still the script (`live`: follow it; else
 * read its log to the end). NOT_FOUND when the server has no record of it; `what` names it ('deploy stage', 'job').
 */
export async function attachDetached(
  session: SshSession,
  files: DetachedFiles,
  what: string,
): Promise<{ marker: string; pid: number; live: boolean }> {
  const out = await runRemote(
    session,
    `cat -- ${shellQuote(files.marker)}; cat -- ${shellQuote(files.pid)}; ` +
      `p=$(head -n 1 -- ${shellQuote(files.pid)} 2>/dev/null); ` +
      `if [[ "$p" =~ ^[0-9]+$ ]]; then ${ifOurs('"$p"', files.script, 'echo ours')}; fi`,
    `read the ${what}`,
  );
  const [marker = '', pid = '', ours = ''] = out.split('\n').map((line) => line.trim());
  if (!/^[0-9a-f]{32}$/.test(marker) || !/^\d+$/.test(pid) || Number(pid) <= 1)
    throw suiteError('NOT_FOUND', `The server has no record of this ${what}.`);
  return { marker, pid: Number(pid), live: ours === 'ours' };
}

export interface FollowedScript<E, O> {
  /** Ends after the protocol's last event, read from the status file when the log lacks it (a hard kill). */
  events(): AsyncGenerator<E | OutputEvent>;
  /** Log bytes consumed so far: where a re-attach after a dropped connection starts. */
  offset(): number;
  /**
   * TERM to the script's process group, KILL after the grace period, each only while its pid is still the script.
   * When no status says how it ended after that, `afterKill` cleans up and answers the outcome to record. Runs once.
   */
  cancel(afterKill: () => Promise<O>): Promise<void>;
}

export function followDetached<E extends { type: string }, O>(
  session: SshSession,
  input: {
    files: DetachedFiles;
    pid: number;
    marker: string;
    fromOffset: number;
    live: boolean;
    protocol: DetachedProtocol<E, O>;
    graceMs?: number;
  },
): FollowedScript<E, O> {
  const { files, pid, fromOffset, live, protocol } = input;
  const graceMs = input.graceMs ?? CANCEL_GRACE_MS;
  const parser = protocol.parser(input.marker, fromOffset);
  let cancelling: Promise<void> | null = null;

  async function readStatus(): Promise<O | null> {
    const result = await session.exec(bashCommand(`cat -- ${shellQuote(files.status)} 2>/dev/null || true`));
    try {
      return protocol.parseStatus(JSON.parse(result.stdout.trim()));
    } catch {
      return null;
    }
  }

  async function* events(): AsyncGenerator<E | OutputEvent> {
    // A script that is still running is followed until its process ends; one that has ended is read to the end.
    const from = `-c +${shellQuote(String(fromOffset + 1))}`;
    const tail = await session.spawn(
      bashCommand(
        live
          ? `exec tail ${from} -s 0.5 -F --pid=${shellQuote(String(pid))} -- ${shellQuote(files.log)}`
          : `exec tail ${from} -- ${shellQuote(files.log)}`,
      ),
    );
    tail.stderr.resume();
    let ended = false;
    try {
      for await (const chunk of tail.stdout as AsyncIterable<Buffer>) {
        for (const event of parser.push(chunk)) {
          yield event;
          if (protocol.outcomeOf(event) !== null) ended = true;
        }
        if (ended) break;
      }
      if (!ended) yield* parser.end();
    } finally {
      tail.kill();
    }
    if (ended) return;
    const { code } = await tail.exited;
    // tail exits 0 once the script's process is gone; anything else is a dropped connection: attach at offset().
    if (code !== 0 && cancelling === null)
      throw suiteError('CONNECTION_LOST', `Lost the connection while following the ${protocol.what}.`, {
        retryable: true,
      });
    if (cancelling !== null) await cancelling;
    yield protocol.end((await readStatus()) ?? protocol.lost(parser.currentStep()));
  }

  const cancel = (afterKill: () => Promise<O>): Promise<void> =>
    (cancelling ??= (async () => {
      const signal = (name: 'TERM' | 'KILL') =>
        session.exec(
          bashCommand(
            ifOurs(
              shellQuote(String(pid)),
              files.script,
              `kill -${name} -- ${shellQuote(`-${pid}`)} 2>/dev/null`,
            ),
          ),
        );
      await signal('TERM');
      for (let waited = 0; waited < graceMs; waited += STATUS_POLL_MS) {
        if ((await readStatus()) !== null) return;
        await sleep(STATUS_POLL_MS);
      }
      await signal('KILL');
      if ((await readStatus()) !== null) return;
      const outcome = await afterKill();
      await runRemote(
        session,
        `printf '%s\\n' ${shellQuote(JSON.stringify(outcome))} > ${shellQuote(files.status)}`,
        'record the cancel',
      );
    })());

  return { events, offset: () => parser.offset(), cancel };
}
