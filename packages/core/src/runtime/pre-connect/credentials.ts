import { suiteError, toSuiteError, type ConnectionConfig } from '@suite/contracts';

import type { Logger } from '#core/services';
import { seal, unseal, type Sealed } from '../sealed';
import { runPreConnectCommand, type PreConnectRunDeps, type RunContext } from './run-command';

// Database 1.x §7.1 "When it runs", §7.3 and §7.4 row 9: one connection life's credentials from its pre-connect
// command. The command runs once per opening and again when a later session fails to sign in (at most once per
// session open, never within 30 s of the last run), and freshly for backup and restore tools. Its output lives only
// here, sealed, until the connection closes; the logs get the connection id, exit code and duration, nothing else.

/** No re-run after AUTH_FAILED within this long of the last run, whether it succeeded or failed (§7.1). */
export const RERUN_GUARD_MS = 30_000;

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

export interface PreConnectCredentialsDeps extends PreConnectRunDeps {
  logger: Logger;
  /** Test seam; `Date.now` by default. */
  now?: () => number;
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
  /** When the last successful run finished; null before one (or after clear()). ensure() runs until there is one. */
  let lastSuccessAt: number | null = null;
  /** When the last run finished, successful or not: the re-run guard's clock (§7.1 "the last run"). */
  let lastAttemptAt: number | null = null;
  let inFlight: Promise<void> | null = null;
  /** Bumped by clear(): a run started before it keeps nothing. */
  let generation = 0;

  /** One run: resolve, confirm, spawn and parse, scrubbing what the run before produced from its error output. */
  const runOnce = (context: RunContext) =>
    runPreConnectCommand(config, command, context, deps, [unseal(user), unseal(password)]);

  /** The run in flight, or a new one; single-flight, so concurrent callers share one run and its outcome. */
  const start = (context: RunContext): Promise<void> => {
    if (inFlight) return inFlight;
    const mine = generation;
    const run = (async () => {
      try {
        const result = await runOnce(context);
        if (mine !== generation) throw discarded();
        password = seal(result.password);
        user = seal(result.user);
        runs++;
        lastSuccessAt = now();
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
      if (mine === generation) lastAttemptAt = now();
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
    ensure: (context) => (lastSuccessAt !== null ? Promise.resolve() : start(context)),
    async rerunAfterAuthFailure(context) {
      if (!inFlight && lastAttemptAt !== null && now() - lastAttemptAt < RERUN_GUARD_MS) return false;
      await start(context);
      return true;
    },
    fresh: (context) => start(context),
    password: () => unseal(password),
    user: () => unseal(user),
    clear() {
      password = null;
      user = null;
      lastSuccessAt = null;
      lastAttemptAt = null;
      inFlight = null;
      generation++;
    },
    toJSON: () => '[sealed]',
  };
}
