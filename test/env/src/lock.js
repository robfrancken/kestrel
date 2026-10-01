import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** @param {unknown} error */
function alreadyExists(error) {
  return error instanceof Error && /** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST';
}

/**
 * Runs `run` while holding an exclusive lock, so several worktrees never set up the shared environment at once.
 * The lock is a directory: creating it is atomic on every OS.
 * @template T
 * @param {string} lockDir
 * @param {() => Promise<T> | T} run
 * @param {{ timeoutMs?: number, staleMs?: number, pollMs?: number, now?: () => number }} [options]
 * @returns {Promise<T>}
 */
export async function withLock(
  lockDir,
  run,
  { timeoutMs = 10 * 60_000, staleMs = 30 * 60_000, pollMs = 1_000, now = Date.now } = {},
) {
  mkdirSync(path.dirname(lockDir), { recursive: true });
  const startedAt = now();
  for (;;) {
    try {
      mkdirSync(lockDir);
      writeFileSync(
        path.join(lockDir, 'owner.json'),
        JSON.stringify({ pid: process.pid, since: new Date().toISOString() }),
      );
      break;
    } catch (error) {
      if (!alreadyExists(error)) throw error;
      /** @type {number} */
      let ageMs;
      try {
        ageMs = now() - statSync(lockDir).mtimeMs;
      } catch {
        continue; // released between our attempt and the stat
      }
      if (ageMs > staleMs) {
        rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      if (now() - startedAt > timeoutMs) {
        throw new Error(
          `Timed out waiting for ${lockDir}. Another "pnpm test:env" command is running; if none is, delete that folder.`,
          { cause: error },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
  try {
    return await run();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}
