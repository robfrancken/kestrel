import { createHash } from 'node:crypto';
import path from 'node:path';

import {
  ENV_NAME_PATTERN,
  PRE_CONNECT_LIMITS,
  SECRET_NAME_PATTERN,
  suiteError,
  type ConnectionConfig,
  type PreConnectCommand,
} from '@suite/contracts';

import { which, type ToolFileSystem } from '#core/util/which';

// Database 1.x §7.1, §7.4 rows 6–7, §7.5 and amendment 2: a connection's pre-connect command, checked when it is saved
// and resolved into exactly what runs. No shell is ever involved: the program is found here, each argument is one argv
// entry, and only the four placeholders are replaced. Windows batch files are refused (they need cmd.exe).

/** Install folders a GUI app's PATH misses on macOS and Linux; searched after PATH and appended to the child's. */
export const GUI_EXTRA_DIRS = (home: string) => ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`];

export type PreConnectProblemReason =
  | 'required'
  | 'tooLong'
  | 'tooMany'
  | 'invalidCharacters' // NUL, or a line break in the command
  | 'notAbsolute' // a path that isn't absolute (a command may also be a bare name)
  | 'batchFile' // Windows .cmd / .bat
  | 'invalidName'
  | 'secretName' // looks secret, and variables aren't stored encrypted
  | 'outOfRange';

export interface PreConnectProblem {
  field: string; // 'preConnect.command', 'preConnect.args.2', 'preConnect.env.AWS_PROFILE'…
  reason: PreConnectProblemReason;
}

export interface Invocation {
  program: string; // absolute
  args: string[]; // placeholders replaced
  env: Record<string, string>; // the user's variables, as configured
  dbEnv: Record<string, string>; // SUITE_DB_*; wins over a same-named user variable
  pathEnv: string; // the child's PATH
  cwd: string;
  output: PreConnectCommand['output'];
  timeoutMs: number;
}

const BATCH_FILE = /\.(cmd|bat)[. ]*$/i; // Windows ignores trailing dots and spaces in file names
const POWERSHELL_SCRIPT = /\.ps1[. ]*$/i;
const PROGRAM_FILE = /\.(exe|com)$/i;
const PROGRAM_EXTENSIONS = ['.exe', '.com'];

/** POSIX `/…`; Windows a drive path (`C:\…`, `C:/…`) or UNC (`\\server\share…`), never rooted without a drive. */
function isAbsolute(file: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? /^[A-Za-z]:[\\/]|^\\\\[^\\/]+[\\/][^\\/]/.test(file) : file.startsWith('/');
}

/** Bare names carry no separator; on Windows `:` counts (`C:aws` is drive-relative). */
const hasSeparator = (name: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' ? /[\\/:]/.test(name) : name.includes('/');

function commandProblem(text: string, platform: NodeJS.Platform): PreConnectProblemReason | null {
  if (text === '') return 'required';
  if (text.length > PRE_CONNECT_LIMITS.command) return 'tooLong';
  if (/[\0\r\n]/.test(text)) return 'invalidCharacters';
  if (platform === 'win32' && BATCH_FILE.test(text)) return 'batchFile';
  if (!isAbsolute(text, platform) && hasSeparator(text, platform)) return 'notAbsolute';
  return null;
}

function valueProblem(text: string, max: number): PreConnectProblemReason | null {
  if (text.length > max) return 'tooLong';
  return text.includes('\0') ? 'invalidCharacters' : null;
}

function envProblem(name: string, value: string): PreConnectProblemReason | null {
  // `__proto__` matches the pattern but would set a prototype wherever an object is built by assignment.
  if (!ENV_NAME_PATTERN.test(name) || name === '__proto__') return 'invalidName';
  if (SECRET_NAME_PATTERN.test(name)) return 'secretName';
  return valueProblem(value, PRE_CONNECT_LIMITS.envValue);
}

function cwdProblem(cwd: string, platform: NodeJS.Platform): PreConnectProblemReason | null {
  return valueProblem(cwd, PRE_CONNECT_LIMITS.cwd) ?? (isAbsolute(cwd, platform) ? null : 'notAbsolute');
}

/**
 * Save-time problems, without the file system (§7.4 row 7): the command is absolute or a bare name, never a Windows
 * batch file; the folder is absolute; variable names are well-formed and don't look secret. The schema's limits are
 * checked again for callers that skip it.
 */
export function preConnectProblems(
  command: PreConnectCommand,
  platform: NodeJS.Platform,
): PreConnectProblem[] {
  const problems: PreConnectProblem[] = [];
  const add = (field: string, reason: PreConnectProblemReason | null) => {
    if (reason) problems.push({ field: `preConnect.${field}`, reason });
  };
  add('command', commandProblem(command.command, platform));
  if (command.args.length > PRE_CONNECT_LIMITS.args) add('args', 'tooMany');
  else command.args.forEach((arg, i) => add(`args.${i}`, valueProblem(arg, PRE_CONNECT_LIMITS.arg)));
  const env = Object.entries(command.env);
  if (env.length > PRE_CONNECT_LIMITS.env) add('env', 'tooMany');
  else for (const [name, value] of env) add(`env.${name}`, envProblem(name, value));
  if (command.cwd !== null) add('cwd', cwdProblem(command.cwd, platform));
  const timeout = command.timeoutSeconds;
  const { timeoutMin, timeoutMax } = PRE_CONNECT_LIMITS;
  if (!Number.isInteger(timeout) || timeout < timeoutMin || timeout > timeoutMax)
    add('timeoutSeconds', 'outOfRange');
  return problems;
}

type Placeholder = 'host' | 'port' | 'user' | 'database';
const PLACEHOLDER = /\{(host|port|user|database)\}/g;

const batchFileError = (message: string) =>
  suiteError('UNSUPPORTED', message, { data: { phase: 'preConnect', reason: 'batchFile' } });

const toolNotFound = (message: string, hint = 'Enter the full path to the program.') =>
  suiteError('TOOL_NOT_FOUND', message, { hint, data: { phase: 'preConnect' } });

const powershellHint = (script: string) =>
  `Run it with powershell.exe -File ${script} (Command powershell.exe, arguments -File and the script).`;

/**
 * The program's absolute path. Windows runs only .exe and .com files, as libuv does without a shell: a batch file
 * needs cmd.exe (amendment 2) and a PowerShell script powershell.exe (§7.4 row 6).
 */
function resolveProgram(name: string, deps: BuildDeps): string {
  const windows = deps.platform === 'win32';
  if (isAbsolute(name, deps.platform)) {
    if (windows && POWERSHELL_SCRIPT.test(name))
      throw toolNotFound(`${name} is a PowerShell script, not a program`, powershellHint(name));
    if (!deps.fs.isFile(name)) throw toolNotFound(`${name} could not be found`);
    if (windows && !PROGRAM_FILE.test(name))
      throw toolNotFound(`${name} isn't a program`, 'Enter the full path to its .exe or .com file.');
    return name;
  }
  const search = { pathEnv: deps.pathEnv, platform: deps.platform, fs: deps.fs };
  const found = windows
    ? which(name, { ...search, extensions: PROGRAM_EXTENSIONS })
    : which(name, { ...search, extraDirs: GUI_EXTRA_DIRS(deps.home) });
  if (found) return found;
  if (windows) {
    const batch = which(name, { ...search, extensions: ['.cmd', '.bat'] });
    if (batch)
      throw batchFileError(
        `${name} resolves to ${path.win32.basename(batch)}, a batch file, which can't run safely without a shell; point Command at the program it starts`,
      );
    const script = which(name, { ...search, extensions: ['.ps1'] });
    if (script) throw toolNotFound(`${name} could not be found`, powershellHint(script));
  }
  throw toolNotFound(`${name} could not be found`);
}

