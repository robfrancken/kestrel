import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import {
  isSuiteError,
  suiteError,
  type CloudTool,
  type CloudToolStatus,
  type Settings,
} from '@suite/contracts';

import type { ApproveProgram, ProgramUse } from '#core/programs/approve';
import type { Invocation } from '#core/runtime/pre-connect/command';
import { runInvocation, type RunDeps, type RunResult } from '#core/runtime/pre-connect/run';
import {
  configuredProgram,
  isAbsoluteProgram,
  programPath,
  realFileSystem,
  which,
  type ToolFileSystem,
} from '#core/util/which';
import { cloudToolEnvironment, toolCwd } from './env';
import type { CloudPhase } from './errors';

export type { ToolFileSystem };

// WP 5.19 plan §3.1: the user's own cloud tools, found by absolute path and never through a shell. In order: the
// setting (absolute only, and run only once approved in main's "Run a program?" box, ROB-121), PATH's absolute folders
// and the GUI install folders (`programPath`), then the tool's own install folders. On Windows only an `.exe` runs,
// never a `.cmd`, `.bat` or `.ps1` (they need cmd.exe or PowerShell); the Azure CLI, which ships as `az.cmd`, runs as
// its own `python.exe -IBm azure.cli`.

/** One cloud tool, ready to spawn as `program ...prefixArgs ...args`. `configured`: from its setting. */
export interface CloudToolLaunch {
  tool: CloudTool;
  program: string;
  prefixArgs: string[];
  configured: boolean;
}

type CloudToolSetting =
  | 'connections.awsCliPath'
  | 'connections.ssmPluginPath'
  | 'connections.kubectlPath'
  | 'connections.azCliPath';

export interface CloudToolSearch {
  settings: Pick<Settings, CloudToolSetting>;
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  fs: ToolFileSystem;
  home: string;
  /** Windows: %ProgramFiles% and %ProgramFiles(x86)%, drive paths only. */
  programFiles: string[];
}

interface ToolInfo {
  /** The bare name, which is also the approval's name. */
  binary: string;
  setting: CloudToolSetting;
  use: Extract<ProgramUse['use'], 'awsCli' | 'ssmPlugin' | 'kubectl' | 'azCli'>;
  /** How messages name it, and what to install. */
  label: string;
  install: string;
  /** Install folders searched after PATH. */
  folders: (platform: NodeJS.Platform, programFiles: string[]) => string[];
  versionArgs: string[];
  version: (stdout: string) => string | null;
}

const win = path.win32;

/** A string field of the tool's JSON output, if it looks like a version. */
const jsonVersion =
  (pick: (json: Record<string, unknown>) => unknown) =>
  (stdout: string): string | null => {
    try {
      const value = pick(JSON.parse(stdout) as Record<string, unknown>);
      return typeof value === 'string' && /^v?\d[\w.+-]{0,60}$/.test(value) ? value : null;
    } catch {
      return null;
    }
  };

