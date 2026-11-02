// Deciding one entity (WP 5.20 plan §3.5; briefs/sync-plan.md change 7): from the base both sides last agreed on, this
// computer's version and the folder's, what a run does with it. A side that is null is absent there (never synced, or
// deleted). Pure: the engine supplies the hashes (data and the secrets' MAC) and the times.

/** What both sides last agreed on: its hash, the folder's `modifiedAt` then, and whether this computer wrote it. */
export interface Base {
  hash: string;
  modifiedAt: string;
  ours: boolean;
}

/** One side's version: its hash, when it changed, and the machine that changed it. */
export interface Side {
  hash: string;
  modifiedAt: string;
  machine: string;
}

export type Decision =
  { action: 'none' | 'export' | 'import' | 'agree' } | { action: 'conflict'; winner: 'local' | 'remote' };

/** A time more than this far past the clock counts as now: a computer with a fast clock can't win every conflict. */
const FUTURE_SLACK_MS = 10 * 60_000;

/** A side's time as milliseconds, clamped to now when it is too far ahead; a time that isn't one is the oldest. */
function timeOf(iso: string, now: Date): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return Number.NEGATIVE_INFINITY;
  return ms > now.getTime() + FUTURE_SLACK_MS ? now.getTime() : ms;
}

/** The later version wins; a tie goes to the larger machine id, so both computers pick the same one. */
function later(local: Side, remote: Side, now: Date): 'local' | 'remote' {
  const a = timeOf(local.modifiedAt, now);
  const b = timeOf(remote.modifiedAt, now);
  if (a !== b) return a > b ? 'local' : 'remote';
  return local.machine >= remote.machine ? 'local' : 'remote';
}

export function decide(base: Base | null, local: Side | null, remote: Side | null, now: Date): Decision {
  if (base === null) {
    if (local === null) return { action: remote === null ? 'none' : 'import' };
    if (remote === null) return { action: 'export' };
    if (local.hash === remote.hash) return { action: 'agree' };
    return { action: 'conflict', winner: later(local, remote, now) };
  }
  const localChanged = local === null || local.hash !== base.hash;
  const remoteChanged = remote === null || remote.hash !== base.hash;
  if (!localChanged && !remoteChanged) return { action: 'none' };
  if (localChanged && !remoteChanged) return { action: 'export' };
  if (!localChanged) {
    // A cloud client putting back the other computer's older file over the version we wrote: ours stays (change 7).
    if (remote !== null && base.ours && timeOf(remote.modifiedAt, now) < timeOf(base.modifiedAt, now))
      return { action: 'conflict', winner: 'local' };
    return { action: 'import' };
  }
  // Changed on both sides.
  if (local === null && remote === null) return { action: 'agree' };
  if (local === null) return { action: 'conflict', winner: 'remote' };
  if (remote === null) return { action: 'conflict', winner: 'local' };
  if (local.hash === remote.hash) return { action: 'agree' };
  return { action: 'conflict', winner: later(local, remote, now) };
}
