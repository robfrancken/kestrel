import { spawnInGroup } from '#core/jobs/process-tree';
import type { Command } from './argv';
import type { SpawnedProcess } from './supervisor';

// Local sites design §5.1 and §5.3: the supervisor's operating-system effects. A site process runs in its own process
// group (POSIX), with stdin ignored and stdout and stderr writing to its log file, and never holds the core open.

/** Spawns a site process writing to the log's fd; resolves once it runs, rejects when it can't be started. */
export function spawnSiteProcess(
  command: Command,
  options: { cwd: string; env: NodeJS.ProcessEnv; output: number },
): Promise<SpawnedProcess> {
  return new Promise((resolve, reject) => {
    const child = spawnInGroup(command.command, command.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', options.output, options.output],
      windowsVerbatimArguments: command.verbatim,
    });
    const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
    child.once('error', reject);
    child.once('spawn', () => {
      child.off('error', reject);
      child.on('error', () => undefined);
      // A site outlives the core's event loop: it never holds the core open.
      child.unref();
      resolve({ pid: child.pid!, exited });
    });
  });
}

/** Whether a pid is alive; EPERM means it is, but someone else's. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