const TOOLS: Record<CloudTool, ToolInfo> = {
  aws: {
    binary: 'aws',
    setting: 'connections.awsCliPath',
    use: 'awsCli',
    label: 'The AWS CLI',
    install: 'the AWS CLI (version 2)',
    folders: (platform, programFiles) =>
      platform === 'win32'
        ? programFiles.map((root) => win.join(root, 'Amazon', 'AWSCLIV2'))
        : platform === 'darwin'
          ? ['/usr/local/aws-cli']
          : [],
    versionArgs: ['--version'],
    version: (stdout) => /aws-cli\/(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null,
  },
  sessionManagerPlugin: {
    binary: 'session-manager-plugin',
    setting: 'connections.ssmPluginPath',
    use: 'ssmPlugin',
    label: 'The Session Manager plugin',
    install: 'the Session Manager plugin',
    folders: (platform, programFiles) =>
      platform === 'win32'
        ? programFiles.map((root) => win.join(root, 'Amazon', 'SessionManagerPlugin', 'bin'))
        : ['/usr/local/sessionmanagerplugin/bin'],
    versionArgs: ['--version'],
    version: (stdout) => /\d+(\.\d+)+/.exec(stdout)?.[0] ?? null,
  },
  kubectl: {
    binary: 'kubectl',
    setting: 'connections.kubectlPath',
    use: 'kubectl',
    label: 'kubectl',
    install: 'kubectl',
    folders: (platform, programFiles) =>
      platform === 'win32'
        ? programFiles.map((root) => win.join(root, 'Docker', 'Docker', 'resources', 'bin'))
        : [],
    versionArgs: ['version', '--client', '--output=json'],
    version: jsonVersion(
      (json) => (json['clientVersion'] as Record<string, unknown> | undefined)?.['gitVersion'],
    ),
  },
  az: {
    binary: 'az',
    setting: 'connections.azCliPath',
    use: 'azCli',
    label: 'The Azure CLI',
    install: 'the Azure CLI',
    // Windows: the CLI's own python.exe (azPython), never a folder's az.cmd.
    folders: () => [],
    versionArgs: ['version', '--output=json'],
    version: jsonVersion((json) => json['azure-cli']),
  },
};

/** The Azure CLI's module, run by its own interpreter: isolated (-I), no .pyc writes (-B), as a module (-m). */
const AZ_PREFIX = ['-IBm', 'azure.cli'];
const SETTINGS_PAGE = 'Settings → Connections';
/** The first Session Manager plugin that takes the StartSession response in its environment, not argv (§3.2, Q13). */
export const PLUGIN_ENV_VERSION = '1.2.536.0';
const VERSION_TIMEOUT_MS = 5000;

/** The `python.exe` two folders above an `az.cmd` (the installer's `CLI2\wbin\az.cmd` and `CLI2\python.exe`). */
function azPython(azCmd: string, fs: ToolFileSystem): string | null {
  const python = win.join(win.dirname(win.dirname(azCmd)), 'python.exe');
  return fs.isFile(azCmd) && fs.isFile(python) ? python : null;
}

const launch = (tool: CloudTool, program: string, configured: boolean): CloudToolLaunch => ({
  tool,
  program,
  prefixArgs: tool === 'az' && win.basename(program).toLowerCase() === 'python.exe' ? [...AZ_PREFIX] : [],
  configured,
});

/**
 * The setting's program when it is absolute and there, on Windows an `.exe` (az: or an `az.cmd` with its python); why
 * not, when it is set and absolute but can't run (review of #490, L4: never a silent fall back to PATH); null when no
 * absolute path is set.
 */
function configured(
  tool: CloudTool,
  search: CloudToolSearch,
): { launch: CloudToolLaunch } | { refused: string; file: string } | null {
  // As configured, links not resolved: the approval holds when an upgrade repoints them.
  const file = configuredProgram(search.settings[TOOLS[tool].setting], search.platform);
  if (file === null) return null;
  const refused = (why: string) => ({ refused: `${file} ${why}`, file });
  if (search.platform !== 'win32')
    return search.fs.isFile(file) ? { launch: launch(tool, file, true) } : refused("isn't there.");
  if (tool === 'az' && win.basename(file).toLowerCase() === 'az.cmd') {
    const python = azPython(file, search.fs);
    return python === null
      ? refused('has no python.exe two folders above it (the CLI2 folder).')
      : { launch: launch(tool, python, true) };
  }
  if (!/\.exe$/i.test(file))
    return refused("isn't an .exe: only .exe programs run, never a .cmd, .bat or .ps1.");
  return search.fs.isFile(file) ? { launch: launch(tool, file, true) } : refused("isn't there.");
}

/** Why the tool's configured path can't run, or null when it can or none is set (§3.1.2, review of #490, L4). */
export function configuredRefusal(tool: CloudTool, search: CloudToolSearch): string | null {
  const found = configured(tool, search);
  return found !== null && 'refused' in found ? found.refused : null;
}

/** Windows `az`: an `az.cmd` on PATH through its python.exe, else the install folders' python.exe. */
function windowsAz(search: CloudToolSearch, pathDirs: string[]): CloudToolLaunch | null {
  for (const dir of pathDirs) {
    const python = azPython(win.join(dir, 'az.cmd'), search.fs);
    if (python !== null) return launch('az', python, false);
  }
  for (const root of search.programFiles) {
    const python = win.join(root, 'Microsoft SDKs', 'Azure', 'CLI2', 'python.exe');
    if (search.fs.isFile(python)) return launch('az', python, false);
  }
  return null;
}

/** Where `tool` is, or null when it is nowhere to be found (§3.1.2). */
export function findCloudTool(tool: CloudTool, search: CloudToolSearch): CloudToolLaunch | null {
  // A configured path is used, or refused; it never falls back to PATH.
  const fromSetting = configured(tool, search);
  if (fromSetting) return 'launch' in fromSetting ? fromSetting.launch : null;
  const pathEnv = programPath(search.pathEnv, search.platform, search.home);
  if (tool === 'az' && search.platform === 'win32')
    return windowsAz(search, pathEnv.split(';').filter(Boolean));
  const info = TOOLS[tool];
  const found = which(info.binary, {
    pathEnv,
    platform: search.platform,
    fs: search.fs,
    extraDirs: info.folders(search.platform, search.programFiles),
    extensions: ['.exe'],
  });
  return found === null ? null : launch(tool, found, false);
}

/** Where the cloud tools are looked for on this machine, with the settings given. */
export function cloudToolSearch(
  settings: CloudToolSearch['settings'],
  overrides: Partial<CloudToolSearch> = {},
): CloudToolSearch {
  const roots = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']].filter(
    (root): root is string => root !== undefined && isAbsoluteProgram(root, 'win32'),
  );
  return {
    settings,
    pathEnv: process.env['PATH'],
    platform: process.platform,
    fs: realFileSystem,
    home: homedir(),
    programFiles: roots.length > 0 ? [...new Set(roots)] : ['C:\\Program Files', 'C:\\Program Files (x86)'],
    ...overrides,
  };
}

