import type { ChildProcess } from 'node:child_process';

import type { ConnectionConfig, PreConnectCommand } from '@suite/contracts';

import { clampText } from '#core/timeline/text';
import { buildInvocation, type BuildDeps } from './command';
import { ensureApproved, type ConfirmDeps } from './confirm';
import { parseOutput } from './output';
import { runInvocation, type Spawn } from './run';

// Database 1.x §7.1 and §7.3: one run of a connection's pre-connect command, resolved (command.ts), approved
// (confirm.ts), spawned (run.ts) and its output read (output.ts). An opening's credentials (credentials.ts) and Test
// connection's first step both run it here.

/** The user and database shown in the confirmation's destination are cut to this, so the host always shows. */
const DESTINATION_PART_MAX = 200;

/** What a run is for: its cancel signal, and the window that parents a confirmation (null: app-modal). */
export interface RunContext {
  signal: AbortSignal;
  windowId: string | null;
}

export interface PreConnectRunDeps extends ConfirmDeps {
  build: BuildDeps;
  /** Test seams; `spawnInGroup` and `killProcessTree` by default. */
  spawn?: Spawn;
  kill?: (child: ChildProcess) => void;
}

/** What one run produced. The password and user are credentials: never logged, shown or put in an error. */
export interface PreConnectRun {
  password: string | null;
  user: string | null;
  /** The program's resolved absolute path. */
  program: string;
  exitCode: number;
  durationMs: number;
}

/** The configured values a run reads: its placeholders, SUITE_DB_* and the confirmation's context. */
export type PreConnectTarget = Pick<
  ConnectionConfig,
  'name' | 'engine' | 'host' | 'port' | 'user' | 'database' | 'socketPath' | 'file'
>;

/**
 * 'user@host:port/database' from the configured values (never the SSH tunnel's local end), for the confirmation's
 * context: no `user@` or `/database` when blank, the driver's default port when Port is blank.
 */
function destination(target: PreConnectTarget, defaultPort: number | null): string {
  const port = target.port ?? defaultPort;
  const where = target.host
    ? `${target.host}${port === null ? '' : `:${port}`}`
    : (target.socketPath ?? target.file ?? 'localhost');
  const user = target.user ? `${clampText(target.user, DESTINATION_PART_MAX)}@` : '';
  const database = target.database ? `/${clampText(target.database, DESTINATION_PART_MAX)}` : '';
  return `${user}${where}${database}`;
}

/**
 * Runs `command` once for `target`: resolves it, waits for its approval (main's dialog unless approved before), spawns
 * it and reads its output. `earlier` are values a run before produced, scrubbed from the error output besides the
 * output's own lines and the configured user (a tool may repeat an expired token). Rejects with the command's own
 * error, scrubbed, with `data.phase: 'preConnect'`.
 */
export async function runPreConnectCommand(
  target: PreConnectTarget,
  command: PreConnectCommand,
  context: RunContext,
  deps: PreConnectRunDeps,
  earlier: readonly (string | null)[] = [],
): Promise<PreConnectRun> {
  const invocation = buildInvocation(target, command, deps.build);
  await ensureApproved(
    invocation,
    {
      connectionName: target.name,
      destination: destination(target, deps.build.defaultPort),
      windowId: context.windowId,
      signal: context.signal,
    },
    deps,
  );
  const result = await runInvocation(invocation, {
    signal: context.signal,
    scrubValues: [target.user, ...earlier].filter((value): value is string => !!value),
    ...(deps.spawn ? { spawn: deps.spawn } : {}),
    ...(deps.kill ? { kill: deps.kill } : {}),
  });
  const { password, user } = parseOutput(result.stdout, command.output);
  return {
    password,
    user,
    program: invocation.program,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
  };
}
