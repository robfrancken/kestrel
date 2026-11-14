import { isSuiteError, type SyncEntityKind } from '@suite/contracts';

import { readTarget, removeEntity, writeEntity, type SyncRoot, type TargetSnapshot } from './folder';
import type { SyncEnvelope } from './format';

// Where a run reads and writes (WP 5.20 plan §3.6): a folder, or (PR 7) a git work tree that reads after a fetch and
// publishes with a commit and a push. The engine sees only this. A file that fails to write is reported, not thrown,
// so one bad entity doesn't stall every run (briefs/sync-plan.md, "For PR 6"); a folder that is gone, or an abort,
// still stops the run.

/** An entity whose file wasn't written or removed, and why (an error code, never its message). */
export interface WriteFailure {
  kind: SyncEntityKind;
  id: string;
  reason: string;
}

export interface Transport {
  read(signal?: AbortSignal): Promise<TargetSnapshot>;
  write(
    exports: readonly SyncEnvelope[],
    removals: readonly { kind: SyncEntityKind; id: string }[],
    signal?: AbortSignal,
  ): Promise<{ failed: WriteFailure[] }>;
  /** Makes the writes visible to the other computers: nothing more for a folder (its cloud client moves the files). */
  publish(signal?: AbortSignal): Promise<void>;
}

/** A folder target. `versionPin` is the manifest version this computer last read, or null. */
export function folderTransport(root: SyncRoot, versionPin: () => number | null): Transport {
  return {
    read: (signal) => readTarget(root, { versionPin: versionPin(), ...(signal ? { signal } : {}) }),
    async write(exports, removals, signal) {
      const failed: WriteFailure[] = [];
      const attempt = async (kind: SyncEntityKind, id: string, run: () => Promise<void>): Promise<void> => {
        signal?.throwIfAborted();
        try {
          await run();
        } catch (cause) {
          if (wholeRun(cause)) throw cause;
          failed.push({ kind, id, reason: reasonOf(cause) });
        }
      };
      for (const envelope of exports)
        await attempt(envelope.kind, envelope.id, () => writeEntity(root, envelope));
      for (const { kind, id } of removals) await attempt(kind, id, () => removeEntity(root, kind, id));
      return { failed };
    },
    publish: () => Promise.resolve(),
  };
}

/** A failure that stops the run rather than one entity: the folder isn't where it was. */
const wholeRun = (cause: unknown): boolean =>
  isSuiteError(cause) && (cause.data as { reason?: unknown } | undefined)?.reason === 'targetMissing';

/** An error's code: a SuiteError's, or Node's errno code. */
const reasonOf = (cause: unknown): string =>
  isSuiteError(cause) ? cause.code : ((cause as NodeJS.ErrnoException | null)?.code ?? 'unknown');