/** What main's box shows for a configured tool: what runs, the prefix included. */
const programUse = (found: CloudToolLaunch): ProgramUse => ({
  use: TOOLS[found.tool].use,
  name: TOOLS[found.tool].binary,
  program: found.program,
  args: found.prefixArgs,
});

/** What to do about a missing tool. */
function installHint(tool: CloudTool, platform: NodeJS.Platform): string {
  const hint = `Install ${TOOLS[tool].install}, or set its path in ${SETTINGS_PAGE}.`;
  return tool === 'az' && platform === 'win32'
    ? withBrand(`${hint} {brand} runs the CLI's own python.exe, found two folders above its wbin\\az.cmd.`)
    : hint;
}

export interface EnsureCloudToolContext {
  search: CloudToolSearch;
  /** Asks main's box for a configured tool, on the asking window (`programApprover`). */
  approve: ApproveProgram;
  phase: CloudPhase;
}

/**
 * The tool, ready to run: a configured one once approved (rejecting as `ensureProgramApproved` does). A missing one is
 * TOOL_NOT_FOUND with `data: { phase, tool }` and the install hint.
 */
export async function ensureCloudTool(
  tool: CloudTool,
  ctx: EnsureCloudToolContext,
): Promise<CloudToolLaunch> {
  const found = findCloudTool(tool, ctx.search);
  if (!found) {
    const refusal = configuredRefusal(tool, ctx.search);
    throw suiteError('TOOL_NOT_FOUND', `${TOOLS[tool].label} was not found`, {
      hint:
        refusal === null
          ? installHint(tool, ctx.search.platform)
          : `${refusal} Fix its path in ${SETTINGS_PAGE}, or clear it to look on PATH.`,
      data: { phase: ctx.phase, tool },
    });
  }
  if (found.configured) await ctx.approve(programUse(found));
  return found;
}

