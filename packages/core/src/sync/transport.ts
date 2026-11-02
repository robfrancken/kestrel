import type { SyncEntityKind } from '@suite/contracts';

import { readTarget, removeEntity, writeEntity, type SyncRoot, type TargetSnapshot } from './folder';
import type { SyncEnvelope } from './format';

// Where a run reads and writes (WP 5.20 plan §3.6): a folder, or (PR 7) a git work tree that reads after a fetch and
// publishes with a commit and a push. The engine sees only this.

export interface Transport {
  read(signal?: AbortSignal): Promise<TargetSnapshot>;
  write(
    exports: readonly SyncEnvelope[],
    removals: readonly { kind: SyncEntityKind; id: string }[],
    signal?: AbortSignal,
  ): Promise<void>;
  /** Makes the writes visible to the other computers: nothing more for a folder (its cloud client moves the files). */
  publish(signal?: AbortSignal): Promise<void>;
}

/** A folder target. `versionPin` is the manifest version this computer last read, or null. */
export function folderTransport(root: SyncRoot, versionPin: () => number | null): Transport {
  return {
    read: (signal) => readTarget(root, { versionPin: versionPin(), ...(signal ? { signal } : {}) }),
    async write(exports, removals, signal) {
      for (const envelope of exports) {
        signal?.throwIfAborted();
        await writeEntity(root, envelope);
      }
      for (const { kind, id } of removals) {
        signal?.throwIfAborted();
        await removeEntity(root, kind, id);
      }
    },
    publish: () => Promise.resolve(),
  };
}
