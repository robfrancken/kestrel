import { PROCESSES_MAX, type ServerProcess } from '@suite/contracts';

import type { ConnectionRuntime } from '#core/runtime/connection-runtime';

// The ids activity.list returned for a connection, in any window, with each session's backend start (WP 5.10 plan
// §2.5): a kill names only one of these, and only while it is still that session. Kept per connection runtime, so a
// reopened connection starts empty; an id not listed again within LISTED_TTL_MS is forgotten.

export const LISTED_TTL_MS = 10 * 60_000;

interface Seen {
  backendStartedAt: string | null;
  seenAt: number;
}

const listed = new WeakMap<ConnectionRuntime, Map<string, Seen>>();

export function rememberListed(
  runtime: ConnectionRuntime,
  items: readonly ServerProcess[],
  now = Date.now(),
): void {
  let seen = listed.get(runtime);
  if (!seen) listed.set(runtime, (seen = new Map<string, Seen>()));
  for (const [id, entry] of seen) if (now - entry.seenAt > LISTED_TTL_MS) seen.delete(id);
  for (const item of items) {
    // Deleted first, so the map stays in the order the ids were last seen.
    seen.delete(item.id);
    seen.set(item.id, { backendStartedAt: item.backendStartedAt, seenAt: now });
  }
  for (const id of seen.keys()) {
    if (seen.size <= PROCESSES_MAX) break;
    seen.delete(id);
  }
}

/** The backend start an id was listed with, while it is remembered; null when it never was, or was forgotten. */
export function listedStart(
  runtime: ConnectionRuntime,
  processId: string,
  now = Date.now(),
): { backendStartedAt: string | null } | null {
  const entry = listed.get(runtime)?.get(processId);
  return entry && now - entry.seenAt <= LISTED_TTL_MS ? { backendStartedAt: entry.backendStartedAt } : null;
}
