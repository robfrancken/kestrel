import type { BigIntStats } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

// ROB-89: one folder can have many paths (macOS firmlinks: /System/Volumes/Data/Users/… is /Users/…; Linux bind
// mounts; Windows \\localhost\C$\…), and realpath keeps them apart. The refusals and the grants compare folders by
// identity (what a stat reports: device, inode, birth time) as well as by real path.

/**
 * Device, inode and birth time, exact (bigint: Windows file ids exceed 2^53); null when nothing is there or no inode
 * is known. The birth time keeps a folder created later on a reused inode from matching a grant (0 where the file
 * system doesn't report it).
 */
export async function identityOf(target: string): Promise<string | null> {
  try {
    return identityFrom(await stat(target, { bigint: true }));
  } catch {
    return null;
  }
}

/** The identity in a stat's result (also an open handle's). */
export const identityFrom = (info: BigIntStats): string | null =>
  info.ino === 0n ? null : `${info.dev}:${info.ino}:${info.birthtimeNs}`;

/** A path and the identity of what is there (null: missing). */
export interface Link {
  path: string;
  id: string | null;
}

/** The real path `folder` and every folder above it, nearest first, each with its identity. */
export async function chainOf(folder: string): Promise<Link[]> {
  const paths = [folder];
  for (let parent = path.dirname(folder); parent !== paths.at(-1); parent = path.dirname(parent))
    paths.push(parent);
  return Promise.all(paths.map(async (at) => ({ path: at, id: await identityOf(at) })));
}
