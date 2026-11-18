import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { suiteError, type RowsDiff } from '@suite/contracts';

import { savedGrantsOf } from '#core/files';
import { requireDatabaseFile } from '#core/runtime/connection-files';
import type { CoreServices, OriginPort } from '#core/services';
import type { SnapshotRow } from '#core/store/types';
import { serverFacts, snapshotsDir } from './engines';
import { rowsEngine } from './rows/catalog';
import { diffRows } from './rows/diff';
import { removeRowsFolder } from './rows/manifest';
import { requireBranchDatabase, takeRows, type RowsOptions } from './rows/take';
import { snapshotsOf, type SnapshotsService } from './service';
import { requireLocal } from './targets';

// SnapshotsApi (capture and snapshot design §16.3, WP 13.19b): the core-internal API review's step diff (14.14) and
// sites' seeded snapshots (13.19d) call. `rows` takes a rows snapshot of a branch site's own local database; `diff`
// merges two of one database, earlier then later, into a step diff, then deletes both (§11: rows snapshots go as soon as
// their diff is made; a diff that fails keeps them), and keeps the diff for snapshots.diff.get, the newest 32 for a
// day, in memory (review copies it into its finding); `restorable` and `prepare` (sites' own database steps, 13.19d)
// are the service's. Beyond §16.3: `rows` takes the requester, whose window answers a sign-in, as `restorable` does.
// Every target is refused unless it is local (§12), whoever calls.
//
// WP 14.14a (the review of #374): `estimate` says how big a branch database is before a snapshot of it (the engine's
// own figure, a SQLite file's size); `rows` runs as the caller's job and reports its progress table by table;
// `discard` removes a finished step snapshot no diff will use (a step left before its finding); and a diff no longer
// kept in memory (a restart) is answered from the finding that copied it.

const DIFFS_KEPT = 32;
const DIFF_KEPT_MS = 24 * 60 * 60 * 1000;

type RowsTarget = { connectionId: string; database: string };

export interface SnapshotsApi {
  /** The database's size in bytes as its engine estimates it, null when it doesn't say; refused as `rows` is. */
  estimate(target: RowsTarget, requester: OriginPort, signal: AbortSignal): Promise<number | null>;
  rows(
    target: RowsTarget,
    requester: OriginPort,
    signal: AbortSignal,
    options?: Omit<RowsOptions, 'maxBytes'>,
  ): Promise<{ snapshotId: string }>;
  diff(before: string, after: string, signal: AbortSignal): Promise<RowsDiff>;
  /** Removes a finished rows snapshot and its folder; one already gone is a no-op, another kind NOT_FOUND. */
  discard(snapshotId: string): Promise<void>;
  restorable: SnapshotsService['restorable'];
  prepare: SnapshotsService['prepare'];
}

type Kept = Map<string, { diff: RowsDiff; at: number }>;
const kept = new WeakMap<CoreServices, Kept>();

function keptOf(core: CoreServices): Kept {
  let diffs = kept.get(core);
  if (!diffs) kept.set(core, (diffs = new Map() as Kept));
  return diffs;
}

/** snapshots.diff.get: a diff made in the last day, of the newest 32, else a finding's copy of it, or NOT_FOUND. */
export function keptDiff(core: CoreServices, diffId: string): RowsDiff {
  const found = keptOf(core).get(diffId);
  if (found !== undefined && Date.now() - found.at <= DIFF_KEPT_MS) return structuredClone(found.diff);
  const copied = core.store.reviewFindings.diff(diffId);
  if (copied === null) throw suiteError('NOT_FOUND', 'That diff is no longer kept');
  return copied;
}

export function snapshotsApi(core: CoreServices): SnapshotsApi {
  const rowsSnapshot = (id: string): SnapshotRow => {
    const found = core.store.snapshots.get(id);
    if (found === null || found.kind !== 'rows')
      throw suiteError('NOT_FOUND', 'That rows snapshot no longer exists');
    // Still being taken: its folder isn't the diff's to remove yet.
    if (found.bytes === null) throw suiteError('INVALID_INPUT', 'That rows snapshot isn’t finished yet');
    return found;
  };
  const remove = async (row: SnapshotRow): Promise<void> => {
    await removeRowsFolder(core.paths.dataDir, row.id);
    core.store.snapshots.remove(row.id);
  };

  return {
    async estimate(target, requester, signal) {
      const { config } = requireLocal(core, target.connectionId);
      rowsEngine(config.engine);
      requireBranchDatabase(core, config, target.database);
      if (config.engine === 'sqlite') {
        const file = await requireDatabaseFile(config, savedGrantsOf(core));
        return (await stat(file).catch(() => null))?.size ?? null;
      }
      const facts = await serverFacts(
        { services: core, origin: requester, signal, newId: randomUUID() },
        config,
        target.database,
      );
      return facts.bytes;
    },

    rows: (target, requester, signal, options) => takeRows(core, target, requester, signal, options),

    async diff(before, after, signal) {
      if (before === after)
        throw suiteError('INVALID_INPUT', 'A step diff needs two different rows snapshots');
      const [from, to] = [rowsSnapshot(before), rowsSnapshot(after)];
      if (from.connectionId !== to.connectionId || from.database !== to.database)
        throw suiteError('INVALID_INPUT', 'A step diff compares two rows snapshots of one database');
      // The review of #374: the step's first snapshot, then its last.
      if (Date.parse(from.createdAt) > Date.parse(to.createdAt))
        throw suiteError('INVALID_INPUT', 'A step diff compares an earlier rows snapshot with a later one');
      // The folders by their ids, as the snapshot made them, never a path read back from the store.
      const folder = (row: SnapshotRow) => path.join(snapshotsDir(core.paths.dataDir), row.id);
      const diff = await diffRows(folder(from), folder(to), { id: randomUUID(), signal });
      // Only once the diff is made do both go (§11): a diff that failed can be made again, and the sweep removes
      // them a day after they were taken whatever happens.
      await remove(from);
      await remove(to);
      const diffs = keptOf(core);
      diffs.set(diff.id, { diff: structuredClone(diff), at: Date.now() });
      for (const [id] of diffs) {
        if (diffs.size <= DIFFS_KEPT) break;
        diffs.delete(id);
      }
      return diff;
    },

    async discard(snapshotId) {
      if (core.store.snapshots.get(snapshotId) === null) return;
      await remove(rowsSnapshot(snapshotId));
    },

    restorable: (...args) => snapshotsOf(core).restorable(...args),
    prepare: (...args) => snapshotsOf(core).prepare(...args),
  };
}
