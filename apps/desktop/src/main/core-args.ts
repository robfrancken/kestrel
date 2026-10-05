import { tmpdir } from 'node:os';
import path from 'node:path';

// The arguments the main process forks the core with (WP 1.8 item 2): its paths and log level. Shared by
// core-process.ts (writes them) and core-entry.ts (reads them).

export type CoreLogLevel = 'error' | 'warn' | 'info' | 'debug';
const LEVELS: readonly CoreLogLevel[] = ['error', 'warn', 'info', 'debug'];

export interface CoreArgs {
  dataDir: string;
  logLevel: CoreLogLevel;
  /** The main process's log, which the core includes in diagnostics (spec 01 §4.10). */
  mainLogFile: string | null;
}

export function coreArgs(args: { dataDir: string; logLevel: CoreLogLevel; mainLogFile: string }): string[] {
  return [`--data-dir=${args.dataDir}`, `--log-level=${args.logLevel}`, `--main-log=${args.mainLogFile}`];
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
  };
}
