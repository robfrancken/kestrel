import { execFile } from 'node:child_process';
import path from 'node:path';

import { childEnv } from '#core/runtimes';
import { windowsSystemProgram } from '#core/util/which';

// Local sites design §5.3, shared with the tracked processes (`./tracked`): a recorded pid is the same process only
// while it is alive, the same program, and started within 2 s of the recorded time. POSIX asks `ps -o lstart=,comm= -p <pid>`; Windows asks `tasklist` for the image
// name and PowerShell for the start time. A pid that fails any of these belongs to someone else now: it is never
// adopted, stopped or killed. `ps` runs beside the core, never through util/host.ts: from a Flatpak the pids this core
// records are the sandbox's, which the host's `ps` would read as other processes.

export interface ProcessIdentity {
  /** As the OS names it: macOS a full path, Linux a short name, Windows the image name. */
  program: string;
  startedAt: Date;
}

/** Runs a command and gives its stdout, or null when it fails. */
export type RunCommand = (command: string, args: readonly string[]) => Promise<string | null>;

const IDENTITY_TIMEOUT_MS = 5000;
const SAME_START_MS = 2000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const runCommand: RunCommand = (command, args) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      // ps reads its date format from the locale: C keeps it the English one parsePs reads.
      { timeout: IDENTITY_TIMEOUT_MS, windowsHide: true, env: { ...childEnv(), LC_ALL: 'C' } },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });

/** `ps -o lstart=,comm=`: a start time like `Wed Oct 21 14:03:11 2026` (local time), then the program. */
export function parsePs(output: string): ProcessIdentity | null {
  const match = /^\s*\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+(.+?)\s*$/.exec(
    output,
  );
  const month = MONTHS.indexOf(match?.[1] ?? '');
  if (!match || month < 0) return null;
  const [day, hours, minutes, seconds, year] = match.slice(2, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  return { program: match[7]!, startedAt: new Date(year, month, day, hours, minutes, seconds) };
}

/** `tasklist /FO CSV /NH`: the first field of the row, or null when no task matched. */
export function parseTasklist(output: string): string | null {
  return /^"([^"]+)","\d+"/.exec(output.trim())?.[1] ?? null;
}

/** The identity of `pid` now, or null when it is gone (or can't be read). */
export async function processIdentity(
  pid: number,
  platform: NodeJS.Platform,
  run: RunCommand = runCommand,
): Promise<ProcessIdentity | null> {
  // The pid goes into PowerShell's command text below: only ever a positive integer.
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  if (platform !== 'win32') {
    const output = await run('ps', ['-o', 'lstart=,comm=', '-p', String(pid)]);
    return output === null ? null : parsePs(output);
  }
  const listed = await run(windowsSystemProgram('tasklist.exe'), [
    '/FI',
    `PID eq ${pid}`,
    '/FO',
    'CSV',
    '/NH',
  ]);
  const program = listed === null ? null : parseTasklist(listed);
  if (program === null) return null;
  const started = await run(windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe'), [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`,
  ]);
  const startedAt = new Date(started?.trim() ?? '');
  return Number.isNaN(startedAt.getTime()) ? null : { program, startedAt };
}

/** A program's name to compare: its last segment, without `.exe` and case on Windows-style names. */
const programName = (program: string): string =>
  path
    .basename(program.replaceAll('\\', '/'))
    .replace(/\.exe$/i, '')
    .toLowerCase();

/** Whether the live process is the recorded one: the same program, started within 2 s (§5.3). */
export function sameProcess(
  recorded: { program: string; startedAt: string },
  live: ProcessIdentity | null,
): boolean {
  if (live === null || recorded.program === '') return false;
  return (
    programName(recorded.program) === programName(live.program) &&
    Math.abs(live.startedAt.getTime() - Date.parse(recorded.startedAt)) <= SAME_START_MS
  );
}
