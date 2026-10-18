import type { ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';

import { realFileSystem } from '#core/util/which';
import type { BuildDeps } from './command';
import type { ConfirmDeps } from './confirm';
import type { Spawn } from './run';
import type { PreConnectRunDeps } from './run-command';

// Database 1.x §7.3: the pre-connect command, resolved (command.ts), confirmed (confirm.ts), run (run.ts), its output
// read (output.ts), one run of all four (run-command.ts), and kept sealed for one connection life (credentials.ts).

export {
  buildInvocation,
  invocationHash,
  preConnectProblems,
  type BuildDeps,
  type Invocation,
} from './command';
export { ensureApproved } from './confirm';
export { maskError } from './mask';
export { parseOutput } from './output';
export { runInvocation, type Spawn } from './run';
export {
  runPreConnectCommand,
  type PreConnectRun,
  type PreConnectRunDeps,
  type RunContext,
} from './run-command';
export {
  createPreConnectCredentials,
  RERUN_GUARD_MS,
  type PreConnectCredentials,
  type PreConnectCredentialsDeps,
} from './credentials';

const isDirectory = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** This machine, for resolving a command: its platform, PATH, home folder and file system. */
export function preConnectBuildDeps(defaultPort: number | null): BuildDeps {
  return {
    platform: process.platform,
    pathEnv: process.env.PATH,
    home: homedir(),
    fs: { ...realFileSystem, isDirectory },
    defaultPort,
  };
}

/** Test seams for the pre-connect command: its spawn and kill, the clock, and the machine it resolves on. */
export interface PreConnectSeams {
  spawn?: Spawn;
  kill?: (child: ChildProcess) => void;
  now?: () => number;
  build?: Partial<BuildDeps>;
}

/** What a run needs on this machine, for a driver's default port, with any test seams applied. */
export function preConnectRunDeps(
  deps: ConfirmDeps & { preConnect?: PreConnectSeams },
  defaultPort: number | null,
): PreConnectRunDeps & { now?: () => number } {
  const seams = deps.preConnect;
  return {
    store: deps.store,
    main: deps.main,
    build: { ...preConnectBuildDeps(defaultPort), ...seams?.build },
    ...(seams?.spawn ? { spawn: seams.spawn } : {}),
    ...(seams?.kill ? { kill: seams.kill } : {}),
    ...(seams?.now ? { now: seams.now } : {}),
  };
}
