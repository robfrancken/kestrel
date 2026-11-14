import { lstatSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';

import { SYNC_LAYOUT } from './format';

// WP 5.20 plan §3.6: non-recursive fs.watch on the sync folder and each kind's folder, as the themes watcher does. The
// service debounces what this reports. A watch that errors, or a folder that goes away (an unmounted drive, a cloud
// client re-creating it), is closed and armed again every `rearmMs` until the folder is back; coming back is reported,
// since changes in between went unseen. A kind folder made later is watched once the root reports it. Nothing here
// makes a folder, and a link is never watched: the reader refuses links anyway.

export interface SyncWatcher {
  close(): void;
}

const REARM_MS = 1000;
const DIRS = Object.values(SYNC_LAYOUT);

const isFolder = (dir: string): boolean => {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
};

export function watchSyncFolder(
  root: string,
  onChange: () => void,
  opts: { rearmMs?: number } = {},
): SyncWatcher {
  const rearmMs = opts.rearmMs ?? REARM_MS;
  const watchers = new Map<string, FSWatcher>();
  let retry: NodeJS.Timeout | null = null;
  let closed = false;

  const closeAll = (): void => {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };

  const rearm = (): void => {
    closeAll();
    if (closed || retry !== null) return;
    retry = setTimeout(() => {
      retry = null;
      arm(true);
    }, rearmMs);
    retry.unref();
  };

  /** Watches `dir` once; false when it can't be watched. */
  const add = (dir: string, onEvent: (filename: string | null) => void): boolean => {
    if (watchers.has(dir)) return true;
    if (!isFolder(dir)) return false;
    try {
      const watcher = watch(dir, { persistent: false });
      watcher.on('error', rearm);
      watcher.on('change', (_event, filename) => onEvent(filename === null ? null : String(filename)));
      watchers.set(dir, watcher);
      return true;
    } catch {
      return false;
    }
  };

  /** Each kind folder that exists now and isn't watched yet. */
  const addKinds = (): void => {
    for (const dir of DIRS) add(path.join(root, dir), () => onChange());
  };

  const onRoot = (): void => {
    // The root itself went away: wait for it to come back.
    if (!isFolder(root)) return rearm();
    // A kind folder made, removed or replaced: watch what is there now.
    for (const [dir, watcher] of watchers)
      if (dir !== root && !isFolder(dir)) {
        watcher.close();
        watchers.delete(dir);
      }
    addKinds();
    onChange();
  };

  const arm = (again: boolean): void => {
    if (closed) return;
    if (!add(root, onRoot)) return rearm();
    addKinds();
    if (again) onChange();
  };

  arm(false);
  return {
    close() {
      closed = true;
      if (retry !== null) clearTimeout(retry);
      retry = null;
      closeAll();
    },
  };
}