export interface CloudToolStatusDeps {
  approve: ApproveProgram;
  /** The core's environment, which the tool's own is built from; default `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Default `runInvocation`. */
  run?: (invocation: Invocation, deps: RunDeps) => Promise<RunResult>;
  /** The file's modification time, for the version cache; default from `stat`, null when it can't be read. */
  mtime?: (file: string) => number | null;
  signal?: AbortSignal;
}

/** Versions read, by tool, program and modification time: a tool's `--version` is run again only after it changed. */
const versions = new Map<string, string>();

const fileMtime = (file: string): number | null => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

/** Whether dotted version `a` is older than `b`. */
export function olderVersion(a: string, b: string): boolean {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

/** The tool's version, through `runInvocation` with its own environment; null when it can't be read. */
async function versionOf(
  found: CloudToolLaunch,
  search: CloudToolSearch,
  deps: CloudToolStatusDeps,
): Promise<string | null> {
  const mtime = (deps.mtime ?? fileMtime)(found.program);
  const key = JSON.stringify([found.tool, found.program, found.prefixArgs, mtime]);
  const cached = versions.get(key);
  if (cached !== undefined) return cached;
  const info = TOOLS[found.tool];
  const env = cloudToolEnvironment(found.tool, {
    env: deps.env ?? process.env,
    platform: search.platform,
    home: search.home,
  });
  const fold = (name: string) => (search.platform === 'win32' ? name.toUpperCase() : name);
  const pathName = Object.keys(env).find((name) => fold(name) === 'PATH');
  try {
    const { stdout } = await (deps.run ?? runInvocation)(
      {
        program: found.program,
        args: [...found.prefixArgs, ...info.versionArgs],
        env: {},
        dbEnv: {},
        pathEnv: pathName === undefined ? '' : (env[pathName] ?? ''),
        cwd: toolCwd(found, search.platform) ?? search.home,
        output: 'none',
        timeoutMs: VERSION_TIMEOUT_MS,
      },
      {
        signal: deps.signal ?? new AbortController().signal,
        scrubValues: [],
        baseEnv: env,
        phase: found.tool === 'az' ? 'token' : 'tunnel',
      },
    );
    const version = info.version(stdout);
    // A failed read isn't kept: the next status tries again.
    if (version !== null && mtime !== null) versions.set(key, version);
    return version;
  } catch (error) {
    if (isSuiteError(error) && error.code === 'CANCELLED') throw error;
    return null;
  }
}

/**
 * A tool's status (§3.1.3): missing, or its path and version. A tool at a configured path runs nothing, not even its
 * `--version`, until `deps.approve` resolves; declined, it is `notApproved` with no version. A Session Manager plugin
 * older than 1.2.536.0 is `outdated`: it gets the session's StartSession response in argv.
 */
export async function cloudToolStatus(
  tool: CloudTool,
  search: CloudToolSearch,
  deps: CloudToolStatusDeps,
): Promise<CloudToolStatus> {
  const found = findCloudTool(tool, search);
  if (!found) {
    // A configured path that can't run is reported as configured and missing, with its path.
    const set = configured(tool, search);
    return set !== null && 'refused' in set
      ? { tool, path: set.file, version: null, configured: true, problem: 'missing' }
      : { tool, path: null, version: null, configured: false, problem: 'missing' };
  }
  const status = { tool, path: found.program, configured: found.configured };
  if (found.configured)
    try {
      await deps.approve(programUse(found));
    } catch (error) {
      if (!isSuiteError(error) || error.code === 'CANCELLED') throw error;
      return { ...status, version: null, problem: 'notApproved' };
    }
  const version = await versionOf(found, search, deps);
  const outdated =
    tool === 'sessionManagerPlugin' && version !== null && olderVersion(version, PLUGIN_ENV_VERSION);
  return { ...status, version, problem: outdated ? 'outdated' : null };
}
