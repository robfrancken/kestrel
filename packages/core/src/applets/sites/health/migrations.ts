import { killProcessTree, spawnInGroup } from '#core/jobs/process-tree';
import type { Command } from '../argv';

// The health ladder's `migrations` rung (local sites design §10.4, Q6): `artisan migrate:status` boots the app, so it
// runs only when the user presses Check migrations, after the ladder's `execute` approval. Its output can hold what
// the app prints while booting (a stack trace with a password), so it is reduced to a count as it streams: the lines
// that end in Pending. Nothing of it is returned, kept or logged, and stderr isn't read at all. After 15 s the
// process tree is killed.

export const MIGRATIONS_TIMEOUT_MS = 15_000;

/** `{php} artisan migrate:status`, without colours or questions. */
export const MIGRATE_STATUS = ['{php}', 'artisan', 'migrate:status', '--no-ansi', '--no-interaction'];

/** What Check migrations found: the pending count, or why there is none. */
export type MigrationsOutcome = { pending: number } | { exitCode: number } | { timedOut: true };

/** A line longer than this keeps only its end: where Pending is. */
const KEPT_LINE_CHARS = 8192;
const PENDING = /\bPending\s*$/;

export function migrationStatus(
  command: Command,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<MigrationsOutcome> {
  return new Promise((resolve) => {
    let pending = 0;
    let partial = '';
    let done = false;
    const finish = (outcome: MigrationsOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const count = (line: string) => {
      if (PENDING.test(line)) pending += 1;
    };
    const child = spawnInGroup(command.command, command.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsVerbatimArguments: command.verbatim,
    });
    const timer = setTimeout(() => {
      killProcessTree(child);
      finish({ timedOut: true });
    }, options.timeoutMs ?? MIGRATIONS_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      const lines = (partial + chunk).split(/\r?\n/);
      partial = (lines.pop() ?? '').slice(-KEPT_LINE_CHARS);
      for (const line of lines) count(line);
    });
    child.once('error', () => finish({ exitCode: -1 }));
    child.once('close', (code) => {
      count(partial);
      finish(code === 0 ? { pending } : { exitCode: code ?? -1 });
    });
  });
}
