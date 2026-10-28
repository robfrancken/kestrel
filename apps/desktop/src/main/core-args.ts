import { tmpdir } from 'node:os';
import path from 'node:path';

import { McpLauncherSchema, type McpLauncher } from '@suite/contracts';

// The arguments the main process forks the core with (WP 1.8 item 2): its paths and log level, and how an agent's
// client starts suite-mcp (WP 5.18). Shared by core-process.ts (writes them) and core-entry.ts (reads them).

export type CoreLogLevel = 'error' | 'warn' | 'info' | 'debug';
const LEVELS: readonly CoreLogLevel[] = ['error', 'warn', 'info', 'debug'];

export interface CoreArgs {
  dataDir: string;
  logLevel: CoreLogLevel;
  /** The main process's log, which the core includes in diagnostics (spec 01 §4.10). */
  mainLogFile: string | null;
  /** The app's install and resources folders, which SQL files can't lead into (database 1.x §6.4). */
  appDirs: string[];
  /** How a client starts suite-mcp here (WP 5.18 plan §3.6); null when this build has none. */
  mcpLauncher: McpLauncher | null;
}

/**
 * The install folders SQL files can't lead into: the resources folder and the executable's. On macOS the whole `.app`
 * (execPath is <App>.app/Contents/MacOS/<name>), so Contents/Frameworks' helpers and Info.plist are refused too.
 */
export function appDirsOf(app: {
  platform: NodeJS.Platform;
  execPath: string;
  resourcesPath: string;
}): string[] {
  const bundle =
    app.platform === 'darwin' ? path.resolve(app.execPath, '../../..') : path.dirname(app.execPath);
  return [app.resourcesPath, bundle];
}

export function coreArgs(args: {
  dataDir: string;
  logLevel: CoreLogLevel;
  mainLogFile: string;
  appDirs: readonly string[];
  mcpLauncher?: McpLauncher | null;
}): string[] {
  return [
    `--data-dir=${args.dataDir}`,
    `--log-level=${args.logLevel}`,
    `--main-log=${args.mainLogFile}`,
    ...args.appDirs.map((dir) => `--app-dir=${dir}`),
    // Base64url JSON: one argument whatever the paths and the AppImage's loader hold.
    ...(args.mcpLauncher
      ? [`--mcp-launcher=${Buffer.from(JSON.stringify(args.mcpLauncher)).toString('base64url')}`]
      : []),
  ];
}

/** The launcher main passed, or null when there is none or it isn't one. */
function parseLauncher(value: string | undefined): McpLauncher | null {
  if (!value) return null;
  try {
    const parsed = McpLauncherSchema.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function parseCoreArgs(argv: readonly string[], env: Record<string, string | undefined>): CoreArgs {
  const value = (name: string): string | undefined =>
    argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) || undefined;
  const level = value('log-level');
  const mainLog = value('main-log');
  return {
    dataDir: path.resolve(value('data-dir') ?? env['SUITE_DATA_DIR'] ?? path.join(tmpdir(), 'suite-data')),
    logLevel: LEVELS.find((l) => l === level) ?? 'info',
    mainLogFile: mainLog ? path.resolve(mainLog) : null,
    appDirs: argv
      .filter((arg) => arg.startsWith('--app-dir='))
      .map((arg) => arg.slice('--app-dir='.length))
      .filter((dir) => path.isAbsolute(dir)),
    mcpLauncher: parseLauncher(value('mcp-launcher')),
  };
}

/**
 * libuv's threads for the core, unless the environment sets its own: DuckDB holds one for each query it runs, so the
 * default four would stall the core's file work behind four long queries (WP 5.4 plan §2.2).
 */
const CORE_THREADPOOL_SIZE = '16';

/**
 * The utility-process options the core is forked with. Its environment carries the data folder and the app version,
 * which the core's `app.info` reports (SUITE_APP_VERSION), and libuv's pool size.
 */
export function coreForkOptions(options: {
  dataDir: string;
  appVersion: string;
  env: Record<string, string | undefined>;
}): { serviceName: string; stdio: 'inherit'; env: Record<string, string | undefined> } {
  return {
    serviceName: 'suite-core',
    stdio: 'inherit',
    env: {
      ...options.env,
      SUITE_DATA_DIR: options.dataDir,
      SUITE_APP_VERSION: options.appVersion,
      UV_THREADPOOL_SIZE: options.env['UV_THREADPOOL_SIZE'] ?? CORE_THREADPOOL_SIZE,
    },
  };
}
