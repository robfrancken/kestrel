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
  | 'networkPath' // Windows UNC or device path
  | 'batchFile' // Windows .cmd / .bat
  | 'invalidName'
  | 'secretName' // looks secret, and variables aren't stored encrypted
  | 'reservedName' // SUITE_DB_*: the connection's own values, which win over it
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

/** POSIX `/…`; Windows a drive path (`C:\…`, `C:/…`) only: never rooted without a drive, never UNC. */
function isAbsolute(file: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(file) : file.startsWith('/');
}

/**
 * Windows UNC and device paths (`\\server\share`, `\\?\…`, `\\.\…`). Refused before any file system call: checking one
 * opens an SMB connection (and can leak NTLM credentials) before the user has approved anything.
 */
const isNetworkPath = (file: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' && /^[\\/]{2}/.test(file);

/** Bare names carry no separator; on Windows `:` counts (`C:aws` is drive-relative). */
const hasSeparator = (name: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' ? /[\\/:]/.test(name) : name.includes('/');

function commandProblem(text: string, platform: NodeJS.Platform): PreConnectProblemReason | null {
  if (text === '') return 'required';
  if (text.length > PRE_CONNECT_LIMITS.command) return 'tooLong';
  if (/[\0\r\n]/.test(text)) return 'invalidCharacters';
  if (isNetworkPath(text, platform)) return 'networkPath';
  if (platform === 'win32' && BATCH_FILE.test(text)) return 'batchFile';
  if (!isAbsolute(text, platform) && hasSeparator(text, platform)) return 'notAbsolute';
  return null;
}

function valueProblem(text: string, max: number): PreConnectProblemReason | null {
  if (text.length > max) return 'tooLong';
  return text.includes('\0') ? 'invalidCharacters' : null;
}

/** The variables a run sets from the connection (SUITE_DB_HOST…); Windows names ignore case, so any case. */
const RESERVED_NAME = /^SUITE_DB_/i;

function envProblem(name: string, value: string): PreConnectProblemReason | null {
  // `__proto__` matches the pattern but would set a prototype wherever an object is built by assignment.
  if (!ENV_NAME_PATTERN.test(name) || name === '__proto__') return 'invalidName';
  // The confirmation would show a value the program never gets.
  if (RESERVED_NAME.test(name)) return 'reservedName';
  if (SECRET_NAME_PATTERN.test(name)) return 'secretName';
  return valueProblem(value, PRE_CONNECT_LIMITS.envValue);
}

function cwdProblem(cwd: string, platform: NodeJS.Platform): PreConnectProblemReason | null {
  const problem = valueProblem(cwd, PRE_CONNECT_LIMITS.cwd);
  if (problem) return problem;
  if (isNetworkPath(cwd, platform)) return 'networkPath';
  return isAbsolute(cwd, platform) ? null : 'notAbsolute';
}

/**
 * Save-time problems, without the file system (§7.4 row 7): the command is absolute or a bare name, never a Windows
 * batch file; the folder is absolute; variable names are well-formed, not SUITE_DB_*, and don't look secret. The
 * schema's limits are checked again for callers that skip it.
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
function resolveProgram(name: string, deps: BuildDeps, pathEnv: string): string {
  const windows = deps.platform === 'win32';
  if (isAbsolute(name, deps.platform)) {
    if (windows && POWERSHELL_SCRIPT.test(name))
      throw toolNotFound(`${name} is a PowerShell script, not a program`, powershellHint(name));
    if (!deps.fs.isFile(name)) throw toolNotFound(`${name} could not be found`);
    if (windows && !PROGRAM_FILE.test(name))
      throw toolNotFound(`${name} isn't a program`, 'Enter the full path to its .exe or .com file.');
    return name;
  }
  // The child's own PATH (absolute folders only), so the program is the one the child would find itself.
  const search = { pathEnv, platform: deps.platform, fs: deps.fs };
  const found = which(name, windows ? { ...search, extensions: PROGRAM_EXTENSIONS } : search);
  if (found !== null && isAbsolute(found, deps.platform)) return found;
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

export interface BuildDeps {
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

  // §7.5: tools spawn helpers, so the child's PATH gets the extra folders too. Only absolute folders: a relative
  // (or Windows drive-relative) one would find programs in whatever folder the child or its helpers run in.
  const delimiter = windows ? ';' : ':';
  const dirs = [...(deps.pathEnv ?? '').split(delimiter), ...(windows ? [] : GUI_EXTRA_DIRS(deps.home))]
    .map((dir) => (windows ? dir.replace(/^"(.*)"$/, '$1') : dir)) // Windows allows quoted entries
    .filter((dir) => isAbsolute(dir, deps.platform));
  const pathEnv = [...new Set(dirs)].join(delimiter);

  const program = resolveProgram(command.command, deps, pathEnv);

  const dbEnv: Record<string, string> = { SUITE_DB_ENGINE: config.engine };
  if (values.host !== null) dbEnv.SUITE_DB_HOST = values.host;
  if (values.port !== null) dbEnv.SUITE_DB_PORT = values.port;
  if (values.user !== null) dbEnv.SUITE_DB_USER = values.user;
  if (values.database !== null) dbEnv.SUITE_DB_NAME = values.database;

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
 * The variables the program is given on top of what it inherits: the user's, with SUITE_DB_* winning. Windows names
 * ignore case, so there a SUITE_DB_* variable also replaces a user variable that differs only in case. The approval
 * hash and the spawn both use this, so what was approved is exactly what runs.
 */
export function invocationEnvironment(
  invocation: Invocation,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const fold = (name: string) => (platform === 'win32' ? name.toUpperCase() : name);
  const builtIn = new Set(Object.keys(invocation.dbEnv).map(fold));
  const user = Object.entries(invocation.env).filter(([name]) => !builtIn.has(fold(name)));
  return Object.fromEntries([...user, ...Object.entries(invocation.dbEnv)]);
}

/**
 * The key of the user's approval (amendment 2): SHA-256 of canonical JSON over what runs — program, arguments,
 * `invocationEnvironment` (names sorted), folder and output mode. Not the PATH, not the timeout.
 */
export function invocationHash(invocation: Invocation, platform: NodeJS.Platform = process.platform): string {
  const env = Object.entries(invocationEnvironment(invocation, platform)).sort(([a], [b]) =>
    a < b ? -1 : 1,
  );
  const canonical = JSON.stringify([
    invocation.program,
    invocation.args,
    env,
    invocation.cwd,
    invocation.output,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
