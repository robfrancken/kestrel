import { mkdirSync, readdirSync, watch, type FSWatcher } from 'node:fs';

import { isCustomThemeName } from '@suite/contracts';

import { debounce } from '../util/debounce';

// Theming design §5: one non-recursive fs.watch on the themes folder, debounced per file (250 ms), so a burst of
// writes from an editor is one refresh. A watcher that fails (the folder deleted, EPERM) is closed and armed again a
// second later; re-arming reports every theme file it knew or now finds, since changes in between went unseen.

export interface ThemesWatcher {
  close(): void;
}

const REARM_MS = 1000;
const EXTENSION = '.json';

/** The stem of a theme file's name, or null for anything else (temp files of atomic saves, hidden files). */
function stemOf(name: string): string | null {
  if (!name.endsWith(EXTENSION)) return null;
  const stem = name.slice(0, -EXTENSION.length);
  return isCustomThemeName(stem) ? stem : null;
}

export function watchThemes(
  dir: string,
  onFile: (stem: string) => void,
  opts: { debounceMs?: number } = {},
): ThemesWatcher {
  const ms = opts.debounceMs ?? 250;
  const pending = new Map<string, ReturnType<typeof debounce>>();
  const known = new Set<string>();
  let watcher: FSWatcher | null = null;
  let retry: NodeJS.Timeout | null = null;
  let closed = false;

  const report = (stem: string) => {
    known.add(stem);
    let entry = pending.get(stem);
    if (entry === undefined) {
      entry = debounce(ms, () => {
        pending.delete(stem);
        if (!closed) onFile(stem);
      });
      pending.set(stem, entry);
    }
    entry.trigger();
  };

  const rearm = () => {
    watcher?.close();
    watcher = null;
    if (closed || retry !== null) return;
    retry = setTimeout(() => {
      retry = null;
      arm(true);
    }, REARM_MS);
    retry.unref();
  };

  const arm = (again: boolean) => {
    if (closed) return;
    let names: string[];
    try {
      mkdirSync(dir, { recursive: true });
      names = readdirSync(dir);
      watcher = watch(dir, { persistent: false });
    } catch {
      return rearm();
    }
    for (const name of names) {
      const stem = stemOf(name);
      if (stem !== null) known.add(stem);
    }
    if (again) for (const stem of known) report(stem);
    watcher.on('error', rearm);
    watcher.on('change', (_event, filename) => {
      const stem = filename === null ? null : stemOf(String(filename));
      if (stem !== null) report(stem);
    });
  };

  arm(false);
  return {
    close() {
      closed = true;
      watcher?.close();
      watcher = null;
      if (retry !== null) clearTimeout(retry);
      for (const entry of pending.values()) entry.cancel();
      pending.clear();
    },
  };
}
