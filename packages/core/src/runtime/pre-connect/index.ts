import { statSync } from 'node:fs';
import { homedir } from 'node:os';

import { realFileSystem } from '#core/util/which';
import type { BuildDeps } from './command';

// Database 1.x §7.3: the pre-connect command, resolved (command.ts), confirmed (confirm.ts), run (run.ts), its output
// read (output.ts) and kept sealed for one connection life (credentials.ts).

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
  createPreConnectCredentials,
  RERUN_GUARD_MS,
  type PreConnectCredentials,
  type PreConnectCredentialsDeps,
  type RunContext,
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
