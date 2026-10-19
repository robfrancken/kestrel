import { SQL_FILE_STAT_MAX } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import type { FileBacking } from './backing';

// Outside-change checks (database 1.x §6.3, E9; no fs.watch): when the window gains focus, one sqlFiles.stat per
// SQL_FILE_STAT_MAX of the window's file tabs; when a file tab becomes active, that tab. A save checks through its
// `expect`.

export interface CheckedTab {
  readonly ready: Promise<void>;
  readonly file: FileBacking;
}

export interface FileChecks {
  /** Checks these tabs' files, batched. */
  check(tabs: readonly CheckedTab[]): Promise<void>;
  dispose(): void;
}

export function createFileChecks(
  core: Pick<CoreClient, 'sqlFiles'>,
  tabs: () => readonly CheckedTab[],
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> | null = typeof window === 'undefined'
    ? null
    : window,
): FileChecks {
  async function check(list: readonly CheckedTab[]): Promise<void> {
    await Promise.all(list.map((tab) => tab.ready.catch(() => undefined)));
    const backed = list.flatMap((tab) => {
      const file = tab.file.current();
      return file === null ? [] : [{ tab, path: file.path }];
    });
    const batches: (typeof backed)[] = [];
    for (let start = 0; start < backed.length; start += SQL_FILE_STAT_MAX)
      batches.push(backed.slice(start, start + SQL_FILE_STAT_MAX));
    await Promise.all(
      batches.map(async (batch) => {
        const stats = await core.sqlFiles.stat({ paths: batch.map((entry) => entry.path) }).catch(() => null);
        if (stats === null) return;
        await Promise.all(
          batch.map(async ({ tab, path }, index) => {
            const stat = stats[index];
            // The tab may have been saved under another name meanwhile.
            if (stat && stat.path === path && tab.file.current()?.path === path) await tab.file.check(stat);
          }),
        );
      }),
    );
  }
  const onFocus = (): void => void check(tabs()).catch(() => undefined);
  target?.addEventListener('focus', onFocus);
  return {
    check,
    dispose: () => target?.removeEventListener('focus', onFocus),
  };
}