interface BuildDeps {
  platform: NodeJS.Platform;
  pathEnv: string | undefined;
  home: string;
  fs: ToolFileSystem & { isDirectory(dir: string): boolean };
  /** The driver's default port, for `{port}` and SUITE_DB_PORT when the connection leaves Port blank. */
  defaultPort: number | null;
}

/**
 * What runs, from the stored command and the connection's configured values (the database host, never an SSH
 * tunnel's local end). Throws INVALID_INPUT (a save-time problem, a placeholder with no value, a missing folder),
 * TOOL_NOT_FOUND or UNSUPPORTED (a Windows batch file), each with `data.phase: 'preConnect'`.
 */
export function buildInvocation(
  config: Pick<ConnectionConfig, 'engine' | 'host' | 'port' | 'user' | 'database'>,
  command: PreConnectCommand,
  deps: BuildDeps,
): Invocation {
  const windows = deps.platform === 'win32';
  if (windows && BATCH_FILE.test(command.command))
    throw batchFileError(
      `${command.command} is a batch file, which can't run safely without a shell; point Command at the program it starts`,
    );
  const problems = preConnectProblems(command, deps.platform);
  const first = problems[0];
  if (first)
    throw suiteError(
      'INVALID_INPUT',
      `The pre-connect command isn't valid (${first.field}: ${first.reason})`,
      {
        data: { phase: 'preConnect', field: first.field, problems },
      },
    );

  const port = config.port ?? deps.defaultPort;
  // A blank field has no value either.
  const values: Record<Placeholder, string | null> = {
    host: config.host || null,
    port: port === null ? null : String(port),
    user: config.user || null,
    database: config.database || null,
  };
  // One pass with a replacer function: a value is inserted as is, never expanded or re-scanned.
  const args = command.args.map((arg) =>
    arg.replace(PLACEHOLDER, (_, name: Placeholder) => {
      const value = values[name];
      if (value === null)
        throw suiteError(
          'INVALID_INPUT',
          `The pre-connect command uses {${name}}, but the connection has no ${name}`,
          { data: { phase: 'preConnect', placeholder: name } },
        );
      return value;
    }),
  );

  const cwd = command.cwd ?? deps.home;
  if (!deps.fs.isDirectory(cwd))
    throw suiteError('INVALID_INPUT', `The pre-connect command's folder ${cwd} doesn't exist`, {
      data: { phase: 'preConnect', field: 'preConnect.cwd' },
    });

  const program = resolveProgram(command.command, deps);

  const dbEnv: Record<string, string> = { SUITE_DB_ENGINE: config.engine };
  if (values.host !== null) dbEnv.SUITE_DB_HOST = values.host;
  if (values.port !== null) dbEnv.SUITE_DB_PORT = values.port;
  if (values.user !== null) dbEnv.SUITE_DB_USER = values.user;
  if (values.database !== null) dbEnv.SUITE_DB_NAME = values.database;

  // §7.5: tools spawn helpers, so the child's PATH gets the extra folders too.
  const delimiter = windows ? ';' : ':';
  const dirs = [...(deps.pathEnv ?? '').split(delimiter), ...(windows ? [] : GUI_EXTRA_DIRS(deps.home))];
  const pathEnv = [...new Set(dirs.filter(Boolean))].join(delimiter);

  return {
    program,
    args,
    env: Object.fromEntries(Object.entries(command.env)),
    dbEnv,
    pathEnv,
    cwd,
    output: command.output,
    timeoutMs: command.timeoutSeconds * 1000,
  };
}

/**
 * The key of the user's approval (amendment 2): SHA-256 of canonical JSON over what runs — program, arguments, the
 * environment it is given (`dbEnv` winning, names sorted), folder and output mode. Not the PATH, not the timeout.
 */
export function invocationHash(invocation: Invocation): string {
  const env = Object.entries({ ...invocation.env, ...invocation.dbEnv }).sort(([a], [b]) => (a < b ? -1 : 1));
  const canonical = JSON.stringify([
    invocation.program,
    invocation.args,
    env,
    invocation.cwd,
    invocation.output,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
