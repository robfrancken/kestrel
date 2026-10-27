import path from 'node:path';

// Sites Phase 3 plan §3.1.3 and the follow-up to #340: a managed runtime's folder is removed only when nothing runs
// from it. `sites` knows its own processes; anything else that runs a runtime's binary (a `code` run) claims it here
// while it runs, and the managed service asks here before a remove. Shared core code: it imports no applet.

/** The binaries running now, each with how many runs hold it. */
const claims = new Map<string, number>();

/** Claims `binary` while it runs; returns the function that lets go of the claim, which does nothing a second time. */
export function claimRuntime(binary: string): () => void {
  const key = path.resolve(binary);
  claims.set(key, (claims.get(key) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (claims.get(key) ?? 1) - 1;
    if (left === 0) claims.delete(key);
    else claims.set(key, left);
  };
}

/** Whether `file` is inside `dir`, below it rather than `dir` itself. */
export function isInsideDir(dir: string, file: string): boolean {
  const relative = path.relative(dir, file);
  return relative !== '' && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
}

/** Whether a claimed binary is inside `dir`. */
export function runtimeClaimed(dir: string): boolean {
  const folder = path.resolve(dir);
  return [...claims.keys()].some((binary) => isInsideDir(folder, binary));
}
