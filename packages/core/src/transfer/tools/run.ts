import type { ChildProcess } from 'node:child_process';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

import { suiteError, toolData } from '@suite/contracts';

import { killProcessTree, killTreeOnAbort, spawnInGroup } from '#core/jobs/process-tree';
import { childEnvironment } from '#core/util/child-env';
import { MARIADB_TOOLS, TOOL_PATHS_SETTING } from './detect';
import { scrub } from './secrets';

// Running a backup or restore tool as a child process of the core (spec 01 §4.9): its output streams line by line
// into the job log (secrets scrubbed), an input file can be piped to it with byte progress, and cancel kills its
// whole process tree. runPipe (capture and snapshot design §10.2, WP 13.19a) runs a dump tool into a restore tool,
// stdout into stdin, so no dump file is ever written.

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

const cancelled = () => suiteError('CANCELLED', 'The job was cancelled');

/** Reads `streams` line by line, scrubbed, into `onOutput`; keeps the last lines for the error. Ends when they close. */
function readLines(
  streams: (Readable | null)[],
  secrets: ToolRun['secrets'],
  onOutput: (line: string) => void,
): { tail: string[]; closed: Promise<void> } {
  const tail: string[] = [];
  const onLine = (line: string): void => {
    const clean = scrub(line, secrets);
    tail.push(clean);
    if (tail.length > TAIL_LINES) tail.shift();
    onOutput(clean);
  };
  const closed = streams.map((stream) => {
    if (!stream) return Promise.resolve();
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    lines.on('line', onLine);
    return new Promise<void>((resolve) => lines.once('close', () => resolve()));
  });
  return { tail, closed: Promise.all(closed).then(() => undefined) };
}

/** How a tool's run ended, as the error a job reports; null for a clean exit. */
function exitError(
  command: string,
  exit: { code: number | null; signal: NodeJS.Signals | null; spawnError: NodeJS.ErrnoException | null },
  tail: readonly string[],
): Error | null {
  const { code, signal, spawnError } = exit;
  if (spawnError)
    return spawnError.code === 'ENOENT' || spawnError.code === 'EACCES'
      ? suiteError('TOOL_NOT_FOUND', `${command} could not be started`, {
          hint: `Set the tool’s path in ${TOOL_PATHS_SETTING}.`,
          data: { ...toolData(path.parse(command).name) },
        })
      : suiteError('TOOL_FAILED', `${command} could not be started (${spawnError.code ?? 'error'})`);
  if (code === 0) return null;
  const detail = tail.join('\n');
  return (
    authPluginFailure(command, tail, detail) ??
    suiteError(
      'TOOL_FAILED',
      `${command} failed (${code === null ? `signal ${signal}` : `exit code ${code}`})`,
      {
        detail,
      },
    )
  );
}

/** Resolves with how `child` ended, once it closed. */
function exitOf(child: ChildProcess): Promise<Parameters<typeof exitError>[1]> {
  return new Promise((resolve) => {
    let spawnError: NodeJS.ErrnoException | null = null;
    child.once('error', (error: NodeJS.ErrnoException) => (spawnError = error));
    child.once('close', (code, signal) => resolve({ code, signal, spawnError }));
  });
}

export function runTool(run: ToolRun): Promise<void> {
  if (run.signal.aborted) return Promise.reject(cancelled());
  const child = spawnInGroup(run.command, run.args, {
    env: childEnvironment(run.env),
    stdio: [run.input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  killTreeOnAbort(run.signal, child);
  const output = readLines([child.stdout, child.stderr], run.secrets, (line) => run.onOutput(line));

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

  return exitOf(child).then(async (exit) => {
    await output.closed;
    if (run.signal.aborted) throw cancelled();
    const error = exitError(run.command, exit, output.tail);
    if (error) throw error;
  });
}

/** One side of runPipe: a tool as runTool takes it, without an input file. */
export type PipeEnd = Pick<ToolRun, 'command' | 'args' | 'env' | 'secrets' | 'onOutput'>;

/**
 * Runs `source` into `sink`: the source's stdout straight into the sink's stdin, so the data never touches a file
 * (§10.2). Both start together; the source's stderr and the sink's output go to their onOutput lines. A failure of
 * either kills the other's process tree, and cancel kills both. Rejects with the first tool that failed, or CANCELLED.
 */
export function runPipe(
  source: PipeEnd,
  sink: PipeEnd,
  signal: AbortSignal,
  onBytes?: (bytes: number) => void,
): Promise<void> {
  if (signal.aborted) return Promise.reject(cancelled());
  const writer = spawnInGroup(source.command, source.args, {
    env: childEnvironment(source.env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const reader = spawnInGroup(sink.command, sink.args, {
    env: childEnvironment(sink.env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  killTreeOnAbort(signal, writer);
  killTreeOnAbort(signal, reader);
  const writerOutput = readLines([writer.stderr], source.secrets, (line) => source.onOutput(line));
  const readerOutput = readLines([reader.stdout, reader.stderr], sink.secrets, (line) => sink.onOutput(line));
  let bytes = 0;
  writer.stdout?.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    onBytes?.(bytes);
  });
  // A sink that exits early closes its stdin; that is reported by its exit code, not as a pipe error.
  reader.stdin?.on('error', () => writer.stdout?.destroy());
  if (writer.stdout && reader.stdin) writer.stdout.pipe(reader.stdin);

  /** The first tool that failed, in the order they ended, and the other's tree killed when it did. */
  const failures: Error[] = [];
  const watch = (child: ChildProcess, command: string, other: ChildProcess, tail: string[]) =>
    exitOf(child).then((exit) => {
      const error = exitError(command, exit, tail);
      if (error) {
        failures.push(error);
        killProcessTree(other);
      }
    });
  return Promise.all([
    watch(writer, source.command, reader, writerOutput.tail),
    watch(reader, sink.command, writer, readerOutput.tail),
  ]).then(async () => {
    await Promise.all([writerOutput.closed, readerOutput.closed]);
    if (signal.aborted) throw cancelled();
    if (failures[0]) throw failures[0];
  });
}
