import { brand } from '@suite/brand';

// The server layout (deploy applet design §3.3, D13): releases/, shared/ and `current` in the environment's path, and
// {applet.deploy}'s own files in a metadata folder named after the brand's executable, fixed at the first public
// release.

/** `<path>/.<executableName>`: the lock, runs, release metadata, the bare mirror and the team's history. */
export function deployMetaDir(path: string): string {
  return `${path}/.${brand.executableName}`;
}

/** Where a run's scripts, log, pid and status files live on the server. */
export function deployRunDir(path: string, deployId: string): string {
  return `${deployMetaDir(path)}/runs/${deployId}`;
}

/** How many run folders prune keeps (§3.4). */
export const RUN_FOLDERS_KEPT = 20;

/** A prepared deploy's lock is abandoned after this long without an approval (§3.6). */
export const ABANDONED_AFTER_MINUTES = 30;
