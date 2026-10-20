import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

import { suiteError } from '@suite/contracts';

import { killTreeOnAbort, spawnInGroup } from '#core/jobs/process-tree';
import { childEnvironment } from '#core/util/child-env';
import { MARIADB_TOOLS, TOOL_PATHS_SETTING } from './detect';
import { scrub } from './secrets';

// Running a backup or restore tool as a child process of the core (spec 01 §4.9): its output streams line by line
// into the job log (secrets scrubbed), an input file can be piped to it with byte progress, and cancel kills its
// whole process tree.

/** Output lines kept for the error message. */
const TAIL_LINES = 8;

// A sign-in refused for want of an authentication plugin (ROB-108): the client lacks it (MySQL 9 clients no longer
// have mysql_native_password, which MariaDB accounts and some MySQL 8.4 ones use: error 2059), or the server does
// (error 1524). Only the plugin's name is taken from the tool's output.
const CLIENT_PLUGIN = /Authentication plugin '([\w.-]+)' cannot be loaded/;
const SERVER_PLUGIN = /Plugin '([\w.-]+)' is not loaded/;

/** TOOL_FAILED naming the cause and the fix, when `lines` show a missing authentication plugin. */
function authPluginFailure(command: string, lines: readonly string[], detail: string): Error | null {
  for (const line of lines) {
    const client = CLIENT_PLUGIN.exec(line)?.[1];
    if (client)
      return suiteError(
        'TOOL_FAILED',
        `${command} can't sign in: it doesn't have the ${client} authentication plugin this account uses` +
          (client === 'mysql_native_password' ? ', which MySQL 9 clients no longer include.' : '.'),
        {
          hint:
            `Use ${MARIADB_TOOLS} for a MariaDB server, or a client of the server's version for MySQL, ` +
            `or set the tool's path in ${TOOL_PATHS_SETTING}.`,
          detail,
        },
      );
    const server = SERVER_PLUGIN.exec(line)?.[1];
    if (server)
      return suiteError(
        'TOOL_FAILED',
        `${command} can't sign in: the server doesn't have the ${server} authentication plugin this account uses.`,
        { hint: `Switch the account to caching_sha2_password, or load ${server} on the server.`, detail },
      );
  }
  return null;
}

export interface ToolRun {
  command: string;
  args: string[];
  /** Added to the core's environment. */
  env: Record<string, string>;
  /** A file piped to the tool's stdin. */
  input?: string;
  signal: AbortSignal;
  /** Values scrubbed from every output line and error. */
  secrets: readonly (string | null)[];
  /** Each line the tool writes to stdout or stderr. */
  onOutput(line: string): void;
  /** Bytes of `input` piped so far. */
  onInput?(bytes: number): void;
}

export function runTool(run: ToolRun): Promise<void> {
  if (run.signal.aborted) return Promise.reject(suiteError('CANCELLED', 'The job was cancelled'));
  const child = spawnInGroup(run.command, run.args, {
    env: childEnvironment(run.env),
    stdio: [run.input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  killTreeOnAbort(run.signal, child);
  const tail: string[] = [];
  const onLine = (line: string): void => {
    const clean = scrub(line, run.secrets);
    tail.push(clean);
    if (tail.length > TAIL_LINES) tail.shift();
    run.onOutput(clean);
  };
  const outputs = [child.stdout, child.stderr].map((stream) => {
    if (!stream) return Promise.resolve();
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    lines.on('line', onLine);
    return new Promise<void>((resolve) => lines.once('close', () => resolve()));
  });

  if (run.input && child.stdin) {
    const input = createReadStream(run.input);
    let bytes = 0;
    input.on('data', (chunk: Buffer | string) => {
      bytes += chunk.length;
      run.onInput?.(bytes);
    });
    input.on('error', () => child.stdin?.destroy());
    // A tool that exits early closes its stdin; that is reported by its exit code, not as a pipe error.
    child.stdin.on('error', () => input.destroy());
    input.pipe(child.stdin);
  }

  return new Promise((resolve, reject) => {
    let spawnError: NodeJS.ErrnoException | null = null;
    child.once('error', (error: NodeJS.ErrnoException) => (spawnError = error));
    child.once('close', (code, signal) => {
      void Promise.all(outputs).then(() => {
        if (run.signal.aborted) return reject(suiteError('CANCELLED', 'The job was cancelled'));
        if (spawnError)
          return reject(
            spawnError.code === 'ENOENT' || spawnError.code === 'EACCES'
              ? suiteError('TOOL_NOT_FOUND', `${run.command} could not be started`, {
                  hint: `Set the tool’s path in ${TOOL_PATHS_SETTING}.`,
                })
              : suiteError(
                  'TOOL_FAILED',
                  `${run.command} could not be started (${spawnError.code ?? 'error'})`,
                ),
          );
        if (code === 0) return resolve();
        const detail = tail.join('\n');
        reject(
          authPluginFailure(run.command, tail, detail) ??
            suiteError(
              'TOOL_FAILED',
              `${run.command} failed (${code === null ? `signal ${signal}` : `exit code ${code}`})`,
              { detail },
            ),
        );
      });
    });
  });
}
