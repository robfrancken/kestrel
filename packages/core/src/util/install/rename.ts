import { rename as fsRename } from 'node:fs/promises';

// The last step of an install (WP 5.2 plan §3.4 step 6; sites' runtimes too): one rename moves the unpacked folder
// into place, so nothing lands half-written. On Windows a virus scanner or the indexer can hold a file just written,
// and the rename fails with EPERM or EBUSY for a moment: those are tried again, five times in all over about 2 s.
// Anywhere else, and for any other error, the first failure stands. `landed` ends the retries at once when another
// install already put the folder there (review of #491): the caller then keeps that one.

/** Waits before each retry, in ms: about 2 s in all. */
const WAITS = [100, 300, 600, 1000];
const TRANSIENT = new Set(['EPERM', 'EBUSY']);

export async function renameRetrying(
  from: string,
  to: string,
  deps: {
    platform?: NodeJS.Platform;
    rename?: (from: string, to: string) => Promise<void>;
    sleep?: (ms: number) => Promise<void>;
    /** Whether another install already landed at `to`: checked before each retry. */
    landed?: () => Promise<boolean>;
  } = {},
): Promise<void> {
  const rename = deps.rename ?? fsRename;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const retries = (deps.platform ?? process.platform) === 'win32' ? WAITS : [];
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const wait = retries[attempt];
      if (wait === undefined || !TRANSIENT.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      if (await deps.landed?.()) throw error;
      await sleep(wait);
    }
  }
}
