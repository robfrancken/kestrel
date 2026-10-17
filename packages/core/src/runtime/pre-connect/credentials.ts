import type { ChildProcess } from 'node:child_process';

import { suiteError, toSuiteError, type ConnectionConfig } from '@suite/contracts';

import type { Logger, MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { clampText } from '#core/timeline/text';
import { seal, unseal, type Sealed } from '../sealed';
import { buildInvocation, type BuildDeps } from './command';
import { ensureApproved } from './confirm';
import { parseOutput } from './output';
import { runInvocation, type Spawn } from './run';

// Database 1.x §7.1 "When it runs", §7.3 and §7.4 row 9: one connection life's credentials from its pre-connect
// command. The command runs once per opening and again when a later session fails to sign in (at most once per
// session open, never within 30 s of the last run), and freshly for backup and restore tools. Its output lives only
// here, sealed, until the connection closes; the logs get the connection id, exit code and duration, nothing else.

/** No re-run after AUTH_FAILED within this long of the last successful run. */
export const RERUN_GUARD_MS = 30_000;

/** The user and database shown in the confirmation's destination are cut to this, so the host always shows. */
const DESTINATION_PART_MAX = 200;

/** What a run is for: its cancel signal, and the window that parents a confirmation (null: app-modal). */
export interface RunContext {
  signal: AbortSignal;
  windowId: string | null;
}

export interface PreConnectCredentials {
  /** Whether the output signs in (output 'password' or 'credentials'); with 'none' the command only has to succeed. */
  readonly signsIn: boolean;
  /** Successful runs so far: a connect that failed can tell whether newer values arrived since it read them. */
  readonly runs: number;
  /** Runs (confirm, spawn, parse) unless a run succeeded already; concurrent calls share one run. */
  ensure(context: RunContext): Promise<void>;
  /**
   * After AUTH_FAILED: false, without running, when the last run finished under 30 s ago; otherwise one run, shared
   * with a run in flight, and true once it succeeded. A failed run rejects with its error.
   */
  rerunAfterAuthFailure(context: RunContext): Promise<boolean>;
  /** A new run (or the one in flight), for backup and restore tools, which can't retry. */
  fresh(context: RunContext): Promise<void>;
  /** Unsealed at the moment of use only. */
  password(): string | null;
  /** The credentials output's user, for this connection life only: never saved or shown. */
  user(): string | null;
  /** Drops the values; a run in flight then rejects with CANCELLED and keeps nothing. */
  clear(): void;
  /** Opaque in any dump. */
  toJSON(): string;
}

export interface PreConnectCredentialsDeps {
  store: Pick<AppStore, 'preConnectApprovals'>;
  main: MainClient;
  logger: Logger;
  build: BuildDeps;
  /** Test seams; `spawnInGroup`, `killProcessTree` and `Date.now` by default. */
  spawn?: Spawn;
  kill?: (child: ChildProcess) => void;
  now?: () => number;
}

/**
 * 'user@host:port/database' from the configured values (never the SSH tunnel's local end), for the confirmation's
 * context: no `user@` or `/database` when blank, the driver's default port when Port is blank.
 */
function destination(
  config: Pick<ConnectionConfig, 'host' | 'port' | 'user' | 'database' | 'socketPath' | 'file'>,
  defaultPort: number | null,
): string {
  const port = config.port ?? defaultPort;
  const where = config.host
    ? `${config.host}${port === null ? '' : `:${port}`}`
    : (config.socketPath ?? config.file ?? 'localhost');
  const user = config.user ? `${clampText(config.user, DESTINATION_PART_MAX)}@` : '';
  const database = config.database ? `/${clampText(config.database, DESTINATION_PART_MAX)}` : '';
  return `${user}${where}${database}`;
}

const discarded = () =>
  suiteError('CANCELLED', 'The pre-connect command was cancelled', { data: { phase: 'preConnect' } });

/**
 * The credentials of one connection life, from `config` (which has a pre-connect command) as it was when the
 * connection opened: one command per life. A run rejects with the command's own error, scrubbed, with
 * `data.phase: 'preConnect'`.
 */
export function createPreConnectCredentials(
  config: ConnectionConfig,
  deps: PreConnectCredentialsDeps,
): PreConnectCredentials {
  const command = config.preConnect;
  if (!command) throw suiteError('INTERNAL', 'The connection has no pre-connect command');
  const now = deps.now ?? Date.now;
  let password: Sealed | null = null;
  let user: Sealed | null = null;
  let runs = 0;
  /** When the last successful run finished; null before one (or after clear()). */
  let lastRunAt: number | null = null;
  let inFlight: Promise<void> | null = null;
  /** Bumped by clear(): a run started before it keeps nothing. */
  let generation = 0;

  /** One run: resolve, confirm, spawn and parse. The output leaves only as the parsed values. */
  const runOnce = async (context: RunContext) => {
    const invocation = buildInvocation(config, command, deps.build);
    await ensureApproved(
      invocation,
      {
        connectionName: config.name,
        destination: destination(config, deps.build.defaultPort),
        windowId: context.windowId,
        signal: context.signal,
      },
      deps,
    );
    // Scrubbed from the error output besides the output's own lines: the user name, and what the run before produced
    // (a tool may repeat an expired token).
    const scrubValues = [config.user, unseal(user), unseal(password)].filter(
      (value): value is string => !!value,
    );
    const result = await runInvocation(invocation, {
      signal: context.signal,
      scrubValues,
      ...(deps.spawn ? { spawn: deps.spawn } : {}),
      ...(deps.kill ? { kill: deps.kill } : {}),
    });
    return { result, parsed: parseOutput(result.stdout, command.output) };
  };

  /** The run in flight, or a new one; single-flight, so concurrent callers share one run and its outcome. */
  const start = (context: RunContext): Promise<void> => {
    if (inFlight) return inFlight;
    const mine = generation;
    const run = (async () => {
      try {
        const { result, parsed } = await runOnce(context);
        if (mine !== generation) throw discarded();
        password = seal(parsed.password);
        user = seal(parsed.user);
        runs++;
        lastRunAt = now();
        deps.logger.info('Pre-connect command ran', {
          connectionId: config.id,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
        });
      } catch (error) {
        // Already scrubbed, with `data.phase`: passed on as is.
        deps.logger.warn('Pre-connect command failed', {
          connectionId: config.id,
          code: toSuiteError(error).code,
        });
        throw error;
      }
    })().finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
    return run;
  };

  return {
    signsIn: command.output !== 'none',
    get runs() {
      return runs;
    },
    ensure: (context) => (lastRunAt !== null ? Promise.resolve() : start(context)),
    async rerunAfterAuthFailure(context) {
      if (!inFlight && lastRunAt !== null && now() - lastRunAt < RERUN_GUARD_MS) return false;
      await start(context);
      return true;
    },
    fresh: (context) => start(context),
    password: () => unseal(password),
    user: () => unseal(user),
    clear() {
      password = null;
      user = null;
      lastRunAt = null;
      inFlight = null;
      generation++;
    },
    toJSON: () => '[sealed]',
  };
}
