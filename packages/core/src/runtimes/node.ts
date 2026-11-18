import type { NodeRuntime, PackageManager } from '@suite/contracts';

import {
  defaultRuntimeSearch,
  nodeRuntimeCandidates,
  runtimesOf,
  versionOutput,
  type RuntimeSearch,
} from './candidates';

// Local sites design §6.1: every Node on this machine, found as PHP is (`node --version` is all detection runs), and the
// package manager a project's lockfile names.

/** The binary's version without the leading v, or null when it doesn't run within 5 s. */
export async function nodeVersion(binary: string): Promise<string | null> {
  const output = await versionOutput(binary, ['--version']);
  return /^v?(\d+\.\d+\.\d+\S*)$/.exec(output ?? '')?.[1] ?? null;
}

/** Every Node on this machine (§3.2): each candidate with its version, source and wrapper. */
export function nodeRuntimes(
  search: RuntimeSearch = defaultRuntimeSearch(),
  run: typeof nodeVersion = nodeVersion,
): Promise<NodeRuntime[]> {
  return runtimesOf(nodeRuntimeCandidates(search), search, run);
}

/** Lockfiles in the order they count: another manager's beats the stray package-lock.json `npm install` leaves. */
const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

/** The package manager of a folder with these file names, or null without a lockfile. */
export function packageManagerOf(fileNames: readonly string[]): PackageManager | null {
  const names = new Set(fileNames);
  return LOCKFILES.find(([lockfile]) => names.has(lockfile))?.[1] ?? null;
}
